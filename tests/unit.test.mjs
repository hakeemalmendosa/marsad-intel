import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  isNoiseItem,
  filterNoiseItems,
  stripWordPressBoilerplate,
  isWithinAgeDays,
  MAX_THINK_TANK_AGE_DAYS
} from "../scripts/lib/rss.mjs";
import { deduplicateAndCluster, postAiSemanticDedupe } from "../scripts/lib/dedupe.mjs";
import { loadGazetteer, geocodeText, estimateSeverity } from "../scripts/lib/geo.mjs";
import {
  parseGeminiJson,
  sanitizeArabicText,
  createModelSession,
  callGeminiWithFallback,
  runFastTriage,
  runThinkTankSynthesis,
  runDeepBrief,
  shouldRunDeepBrief,
  updateMemory,
  DEEP_FALLBACK_CHAIN,
  MEMORY_MAX_CYCLES
} from "../scripts/lib/gemini.mjs";
import { eventsToCsv, sanitizeCsvCell, UTF8_BOM } from "../scripts/lib/csv.mjs";
import { buildCsvContent as clientBuildCsv, sanitizeCsvCell as clientSanitizeCsv } from "../site/js/export.js";
import { curateThinkTankInsights } from "../scripts/ingest.mjs";
import { syncReportsToDrive } from "../scripts/sync-drive.mjs";
import {
  dispatchReports,
  buildArabicEmailHtml,
  buildEmailSubject,
  buildTelegramBriefHtml,
  buildTelegramInlineKeyboard,
  formatKsaTimestamp
} from "../scripts/notify-report.mjs";

describe("v2.1 Pre-Ingestion Noise, WordPress Boilerplate & 30-Day Think-Tank Freshness", () => {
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
      { title: "Rethinking European Collective Defense", is_analysis: true, url: "https://warontherocks.com/1" }
    ];
    const { kept, dropped } = filterNoiseItems([...noisy, ...strategic]);
    assert.equal(dropped, noisy.length);
    assert.equal(kept.length, strategic.length);
  });

  it("strips WordPress RSS boilerplate cleanly", () => {
    const raw = "Strategic assessment of Gulf diplomacy. The post The Mecca Pact: Who it Involves appeared first on Gulf International Forum.";
    const cleaned = stripWordPressBoilerplate(raw);
    assert.equal(cleaned, "Strategic assessment of Gulf diplomacy.");
    assert.ok(!cleaned.includes("appeared first on"));
  });

  it("enforces MAX_THINK_TANK_AGE_DAYS = 30 and drops stale 2019-2020 archive entries", () => {
    assert.equal(MAX_THINK_TANK_AGE_DAYS, 30);
    const nowMs = new Date("2026-12-09T12:00:00Z").getTime();
    assert.equal(isWithinAgeDays("2019-11-15T00:00:00Z", 30, nowMs), false);
    assert.equal(isWithinAgeDays("2026-12-05T00:00:00Z", 30, nowMs), true);

    const { items, staleDropped } = curateThinkTankInsights(
      [
        {
          source_id: "tt-acrps",
          source_ar: "المركز العربي",
          source_en: "ACRPS",
          region_bias: "arabic_mena",
          lang: "en",
          is_analysis: true,
          title: "ACRPS Winter School Program 2020",
          snippet: "Old archive notice",
          url: "https://example.com/old",
          published_at: "2019-10-01T00:00:00Z"
        },
        {
          source_id: "tt-csis",
          source_ar: "CSIS",
          source_en: "CSIS",
          region_bias: "western",
          lang: "en",
          is_analysis: true,
          title: "Red Sea Maritime Risk Outlook",
          snippet: "Fresh December analysis",
          url: "https://example.com/fresh",
          published_at: "2026-12-08T10:00:00Z"
        }
      ],
      { nowMs }
    );
    assert.equal(staleDropped, 1);
    assert.equal(items.length, 1);
    assert.equal(items[0].title_en, "Red Sea Maritime Risk Outlook");
  });
});

