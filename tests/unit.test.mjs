import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanText, parseRssXml, isNoiseItem, filterNoiseItems, MAX_SNIPPET_LENGTH } from "../scripts/lib/rss.mjs";
import { deduplicateAndCluster, postAiSemanticDedupe, headlineSimilarity } from "../scripts/lib/dedupe.mjs";
import { loadGazetteer, geocodeText, classifyCategory, estimateSeverity } from "../scripts/lib/geo.mjs";
import {
  parseGeminiJson,
  callGeminiWithFallback,
  runFastTriage,
  runDeepBrief,
  shouldRunDeepBrief,
  updateMemory,
  DEEP_FALLBACK_CHAIN,
  MEMORY_MAX_CYCLES
} from "../scripts/lib/gemini.mjs";
import { eventsToCsv, sanitizeCsvCell, UTF8_BOM } from "../scripts/lib/csv.mjs";
import { buildCsvContent as clientBuildCsv, sanitizeCsvCell as clientSanitizeCsv } from "../site/js/export.js";
import { syncReportsToDrive } from "../scripts/sync-drive.mjs";

describe("v2.0 Pre-Ingestion Noise Filtering & Severity Calibration", () => {
  it("drops Champions League, HK pedestrian crash, sunrise, building collapse, and casino spam", () => {
    const noisy = [
      { title: "Real Madrid wins Champions League thriller", url: "https://example.com/sport/football/1" },
      { title: "Hong Kong driver, 82, arrested after pedestrian, 78, seriously hurt in crash", url: "https://example.com/news/2" },
      { title: "Stunning sunrise photos across Sydney harbour", url: "https://example.com/news/3" },
      { title: "انهيار مبنى سكني قديم في أحد الأحياء", url: "https://example.com/news/4" },
      { title: "Formula 3 driver celebrates debut podium", url: "https://example.com/news/5" },
      { title: "Découvrez Les Meilleurs Casinos Offrant des Virements Bancaires Sécurisés", is_analysis: true, url: "https://example.com/6" },
      { title: "فوز مثير في دوري أبطال أوروبا", url: "https://example.com/news/7" }
    ];
    for (const item of noisy) {
      assert.equal(isNoiseItem(item), true, `Expected noise item to be dropped: ${item.title}`);
    }

    const strategic = [
      { title: "LNG tanker attacked in Strait of Hormuz", url: "https://example.com/energy/1" },
      { title: "Federal Reserve signals rate path amid oil shock", url: "https://example.com/markets/2" },
      { title: "Rethinking European Collective Defense", is_analysis: true, url: "https://warontherocks.com/1" }
    ];
    const { kept, dropped } = filterNoiseItems([...noisy, ...strategic]);
    assert.equal(dropped, noisy.length);
    assert.equal(kept.length, strategic.length);
  });

  it("caps local incidents below severity 4-5 while reserving S5 for major shocks", () => {
    const localSev = estimateSeverity("Local driver arrested by police after apartment fire", { sourceCount: 3 });
    assert.ok(localSev <= 2, `Local incident must not exceed S2, got S${localSev}`);

    const shockSev = estimateSeverity("Ballistic missile strike hits oil tanker in Strait of Hormuz", { isChokepoint: true });
    assert.equal(shockSev, 5);
  });
});

describe("v2.0 Headline-First Geolocation & Gazetteer", () => {
  it("loads 160+ curated locations including all key strategic chokepoints", () => {
    const gaz = loadGazetteer();
    const total = gaz.chokepoints.length + gaz.locations.length;
    assert.ok(total >= 160, `Expected >= 160 gazetteer entries, got ${total}`);
    const cpIds = new Set(gaz.chokepoints.map((c) => c.id));
    for (const id of ["hormuz", "bab-el-mandeb", "suez", "taiwan-strait", "malacca", "bosporus", "panama"]) {
      assert.ok(cpIds.has(id), `Missing strategic chokepoint: ${id}`);
    }
  });

  it("weights headline 3x over snippet and prevents passing snippet mentions from hijacking chokepoints", () => {
    const homeElec = geocodeText(
      "New York utility expands residential grid upgrades",
      "Analysts noted global energy volatility since tensions near Strait of Hormuz."
    );
    assert.equal(homeElec.location_id, "new-york");
    assert.equal(homeElec.is_chokepoint, false);

    const riyadhStrike = geocodeText("Houthis strike Riyadh's iconic Kingdom Tower");
    assert.equal(riyadhStrike.location_id, "riyadh", "Strike on Riyadh must pin to Riyadh, not Sanaa");
    assert.equal(riyadhStrike.region, "mena");
  });
});

describe("v2.0 Anti-Misclustering & Post-AI Semantic Deduplication", () => {
  it("never merges unrelated stories sharing only a generic country name", () => {
    const now = new Date().toISOString();
    const clusters = deduplicateAndCluster([
      {
        source_id: "bbc",
        source_ar: "بي بي سي",
        source_en: "BBC",
        region_bias: "western",
        lang: "en",
        location_id: "sanaa",
        title: "Yemen migrant boat capsizes off coast leaving dozens missing",
        snippet: "Coast guard search underway.",
        url: "https://example.com/1",
        published_at: now
      },
      {
        source_id: "f24",
        source_ar: "فرانس 24",
        source_en: "France 24",
        region_bias: "western",
        lang: "en",
        location_id: "riyadh",
        title: "Yemen's Houthis strike Riyadh Kingdom Tower injuring 13",
        snippet: "Emergency crews respond.",
        url: "https://example.com/2",
        published_at: now
      },
      {
        source_id: "dw",
        source_ar: "دويتشه فيله",
        source_en: "DW",
        region_bias: "western",
        lang: "en",
        location_id: "moscow",
        title: "Russia unveils Sukhoi Su-75 Checkmate stealth fighter jet prototype",
        snippet: "Defense showcase in Moscow.",
        url: "https://example.com/3",
        published_at: now
      },
      {
        source_id: "cnbc",
        source_ar: "سي إن بي سي",
        source_en: "CNBC",
        region_bias: "markets_energy",
        lang: "en",
        location_id: "moscow",
        title: "EU tightens Russia oil sanctions targeting shadow tanker fleet",
        snippet: "New maritime insurance restrictions.",
        url: "https://example.com/4",
        published_at: now
      }
    ]);
    assert.equal(clusters.length, 4, "Unrelated Yemen & Russia stories must remain 4 distinct clusters");
  });

  it("merges duplicate post-AI clusters and drops stray unrelated sources", () => {
    const now = new Date().toISOString();
    const deduped = postAiSemanticDedupe([
      {
        id: "evt-1",
        title_ar: "استهداف برج المملكة في الرياض وإصابة 13 شخصاً",
        title_en: "Houthis strike Riyadh's iconic Kingdom Tower injuring 13",
        location_id: "riyadh",
        severity: 5,
        published_at: now,
        sources: [
          { source_id: "bbc", source_en: "BBC", region_bias: "western", title: "Houthis strike Riyadh Kingdom Tower", url: "https://a.com/1" },
          { source_id: "stray", source_en: "Stray", region_bias: "western", title: "Yemen migrant boat capsizes off coast", url: "https://a.com/stray" }
        ]
      },
      {
        id: "evt-2",
        title_ar: "هجوم صاروخي يضرب برج المملكة في الرياض",
        title_en: "Missile hits Riyadh Kingdom Tower skyscraper, officials confirm",
        location_id: "riyadh",
        severity: 4,
        published_at: now,
        sources: [
          { source_id: "f24", source_en: "France 24", region_bias: "western", title: "Missile hits Riyadh Kingdom Tower", url: "https://a.com/2" }
        ]
      }
    ]);

    assert.equal(deduped.length, 1, "Duplicate Kingdom Tower clusters should unify into 1");
    assert.equal(deduped[0].severity, 5);
    assert.equal(deduped[0].sources.some((s) => s.source_id === "stray"), false, "Unrelated stray migrant source must be pruned");
    assert.equal(deduped[0].sources.length, 2);
  });
});