describe("v2.1 Geolocation, Severity Calibration & Anti-Misclustering", () => {
  it("loads 160+ curated locations and calibrates Trafigura, Tesla/SpaceX, Riyadh, and Harvard HR", () => {
    const gaz = loadGazetteer();
    assert.ok(gaz.chokepoints.length + gaz.locations.length >= 160);

    // Trafigura earnings -> Geneva or Hormuz (NOT Tehran), severity capped <= 4
    const trafGeo = geocodeText("Trafigura posts record profit amid Iran war disruption");
    assert.equal(trafGeo.location_id, "geneva");
    assert.ok(estimateSeverity("Trafigura posts record profit amid Iran war", { sourceCount: 3 }) <= 4);

    // Tesla/SpaceX merger -> San Francisco (NOT Beijing)
    const techGeo = geocodeText("Tesla and SpaceX explore AI chip merger as Beijing watches");
    assert.equal(techGeo.location_id, "san-francisco");

    // Harvard HR staffer -> capped <= S2
    assert.ok(estimateSeverity("Harvard says manager accused of propaganda no longer at university") <= 2);

    // Houthis strike Riyadh -> Riyadh (NOT Sanaa)
    assert.equal(geocodeText("Houthis strike Riyadh's iconic Kingdom Tower").location_id, "riyadh");
  });

  it("prevents generic-country misclustering and merges post-AI duplicates (Kingdom Tower, AfD, Beirut, ICC)", () => {
    const now = new Date().toISOString();
    const separated = deduplicateAndCluster([
      { source_id: "a", source_ar: "A", source_en: "A", region_bias: "western", lang: "en", location_id: "sanaa", title: "Yemen migrant boat capsizes off coast", snippet: "", url: "https://e.com/1", published_at: now },
      { source_id: "b", source_ar: "B", source_en: "B", region_bias: "western", lang: "en", location_id: "riyadh", title: "Yemen's Houthis strike Riyadh Kingdom Tower", snippet: "", url: "https://e.com/2", published_at: now },
      { source_id: "c", source_ar: "C", source_en: "C", region_bias: "western", lang: "en", location_id: "moscow", title: "Russia unveils Sukhoi Su-75 stealth jet", snippet: "", url: "https://e.com/3", published_at: now },
      { source_id: "d", source_ar: "D", source_en: "D", region_bias: "markets_energy", lang: "en", location_id: "moscow", title: "EU tightens Russia oil sanctions on tankers", snippet: "", url: "https://e.com/4", published_at: now }
    ]);
    assert.equal(separated.length, 4);

    const unified = postAiSemanticDedupe([
      { id: "e1", title_ar: "استهداف برج المملكة في الرياض", title_en: "Houthis strike Riyadh Kingdom Tower", location_id: "riyadh", severity: 5, published_at: now, sources: [{ source_id: "bbc", source_en: "BBC", region_bias: "western", title: "Houthis strike Riyadh Kingdom Tower", url: "https://a.com/1" }] },
      { id: "e2", title_ar: "مقذوف يضرب ناطحة سحاب في الرياض وإصابة 13", title_en: "Houthi projectile hits Riyadh skyscraper injuring 13", location_id: "riyadh", severity: 5, published_at: now, sources: [{ source_id: "f24", source_en: "F24", region_bias: "western", title: "Houthi projectile hits Riyadh skyscraper", url: "https://a.com/2" }] },
      { id: "e3", title_ar: "اليمين المتطرف يتولى الحكم في ساكسونيا أنهالت", title_en: "Far right takes power in Saxony-Anhalt", location_id: "berlin", severity: 4, published_at: now, sources: [{ source_id: "dw", source_en: "DW", region_bias: "western", title: "AfD Ulrich Siegmund Saxony-Anhalt", url: "https://a.com/3" }] },
      { id: "e4", title_ar: "أولريش سيغموند يقود حكومة ساكسونيا", title_en: "Ulrich Siegmund elected in Saxony-Anhalt Germany", location_id: "berlin", severity: 4, published_at: now, sources: [{ source_id: "gdn", source_en: "Guardian", region_bias: "western", title: "Saxony-Anhalt Ulrich Siegmund", url: "https://a.com/4" }] }
    ]);
    assert.equal(unified.length, 2, "Duplicate Kingdom Tower and Saxony-Anhalt stories must merge cleanly");
    assert.equal(unified[0].source_count, 2);
    assert.equal(unified[1].source_count, 2);
  });
});