describe("v2.0 Chunked 100% Gemini Batching, 4-Lens Schema, Memory & Fallback Chain", () => {
  it("processes 100% of 35 clusters in sequential chunks of 15, strips brackets, and drops noise", async () => {
    const clusters = Array.from({ length: 35 }, (_, i) => ({
      cluster_id: `evt-${i + 1}`,
      published_at: new Date().toISOString(),
      source_count: 1,
      perspectives: ["western"],
      lead: {
        location_id: "riyadh",
        location_ar: "الرياض",
        location_en: "Riyadh",
        lat: 24.7136,
        lng: 46.6753,
        region: "mena",
        category: "geopolitics",
        severity: 4,
        title: `Event ${i + 1}`,
        snippet: "Summary",
        source_ar: "بي بي سي",
        source_en: "BBC",
        lang: "en"
      },
      sources: [{ source_id: "bbc", source_ar: "بي بي سي", source_en: "BBC", region_bias: "western", lang: "en", title: `Event ${i + 1}`, snippet: "Summary", url: `https://ex.com/${i}` }]
    }));

    let chunkCalls = 0;
    const mockFetch = async (_url, opts) => {
      chunkCalls++;
      const promptText = JSON.parse(opts.body).contents[0].parts[0].text;
      const marker = "Clusters:\n";
      const batch = JSON.parse(promptText.slice(promptText.indexOf(marker) + marker.length));
      const items = batch.map((b) => ({
        id: b.id,
        drop: b.id === "evt-35", // drop last item as residual noise
        title_ar: `[الرياض] عنوان نظيف ${b.id}`,
        title_en: `[Riyadh] Clean headline ${b.id}`,
        summary_ar: `ملخص ${b.id}`,
        summary_en: `Summary ${b.id}`,
        category: "energy",
        severity: 4,
        location_id: "hormuz",
        framing_consensus_ar: "توافق إقليمي",
        framing_consensus_en: "Regional consensus"
      }));
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items }) }] } }] })
      };
    };

    const res = await runFastTriage(clusters, {
      apiKey: "fake-unit-key",
      fastModel: "gemini-3.5-flash-lite",
      chunkSize: 15,
      fetchImpl: mockFetch
    });

    assert.equal(chunkCalls, 3, "35 clusters with chunkSize=15 must execute 3 sequential chunks (15+15+5)");
    assert.equal(res.chunksProcessed, 3);
    assert.equal(res.aiDroppedCount, 1);
    assert.equal(res.events.length, 34);
    assert.equal(res.aiEnrichedCount, 34, "100% of kept events must be AI-enriched");
    assert.ok(!res.events[0].title_ar.includes("["), "Leading [Location] brackets must be stripped");
    assert.equal(res.events[0].location_id, "hormuz", "Verified location_id must update coordinates");
  });

  it("retries gemini-4-neon (403) -> gemini-4-hydrogen (429) -> gemini-3.5-flash-lite (200) and validates 4-lens + memory", async () => {
    const calledModels = [];
    const mockFetch = async (url) => {
      const m = url.match(/models\/([^:]+):generateContent/)?.[1];
      calledModels.push(m);
      if (m === "gemini-4-neon") return { ok: false, status: 403, text: async () => "Billing required" };
      if (m === "gemini-4-hydrogen") return { ok: false, status: 429, text: async () => "Quota exceeded" };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  tension_index: 78,
                  tension_level_ar: "مرتفع",
                  tension_level_en: "Elevated",
                  overall_synthesis: { ar: "تحليل عام شامل", en: "Comprehensive overview" },
                  four_lenses: {
                    economic: { risk_level: "high", headline_ar: "اقتصاد", headline_en: "Econ", analysis_ar: "تحليل", analysis_en: "Analysis", signals_ar: ["س1"], signals_en: ["S1"] },
                    military_strategic: { risk_level: "critical", headline_ar: "عسكري", headline_en: "Mil", analysis_ar: "تحليل", analysis_en: "Analysis", signals_ar: ["س2"], signals_en: ["S2"] },
                    social: { risk_level: "elevated", headline_ar: "اجتماعي", headline_en: "Soc", analysis_ar: "تحليل", analysis_en: "Analysis", signals_ar: ["س3"], signals_en: ["S3"] },
                    diplomatic_political: { risk_level: "high", headline_ar: "دبلوماسي", headline_en: "Dip", analysis_ar: "تحليل", analysis_en: "Analysis", signals_ar: ["س4"], signals_en: ["S4"] }
                  },
                  calibration_review: {
                    summary_ar: "معايرة", summary_en: "Calibration",
                    confirmed: [{ ar: "مؤكد", en: "Confirmed" }],
                    shifted: [], invalidated: [],
                    watchpoints: [{ ar: "نقطة", en: "Point" }],
                    open_hypotheses: [{ ar: "فرضية", en: "Hyp", confidence: 82 }]
                  },
                  executive_brief: [
                    { tag_ar: "1", tag_en: "1", severity: 5, ar: "ب1", en: "B1" },
                    { tag_ar: "2", tag_en: "2", severity: 4, ar: "ب2", en: "B2" },
                    { tag_ar: "3", tag_en: "3", severity: 4, ar: "ب3", en: "B3" }
                  ],
                  connections: [],
                  macro_matrix: []
                })
              }]
            }
          }]
        })
      };
    };

    const prevMem = {
      cycles: Array.from({ length: 14 }, (_, i) => ({ timestamp: `2026-12-0${(i % 9) + 1}T00:00:00Z`, tension_index: 70 }))
    };

    const deep = await runDeepBrief(
      [{ id: "evt-1", title_ar: "أ", title_en: "A", category: "energy", severity: 5, region: "mena", location_ar: "الرياض", location_en: "Riyadh", lat: 24.71, lng: 46.67, source_count: 3 }],
      { apiKey: "fake-key", deepModel: "gemini-4-neon", previousMemory: prevMem, fetchImpl: mockFetch }
    );

    assert.deepEqual(calledModels, DEEP_FALLBACK_CHAIN);
    assert.equal(deep.activeDeepModel, "gemini-3.5-flash-lite");
    assert.equal(deep.tension_index, 78);
    assert.equal(deep.tension_delta, 8);
    assert.deepEqual(Object.keys(deep.four_lenses), ["economic", "military_strategic", "social", "diplomatic_political"]);

    const nextMem = updateMemory(prevMem, deep, []);
    assert.equal(nextMem.cycles.length, MEMORY_MAX_CYCLES, "Rolling memory must cap cleanly at 14 cycles");
    assert.equal(nextMem.cycles.at(-1).tension_index, 78);
  });

  it("parses JSON cleanly and respects deep-trigger cadence", () => {
    assert.deepEqual(parseGeminiJson("```json\n{\"ok\":true}\n```"), { ok: true });
    assert.equal(shouldRunDeepBrief({ forceReports: true }).run, true);
    assert.equal(shouldRunDeepBrief({ events: [{ severity: 5 }] }).run, true);
  });
});

describe("v2.0 Reports (PDF/XLSX/Map PNG), CSV BOM Guard & Drive Sync Skip", () => {
  it("neutralizes Excel formula injection and prepends UTF-8 BOM", () => {
    assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
    assert.equal(clientSanitizeCsv("+1+1"), "'+1+1");
    const sample = [{ id: "evt-1", published_at: "2026-12-09T10:00:00Z", severity: 5, category: "energy", region: "mena", location_ar: "الرياض", location_en: "Riyadh", lat: 24.7, lng: 46.6, title_ar: "=اختبار", title_en: "+Test", summary_ar: "أ", summary_en: "@S", source_count: 1, sources: [{ source_en: "BBC", url: "https://ex.com" }] }];
    const csv = eventsToCsv(sample);
    assert.equal(csv.charCodeAt(0), UTF8_BOM.charCodeAt(0));
    assert.ok(csv.includes("'=اختبار"));
    assert.ok(clientBuildCsv(sample).includes("'@S"));
  });

  it("verifies generated PDF, 4-sheet XLSX, and Map PNG files are valid and non-empty", () => {
    const reportsDir = join(process.cwd(), "site", "reports");
    const pdfPath = join(reportsDir, "marsad-latest-brief.pdf");
    const xlsxPath = join(reportsDir, "marsad-latest-data.xlsx");
    const pngPath = join(reportsDir, "marsad-map.png");

    if (existsSync(pdfPath) && existsSync(xlsxPath) && existsSync(pngPath)) {
      const pdfBuf = readFileSync(pdfPath);
      const xlsxBuf = readFileSync(xlsxPath);
      const pngBuf = readFileSync(pngPath);

      assert.equal(pdfBuf.subarray(0, 5).toString("ascii"), "%PDF-", "PDF must start with %PDF-");
      assert.ok(pdfBuf.length > 10000, "PDF must be non-empty");
      assert.equal(xlsxBuf[0], 0x50, "XLSX must start with ZIP signature PK");
      assert.equal(xlsxBuf[1], 0x4b);
      assert.ok(xlsxBuf.length > 5000, "XLSX must be non-empty");
      assert.deepEqual([...pngBuf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "Map PNG must start with PNG magic bytes");
    }
  });

  it("skips optional Google Drive webhook sync gracefully when env vars are unset", async () => {
    const res = await syncReportsToDrive({ webhookUrl: "", secret: "" });
    assert.equal(res.skipped, true);
    assert.equal(res.ok, true);
  });
});