describe("v2.1 Dynamic 100% Chunking (59/59), Arabic Sanitizer, Deep Fallback & Think-Tank Synthesis", () => {
  it("sanitizes Hebrew/foreign script leaks, fixes ناطعات -> ناقلات, and rejects English leakage in _ar fields", () => {
    const hebrewLeak = sanitizeArabicText("أغיرت الطائرات على ميناء حيوي");
    assert.ok(!/[\u0590-\u05FF]/.test(hebrewLeak), "Hebrew characters must be stripped");
    assert.equal(sanitizeArabicText("هجوم يستهدف ناطعات النفط في الخليج"), "هجوم يستهدف ناقلات النفط في الخليج");
    const englishLeak = sanitizeArabicText(
      "This is a full English sentence accidentally placed inside an Arabic field",
      "انعكاسات اجتماعية ومعيشية متصاعدة في المنطقة"
    );
    assert.equal(englishLeak, "انعكاسات اجتماعية ومعيشية متصاعدة في المنطقة");
  });

  it("processes 100% of 59 events across 4 dynamic chunks (15+15+15+14) with zero unenriched tail events", async () => {
    const clusters = Array.from({ length: 59 }, (_, i) => ({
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
        title: `Strategic Event ${i + 1}`,
        snippet: "Summary",
        source_ar: "بي بي سي",
        source_en: "BBC",
        lang: "en"
      },
      sources: [{ source_id: "bbc", source_ar: "بي بي سي", source_en: "BBC", region_bias: "western", lang: "en", title: `Strategic Event ${i + 1}`, snippet: "Summary", url: `https://ex.com/${i}` }]
    }));

    let chunkCalls = 0;
    const mockFetch = async (_url, opts) => {
      chunkCalls++;
      const promptText = JSON.parse(opts.body).contents[0].parts[0].text;
      const marker = "Clusters:\n";
      const batch = JSON.parse(promptText.slice(promptText.indexOf(marker) + marker.length));
      const items = batch.map((b) => ({
        id: b.id,
        drop: false,
        title_ar: `تطور استراتيجي هام ${b.id}`,
        title_en: `Strategic development ${b.id}`,
        summary_ar: `ملخص إخباري ${b.id}`,
        summary_en: `Summary ${b.id}`,
        category: "energy",
        severity: 4,
        location_id: "riyadh",
        framing_consensus_ar: "توافق إقليمي في التغطية",
        framing_consensus_en: "Regional coverage consensus"
      }));
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items }) }] } }] })
      };
    };

    const res = await runFastTriage(clusters, {
      apiKey: "fake-key",
      fastModel: "gemini-3.5-flash-lite",
      chunkSize: 15,
      paceMs: 0,
      backoffMs: [0, 0],
      fetchImpl: mockFetch
    });

    assert.equal(chunkCalls, 4, "59 events must execute 4 full chunks (15+15+15+14)");
    assert.equal(res.events.length, 59);
    assert.equal(res.aiEnrichedCount, 59, "100% (59/59) of events must be AI-enriched");
  });

  it("caches permanently blocked 403/404 models across chunks and prioritizes winning model", async () => {
    const session = createModelSession({ paceMs: 0, backoffMs: [0, 0] });
    const callsByModel = [];
    const mockFetch = async (url) => {
      const m = url.match(/models\/([^:]+):generateContent/)?.[1];
      callsByModel.push(m);
      if (m === "dead-model-404") {
        return { ok: false, status: 404, text: async () => "Not found" };
      }
      if (m === "blocked-model-403") {
        return { ok: false, status: 403, text: async () => "Forbidden" };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ ok: true }) }] } }] })
      };
    };

    const models = ["dead-model-404", "blocked-model-403", "gemini-3.8-flash"];
    const r1 = await callGeminiWithFallback({ models, prompt: "chunk1", apiKey: "k", session, fetchImpl: mockFetch });
    const r2 = await callGeminiWithFallback({ models, prompt: "chunk2", apiKey: "k", session, fetchImpl: mockFetch });

    assert.equal(r1.ok, true);
    assert.equal(r1.modelUsed, "gemini-3.8-flash");
    assert.equal(r2.ok, true);
    assert.equal(r2.modelUsed, "gemini-3.8-flash");
    assert.deepEqual(
      callsByModel,
      ["dead-model-404", "blocked-model-403", "gemini-3.8-flash", "gemini-3.8-flash"],
      "404/403 models must be cached in session and skipped on chunk 2"
    );
  });

  it("retries transient 503 and 429 RPM errors with backoff and recovers cleanly", async () => {
    const session = createModelSession({ paceMs: 0, backoffMs: [0, 0] });
    let attempts = 0;
    const mockFetch = async () => {
      attempts += 1;
      if (attempts === 1) return { ok: false, status: 503, text: async () => "High demand spike" };
      if (attempts === 2) return { ok: false, status: 429, text: async () => "Rate limit exceeded" };
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ recovered: true }) }] } }] })
      };
    };

    const res = await callGeminiWithFallback({
      models: ["gemini-3.5-flash-lite"],
      prompt: "retry test",
      apiKey: "k",
      session,
      fetchImpl: mockFetch
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.recovered, true);
    assert.equal(attempts, 3, "Must retry twice on transient 503/429 and succeed on 3rd attempt");
  });

  it("synthesizes 100% of think-tank items into Arabic titles & bilingual takeaways", async () => {
    const tts = [
      { id: "tt-1", center_ar: "وار أون ذا روكس", center_en: "War on the Rocks", lang: "en", title_ar: "old", title_en: "Rethinking European Defense", snippet: "Analysis", takeaway_ar: "old", takeaway_en: "old" },
      { id: "tt-2", center_ar: "CSIS", center_en: "CSIS", lang: "en", title_ar: "old2", title_en: "Hormuz Shipping Scenarios", snippet: "Analysis", takeaway_ar: "old2", takeaway_en: "old2" }
    ];
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                items: [
                  { id: "tt-1", title_ar: "إعادة التفكير في الدفاع الأوروبي الجماعي", takeaway_ar: "أوروبا تتجه لتعزيز قدراتها الدفاعية الذاتية.", takeaway_en: "Europe accelerates autonomous defense posture." },
                  { id: "tt-2", title_ar: "سيناريوهات الملاحة في مضيق هرمز", takeaway_ar: "مخاطر متزايدة على ناقلات الطاقة في هرمز.", takeaway_en: "Rising risk premiums for Hormuz energy transit." }
                ]
              })
            }]
          }
        }]
      })
    });

    const out = await runThinkTankSynthesis(tts, { apiKey: "fake-key", paceMs: 0, backoffMs: [0, 0], fetchImpl: mockFetch });
    assert.equal(out.enrichedCount, 2);
    assert.equal(out.insights[0].title_ar, "إعادة التفكير في الدفاع الأوروبي الجماعي");
    assert.equal(out.insights[1].ai_enriched, true);
  });

  it("follows upgraded deep fallback chain, logs modelErrors, rejects Kabul<->Pyongyang, and guarantees rationale_en", async () => {
    const calledModels = [];
    const mockFetch = async (url) => {
      const m = url.match(/models\/([^:]+):generateContent/)?.[1];
      calledModels.push(m);
      if (m !== "gemini-3.5-flash-lite") {
        // Simulate permanent 404/billing-429 so each model advances cleanly without retry loops
        return {
          ok: false,
          status: m === "gemini-4-neon" ? 429 : 404,
          text: async () => (m === "gemini-4-neon" ? "You exceeded your current quota, please check your plan and billing details" : `Unavailable ${m}`)
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  tension_index: 81,
                  tension_level_ar: "حرج",
                  tension_level_en: "Critical",
                  overall_synthesis: { ar: "تحليل عام شامل للمشهد", en: "Comprehensive overview" },
                  four_lenses: {
                    economic: { risk_level: "high", headline_ar: "اقتصاد", headline_en: "Econ", analysis_ar: "تحليل اقتصادي", analysis_en: "Analysis", signals_ar: ["إشارة اقتصادية"], signals_en: ["S1"] },
                    military_strategic: { risk_level: "critical", headline_ar: "عسكري", headline_en: "Mil", analysis_ar: "تحليل عسكري", analysis_en: "Analysis", signals_ar: ["إشارة عسكرية"], signals_en: ["S2"] },
                    social: { risk_level: "elevated", headline_ar: "اجتماعي", headline_en: "Soc", analysis_ar: "تحليل اجتماعي", analysis_en: "Analysis", signals_ar: ["إشارة اجتماعية"], signals_en: ["S3"] },
                    diplomatic_political: { risk_level: "high", headline_ar: "دبلوماسي", headline_en: "Dip", analysis_ar: "تحليل دبلوماسي", analysis_en: "Analysis", signals_ar: ["إشارة دبلوماسية"], signals_en: ["S4"] }
                  },
                  calibration_review: { summary_ar: "تقييم التوقعات", summary_en: "Calibration", confirmed: [], shifted: [], invalidated: [], watchpoints: [], open_hypotheses: [{ ar: "فرضية مراقبة", en: "Hyp", confidence: 80 }] },
                  executive_brief: [{ tag_ar: "1", tag_en: "1", severity: 5, ar: "أولاً", en: "1" }, { tag_ar: "2", tag_en: "2", severity: 4, ar: "ثانياً", en: "2" }, { tag_ar: "3", tag_en: "3", severity: 4, ar: "ثالثاً", en: "3" }],
                  connections: [
                    { from_event_id: "evt-1", to_event_id: "evt-2", label_ar: "رابط هرمز ولندن", label_en: "Hormuz-London", rationale_ar: "أثر مباشر على برنت", rationale_en: "" },
                    { from_event_id: "evt-3", to_event_id: "evt-4", label_ar: "رابط ضعيف", label_en: "Weak", rationale_ar: "غير مرتبط", rationale_en: "Unrelated" },
                    { from_event_id: "evt-1", to_event_id: "evt-5", label_ar: "الرياض وهرمز", label_en: "Riyadh-Hormuz", rationale_ar: "تصعيد إقليمي", rationale_en: "" }
                  ],
                  macro_matrix: [{ sector_id: "oil_energy", direction: "up", rationale_ar: "صعود الخام", rationale_en: "" }]
                })
              }]
            }
          }]
        })
      };
    };

    const events = [
      { id: "evt-1", title_ar: "الرياض", title_en: "Riyadh", category: "geopolitics", severity: 5, region: "mena", location_id: "riyadh", location_ar: "الرياض", location_en: "Riyadh", lat: 24.71, lng: 46.67, source_count: 4 },
      { id: "evt-2", title_ar: "لندن", title_en: "London", category: "markets", severity: 4, region: "europe", location_id: "london", location_ar: "لندن", location_en: "London", lat: 51.5, lng: -0.12, source_count: 2 },
      { id: "evt-3", title_ar: "كابل", title_en: "Kabul", category: "geopolitics", severity: 5, region: "asia", location_id: "kabul", location_ar: "كابل", location_en: "Kabul", lat: 34.55, lng: 69.2, source_count: 2 },
      { id: "evt-4", title_ar: "بيونغ يانغ", title_en: "Pyongyang", category: "geopolitics", severity: 4, region: "asia", location_id: "pyongyang", location_ar: "بيونغ يانغ", location_en: "Pyongyang", lat: 39.03, lng: 125.76, source_count: 2 },
      { id: "evt-5", title_ar: "هرمز", title_en: "Hormuz", category: "energy", severity: 5, region: "mena", location_id: "hormuz", location_ar: "مضيق هرمز", location_en: "Strait of Hormuz", lat: 26.56, lng: 56.25, source_count: 3 }
    ];

    const deep = await runDeepBrief(events, {
      apiKey: "fake-key",
      deepModel: "gemini-4-neon",
      paceMs: 0,
      backoffMs: [0, 0],
      fetchImpl: mockFetch
    });
    assert.deepEqual(calledModels, DEEP_FALLBACK_CHAIN);
    assert.equal(deep.modelErrors.length, DEEP_FALLBACK_CHAIN.length - 1, "Must log exact failed model attempts before flash-lite succeeded");
    assert.equal(deep.connections.some((c) => c.from_location_en === "Kabul" && c.to_location_en === "Pyongyang"), false, "Kabul<->Pyongyang unrelated link must be rejected");
    for (const conn of deep.connections) {
      assert.ok(conn.rationale_en && conn.rationale_en.length > 5, "rationale_en must never be empty");
    }
    for (const m of deep.macro_matrix) {
      assert.ok(m.rationale_en && m.rationale_en.length > 5, "macro_matrix rationale_en must never be empty");
    }
    assert.equal(updateMemory({ cycles: Array.from({ length: 14 }, () => ({ timestamp: "2026-12-01T00:00:00Z", tension_index: 70 })) }, deep, events).cycles.length, MEMORY_MAX_CYCLES);
  });
});

describe("v2.2 Negative CSV Coordinates, Reports & Telegram Formatted Briefing", () => {
  it("exports negative numeric coordinates without quote prefix while blocking formulas", () => {
    assert.equal(sanitizeCsvCell(-71.0589), "-71.0589");
    assert.equal(sanitizeCsvCell("-0.1278"), "-0.1278");
    assert.equal(clientSanitizeCsv("-71.0589"), "-71.0589");
    assert.equal(sanitizeCsvCell("-1+1"), "'-1+1");
    assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");

    const sample = [{ id: "evt-1", published_at: "2026-12-09T10:00:00Z", severity: 4, category: "markets", region: "americas", location_ar: "بوسطن", location_en: "Boston", lat: 42.3601, lng: -71.0589, title_ar: "=اختبار", title_en: "+Alert", summary_ar: "ملخص", summary_en: "@Summary", source_count: 1, sources: [{ source_en: "BBC", url: "https://ex.com" }] }];
    for (const csv of [eventsToCsv(sample), clientBuildCsv(sample)]) {
      assert.equal(csv.charCodeAt(0), UTF8_BOM.charCodeAt(0));
      assert.ok(csv.includes(",42.3601,-71.0589,"), "Negative longitude must export cleanly as numeric");
      assert.ok(!csv.includes("'-71.0589"), "Negative longitude must NOT have leading apostrophe");
      assert.ok(csv.includes("'=اختبار"));
    }
  });

  it("builds HTML-escaped Arabic Telegram briefing (<= 4096 chars), sends via sendMessage (zero sendDocument) with inline keyboard", async () => {
    const sampleData = {
      meta: { updated_at: "2026-12-09T12:30:00Z" },
      telemetry: { aiMode: "gemini_live", activeDeepModel: "gemini-3.8-flash", activeFastModel: "gemini-3.5-flash-lite" },
      tension_index: 88,
      tension_delta: 4,
      tension_level_ar: "حرج — استنفار عالٍ",
      overall_synthesis: { ar: "ملخص استراتيجي عام <script> & تصعيد في هرمز." },
      four_lenses: {
        economic: { headline_ar: "ضغط على النفط & الشحن", analysis_ar: "تحليل اقتصادي" },
        military_strategic: { headline_ar: "تصعيد في الممرات", analysis_ar: "تحليل عسكري" },
        social: { headline_ar: "أثر معيشي مباشر", analysis_ar: "تحليل اجتماعي" },
        diplomatic_political: { headline_ar: "تحركات وساطة عاجلة", analysis_ar: "تحليل دبلوماسي" }
      },
      macro_matrix: [
        { sector_id: "oil_energy", direction: "up" },
        { sector_id: "global_shipping", direction: "volatile" },
        { sector_id: "gold", direction: "up" },
        { sector_id: "mena_gulf", direction: "volatile" }
      ],
      events: [
        { severity: 5, location_ar: "الرياض", title_ar: "تطور حرج <مهم> في الرياض & الخليج", summary_ar: "ملخص", source_count: 5, sources: [{ source_ar: "فرانس 24", url: "https://example.com/1?a=1&b=2" }] }
      ]
    };

    const subject = buildEmailSubject(sampleData);
    assert.ok(subject.includes("88/100"));
    const html = buildArabicEmailHtml(sampleData);
    assert.ok(html.includes('dir="rtl"'));
    assert.ok(html.includes("https://marsad-intel.pages.dev/reports/marsad-latest-brief.pdf"));

    assert.equal(formatKsaTimestamp("2026-12-09T12:30:00Z"), "2026-12-09 15:30 بتوقيت السعودية");

    const tgMsg = buildTelegramBriefHtml(sampleData);
    assert.ok(tgMsg.length <= 4096, "Telegram message must fit within 4096 chars");
    assert.ok(tgMsg.includes("🛰️ <b>مرصد | تقرير الوضع</b>"));
    assert.ok(tgMsg.includes("<b>88/100</b>"));
    assert.ok(tgMsg.includes("15:30 بتوقيت السعودية"));
    assert.ok(tgMsg.includes("💰 <b>اقتصادي:</b>"));
    assert.ok(tgMsg.includes("⚔️ <b>عسكري/استراتيجي:</b>"));
    assert.ok(tgMsg.includes("👥 <b>اجتماعي:</b>"));
    assert.ok(tgMsg.includes("🏛️ <b>دبلوماسي:</b>"));
    assert.ok(tgMsg.includes("النفط ↑ | الشحن ⇄ | الذهب ↑ | الخليج ⇄"));
    assert.ok(!tgMsg.includes("<script>"), "Raw HTML tags in dynamic text must be escaped");
    assert.ok(tgMsg.includes("&lt;script&gt;") && tgMsg.includes("&amp;"), "HTML entities must be escaped");
    assert.ok(tgMsg.includes('<a href="https://example.com/1?a=1&amp;b=2">المصدر</a>'));

    const kb = buildTelegramInlineKeyboard();
    const flatButtons = kb.inline_keyboard.flat();
    assert.equal(flatButtons.length, 3);
    assert.equal(flatButtons[0].url, "https://marsad-intel.pages.dev/");
    assert.equal(flatButtons[1].url, "https://marsad-intel.pages.dev/reports/marsad-latest-brief.pdf");
    assert.equal(flatButtons[2].url, "https://marsad-intel.pages.dev/reports/marsad-map.png");

    // Verify dispatchReports calls Telegram /sendMessage (NEVER /sendDocument) with HTML + inline keyboard
    let capturedUrl = "";
    let capturedBody = null;
    const mockTgFetch = async (url, opts) => {
      capturedUrl = url;
      capturedBody = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 999 } }) };
    };

    const dispatched = await dispatchReports({
      gmailUser: "",
      gmailAppPassword: "",
      telegramBotToken: "123:test-token",
      telegramChatId: "55555",
      fetchImpl: mockTgFetch
    });
    assert.equal(dispatched.email.skipped, true);
    assert.equal(dispatched.telegram.skipped, false);
    assert.equal(dispatched.telegram.ok, true);
    assert.ok(capturedUrl.endsWith("/sendMessage"), "Must call /sendMessage");
    assert.ok(!capturedUrl.includes("sendDocument"), "Must NEVER call /sendDocument");
    assert.equal(capturedBody.parse_mode, "HTML");
    assert.equal(capturedBody.disable_web_page_preview, true);
    assert.equal(capturedBody.reply_markup.inline_keyboard.flat().length, 3);

    const skipped = await dispatchReports({
      gmailUser: "",
      gmailAppPassword: "",
      telegramBotToken: "",
      telegramChatId: ""
    });
    assert.equal(skipped.email.skipped, true);
    assert.equal(skipped.telegram.skipped, true);

    const driveSkipped = await syncReportsToDrive({ webhookUrl: "", secret: "" });
    assert.equal(driveSkipped.skipped, true);
  });

  it("verifies generated PDF, XLSX, and Map PNG files are valid", () => {
    const reportsDir = join(process.cwd(), "site", "reports");
    const pdfPath = join(reportsDir, "marsad-latest-brief.pdf");
    const xlsxPath = join(reportsDir, "marsad-latest-data.xlsx");
    const pngPath = join(reportsDir, "marsad-map.png");
    if (existsSync(pdfPath) && existsSync(xlsxPath) && existsSync(pngPath)) {
      assert.equal(readFileSync(pdfPath).subarray(0, 5).toString("ascii"), "%PDF-");
      assert.equal(readFileSync(xlsxPath)[0], 0x50);
      assert.deepEqual([...readFileSync(pngPath).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    }
    assert.deepEqual(parseGeminiJson('{"ok":true}'), { ok: true });
    assert.equal(shouldRunDeepBrief({ forceReports: true }).run, true);
  });
});
