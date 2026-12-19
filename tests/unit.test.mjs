import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GEMINI_4_ALLOWLIST,
  isAllowedGemini4Model,
  assertAllowedGemini4Model,
  formatKsaDateTime,
  formatKsaShortTime,
  computeAgeMinutes,
  getFreshnessTag,
  computeEventFingerprint,
  createVerifiedEvent,
  createRunSnapshot,
  createForecastRecord
} from "../scripts/schema.mjs";
import {
  isNoiseItem,
  filterNoiseItems,
  filterStaleAndUndatedItems,
  stripWordPressBoilerplate,
  isWithinAgeDays,
  MAX_BREAKING_AGE_HOURS,
  MAX_THINK_TANK_AGE_DAYS
} from "../scripts/lib/rss.mjs";
import {
  deduplicateAndCluster,
  postAiSemanticDedupe,
  tagDeltaAgainstArchive
} from "../scripts/lib/dedupe.mjs";
import { loadGazetteer, geocodeText, estimateSeverity } from "../scripts/lib/geo.mjs";
import {
  parseGeminiJson,
  sanitizeArabicText,
  createModelSession,
  callGeminiWithFallback,
  runThreePassGen4Pipeline,
  enforceUrlGatekeeper,
  shouldRunDeepBrief,
  updateMemory,
  MEMORY_MAX_CYCLES
} from "../scripts/lib/gemini.mjs";
import {
  loadCumulativeMemory,
  updateCumulativeArchive,
  readRunsHistory,
  readEventsLedger,
  readForecastsLedger
} from "../scripts/lib/archive.mjs";
import { eventsToCsv, sanitizeCsvCell, UTF8_BOM } from "../scripts/lib/csv.mjs";
import { buildCsvContent as clientBuildCsv, sanitizeCsvCell as clientSanitizeCsv } from "../site/js/export.js";
import { curateThinkTankInsights } from "../scripts/ingest.mjs";
import { syncReportsToDrive } from "../scripts/sync-drive.mjs";
import {
  dispatchReports,
  selectTopHotspots,
  isHighPriorityEscalation,
  buildTelegramPhotoCaption,
  buildTelegramBriefMessages,
  buildTelegramInlineKeyboard,
  buildArabicEmailHtml,
  buildEmailSubject
} from "../scripts/notify-report.mjs";

describe("v3.0 Strict Gemini 4-Family Allowlist & Schema Contract", () => {
  it("enforces exact 4-model allowlist and rejects legacy/retired model IDs", () => {
    assert.deepEqual(
      [...GEMINI_4_ALLOWLIST],
      ["gemini-4-carbon", "gemini-4-neon", "gemini-helium", "gemini-4-hydrogen"]
    );
    for (const m of GEMINI_4_ALLOWLIST) {
      assert.equal(isAllowedGemini4Model(m), true);
      assert.equal(assertAllowedGemini4Model(m), m);
    }
    const disallowed = [
      ["gemini", "1.5", "pro"].join("-"),
      ["gemini", "2.5", "flash"].join("-"),
      ["gemini", "3.5", "flash", "lite"].join("-"),
      ["gemini", "4", "argon"].join("-"),
      "gpt-4o"
    ];
    for (const bad of disallowed) {
      assert.equal(isAllowedGemini4Model(bad), false);
      assert.throws(() => assertAllowedGemini4Model(bad), /Disallowed Gemini model/);
    }
  });

  it("formats Asia/Riyadh KSA timestamps (morning, afternoon, noon, midnight), freshness tags, and deterministic SHA-256 fingerprints", () => {
    const iso = "2026-12-19T01:15:00Z";
    assert.equal(formatKsaDateTime(iso), "2026-12-19 04:15 ص بتوقيت الرياض");
    assert.equal(formatKsaShortTime(iso), "04:15 بتوقيت الرياض");
    // Explicit morning & afternoon Asia/Riyadh (UTC+3) assertions
    assert.equal(formatKsaDateTime("2026-12-19T06:00:00Z"), "2026-12-19 09:00 ص بتوقيت الرياض");
    assert.equal(formatKsaDateTime("2026-12-19T11:30:00Z"), "2026-12-19 02:30 م بتوقيت الرياض");
    assert.equal(formatKsaShortTime("2026-12-19T11:30:00Z"), "14:30 بتوقيت الرياض");
    // Noon (12:00 م) & midnight (12:00 ص next day) boundary checks
    assert.equal(formatKsaDateTime("2026-12-19T09:00:00Z"), "2026-12-19 12:00 م بتوقيت الرياض");
    assert.equal(formatKsaDateTime("2026-12-19T21:00:00Z"), "2026-12-20 12:00 ص بتوقيت الرياض");
    const age = computeAgeMinutes(iso, new Date("2026-12-19T02:00:00Z").getTime());
    assert.equal(age, 45);
    assert.equal(getFreshnessTag(age).code, "breaking");

    const fp1 = computeEventFingerprint({
      title: "Strait of Hormuz tanker alert",
      locationId: "hormuz",
      publishedAtUtc: iso
    });
    const fp2 = computeEventFingerprint({
      title: "tanker alert Strait of Hormuz!",
      locationId: "hormuz",
      publishedAtUtc: iso
    });
    assert.equal(fp1.length, 16);
    assert.equal(fp1, fp2);

    const ve = createVerifiedEvent({
      title_ar: "تصعيد في هرمز",
      title_en: "Hormuz escalation",
      location_id: "hormuz",
      severity: 5,
      sourceTier: "T1",
      sourceUrl: "https://example.com/hormuz",
      publishedAtUtc: iso
    });
    assert.equal(ve.sourceTier, "T1");
    assert.equal(ve.publishedAtKsa, "2026-12-19 04:15 ص بتوقيت الرياض");
    assert.equal(ve.severity, 5);
  });
});

describe("v3.0 Provenance, Freshness Cutoffs, Noise & Anti-Misclustering", () => {
  it("drops noise, strips WordPress boilerplate, rejects undated/>48h breaking items, and keeps <=7d think tanks", () => {
    assert.equal(MAX_BREAKING_AGE_HOURS, 48);
    assert.equal(MAX_THINK_TANK_AGE_DAYS, 7);

    const noisy = [
      { title: "Real Madrid wins Champions League thriller", url: "https://example.com/sport/football/1" },
      { title: "Hong Kong driver, 82, arrested after pedestrian, 78, seriously hurt in crash", url: "https://example.com/news/2" },
      { title: "Découvrez Les Meilleurs Casinos Offrant des Virements Bancaires Sécurisés", is_analysis: true, url: "https://example.com/6" }
    ];
    for (const item of noisy) assert.equal(isNoiseItem(item), true);
    assert.equal(filterNoiseItems(noisy).dropped, 3);

    const cleaned = stripWordPressBoilerplate("Gulf analysis. The post Test appeared first on GIF.");
    assert.equal(cleaned, "Gulf analysis.");

    const nowMs = new Date("2026-12-19T01:00:00Z").getTime();
    const filtered = filterStaleAndUndatedItems(
      [
        { title: "Fresh breaking", publishedAtUtc: "2026-12-18T20:00:00Z", hasValidDate: true },
        { title: "Stale 72h", publishedAtUtc: "2026-12-15T20:00:00Z", hasValidDate: true },
        { title: "Undated", publishedAtUtc: null, hasValidDate: false }
      ],
      { maxAgeHours: 48, nowMs }
    );
    assert.equal(filtered.kept.length, 1);
    assert.equal(filtered.droppedStale, 1);
    assert.equal(filtered.droppedUndated, 1);

    assert.equal(isWithinAgeDays("2026-12-14T00:00:00Z", 7, nowMs), true);
    assert.equal(isWithinAgeDays("2026-12-01T00:00:00Z", 7, nowMs), false);

    const curated = curateThinkTankInsights(
      [
        { source_id: "tt-1", source_ar: "CSIS", source_en: "CSIS", sourceTier: "T1", region_bias: "western", lang: "en", is_analysis: true, title: "Old 20d paper", snippet: "old", url: "https://ex.com/old", published_at: "2026-11-28T00:00:00Z" },
        { source_id: "tt-2", source_ar: "CSIS", source_en: "CSIS", sourceTier: "T1", region_bias: "western", lang: "en", is_analysis: true, title: "Fresh 3d paper", snippet: "fresh", url: "https://ex.com/fresh", published_at: "2026-12-16T00:00:00Z" }
      ],
      { nowMs, maxAgeDays: 7 }
    );
    assert.equal(curated.items.length, 1);
    assert.equal(curated.staleDropped, 1);
  });

  it("promotes highest sourceTier (T1>T2>T3), computes corroborationCount, and tags delta vs archive", () => {
    const now = "2026-12-19T00:30:00Z";
    const gaz = loadGazetteer();
    assert.ok(gaz.chokepoints.length + gaz.locations.length >= 160);
    assert.equal(geocodeText("Houthis strike Riyadh's iconic Kingdom Tower").location_id, "riyadh");
    assert.ok(estimateSeverity("Harvard says manager accused of propaganda no longer at university") <= 2);

    const clusters = deduplicateAndCluster([
      { source_id: "gdelt", source_ar: "GDELT", source_en: "GDELT", sourceTier: "T3", region_bias: "asian_global", lang: "en", location_id: "riyadh", title: "Houthis launch missile toward Riyadh Kingdom Tower", snippet: "", url: "https://ex.com/1", published_at: now },
      { source_id: "bbc", source_ar: "بي بي سي", source_en: "BBC World", sourceTier: "T1", region_bias: "western", lang: "en", location_id: "riyadh", title: "Houthis launch missile toward Riyadh Kingdom Tower facility", snippet: "", url: "https://ex.com/2", published_at: now }
    ]);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].corroborationCount, 2);
    assert.equal(clusters[0].sourceTier, "T1");
    assert.ok(clusters[0].fingerprint);

    const seenSet = new Set([clusters[0].fingerprint]);
    const tagged = tagDeltaAgainstArchive(
      [
        { id: "e1", fingerprint: clusters[0].fingerprint },
        { id: "e2", fingerprint: "abcdef0123456789" }
      ],
      seenSet
    );
    assert.equal(tagged[0].isNewSinceLastRun, false);
    assert.equal(tagged[0].deltaStatus, "updateToExisting");
    assert.equal(tagged[1].isNewSinceLastRun, true);
    assert.equal(tagged[1].deltaStatus, "new");

    const unified = postAiSemanticDedupe([
      { id: "e1", title_ar: "استهداف برج المملكة في الرياض", title_en: "Houthis strike Riyadh Kingdom Tower", location_id: "riyadh", severity: 5, sourceTier: "T2", published_at: now, sources: [{ source_id: "aj", source_en: "Al Jazeera", sourceTier: "T2", region_bias: "arabic_mena", title: "Houthis strike Riyadh Kingdom Tower", url: "https://a.com/1" }] },
      { id: "e2", title_ar: "مقذوف يضرب ناطحة سحاب في الرياض", title_en: "Houthi projectile hits Riyadh skyscraper", location_id: "riyadh", severity: 5, sourceTier: "T1", published_at: now, sources: [{ source_id: "bbc", source_en: "BBC", sourceTier: "T1", region_bias: "western", title: "Houthi projectile hits Riyadh skyscraper", url: "https://a.com/2" }] }
    ]);
    assert.equal(unified.length, 1);
    assert.equal(unified[0].sourceTier, "T1");
    assert.equal(unified[0].corroborationCount, 2);
  });
});

describe("v3.0 3-Pass Gen-4 Pipeline, Auto Free-Tier Downgrade & URL Gatekeeper", () => {
  it("sanitizes Arabic leaks, runs 3-pass Paid->Free Gen-4 auto-downgrade, retries 503/429, and strips hallucinated URLs", async () => {
    assert.equal(sanitizeArabicText("هجوم يستهدف ناطعات النفط"), "هجوم يستهدف ناقلات النفط");
    assert.ok(!/[\u0590-\u05FF]/.test(sanitizeArabicText("أغיرت الطائرات")));

    // 3x backoff recovery test on single Gen-4 model
    let tries = 0;
    const retryRes = await callGeminiWithFallback({
      models: ["gemini-helium"],
      prompt: "retry test",
      apiKey: "test-key",
      paceMs: 0,
      backoffMs: [0, 0, 0],
      fetchImpl: async () => {
        tries++;
        if (tries < 3) return { ok: false, status: tries === 1 ? 503 : 429, text: async () => "Busy" };
        return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }) };
      }
    });
    assert.equal(retryRes.ok, true);
    assert.equal(tries, 3);

    // Full 3-pass pipeline test: gemini-4-neon returns paid-tier 429 -> clean downgrade to Free Gen-4 Multi-Pass
    const nowIso = "2026-12-19T01:00:00Z";
    const clusters = [
      {
        cluster_id: "evt-1",
        fingerprint: "fp11111111111111",
        published_at: nowIso,
        source_count: 2,
        corroborationCount: 2,
        corroboratedSources: ["BBC World", "Al Jazeera"],
        sourceTier: "T1",
        perspectives: ["western", "arabic_mena"],
        lead: {
          location_id: "hormuz",
          location_ar: "مضيق هرمز",
          location_en: "Strait of Hormuz",
          lat: 26.56,
          lng: 56.25,
          region: "mena",
          category: "energy",
          severity: 5,
          is_chokepoint: true,
          chokepoint_id: "hormuz",
          title: "Tanker disruption in Strait of Hormuz",
          snippet: "Shipping alert in Hormuz",
          source_ar: "بي بي سي",
          source_en: "BBC World",
          sourceTier: "T1",
          lang: "en"
        },
        sources: [
          { source_id: "bbc", source_ar: "بي بي سي", source_en: "BBC World", sourceTier: "T1", region_bias: "western", lang: "en", title: "Tanker disruption in Strait of Hormuz", snippet: "Shipping alert", url: "https://bbc.example/hormuz", published_at: nowIso }
        ]
      }
    ];
    const urlWhitelist = new Set(["https://bbc.example/hormuz"]);

    const called = [];
    const mockFetch = async (url, opts) => {
      const m = url.match(/models\/([^:]+):generateContent/)?.[1];
      const reqBody = JSON.parse(opts.body);
      const level = reqBody?.generationConfig?.thinkingConfig?.thinkingLevel || "";
      called.push({ model: m, level });

      // Simulate Free API key blocking gemini-4-neon & gemini-4-carbon
      if (m === "gemini-4-neon" || m === "gemini-4-carbon") {
        return { ok: false, status: 429, text: async () => "You exceeded your current quota, please check your plan and billing details" };
      }
      const promptText = reqBody.contents[0].parts[0].text;
      if (promptText.includes("Clusters:")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    items: [{
                      id: "evt-1",
                      drop: false,
                      title_ar: "اضطراب ملاحي لناقلات النفط في مضيق هرمز",
                      title_en: "Oil tanker disruption in Strait of Hormuz",
                      summary_ar: "تحذير ملاحي يرفع علاوة التأمين في هرمز.",
                      summary_en: "Maritime alert raises Hormuz insurance premiums.",
                      category: "energy",
                      severity: 5,
                      location_id: "hormuz",
                      framing_consensus_ar: "اتفاق على حساسية الممر البحري.",
                      framing_consensus_en: "Consensus on maritime corridor risk."
                    }]
                  })
                }]
              }
            }]
          })
        };
      }
      if (promptText.includes("Pass 3") || promptText.includes("Adversarial") || promptText.includes("PASS 3") || promptText.includes("ADVERSARIAL")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    global_tension: 83,
                    gulf_tension: 88,
                    what_changed_since_last_run: {
                      ar: "تصاعد المخاطر البحرية في مضيق هرمز مقارنة بالقراءة السابقة.",
                      bullets_ar: ["تصاعد التوتر البحري في هرمز"]
                    },
                    overall_synthesis_ar: "تطور حرج في مضيق هرمز يضغط على إمدادات الطاقة وأسواق الخليج.",
                    severity_adjustments: [],
                    audit_notes_ar: "تم التحقق من كافة الادعاءات والمصادر."
                  })
                }]
              }
            }]
          })
        };
      }
      // Pass 2 response (intentionally includes one hallucinated forecast evidenceUrl to test gatekeeper!)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  global_tension: 82,
                  gulf_tension: 87,
                  tension_level_ar: "حرج — استنفار عالٍ",
                  tension_level_en: "Critical Alert",
                  what_changed_since_last_run: {
                    ar: "تغير ملموس في هرمز.",
                    en: "Notable shift in Hormuz.",
                    bullets_ar: ["تصاعد مخاطر الملاحة في هرمز"],
                    bullets_en: ["Rising shipping risks in Hormuz"]
                  },
                  overall_synthesis: { ar: "ملخص عام أولي.", en: "Initial overview." },
                  four_lenses: {
                    economic: { risk_level: "critical", headline_ar: "ارتفاع النفط", headline_en: "Oil up", analysis_ar: "ضغط على الخام.", analysis_en: "Crude pressure.", signals_ar: ["برنت"], signals_en: ["Brent"] },
                    military_strategic: { risk_level: "critical", headline_ar: "استنفار بحري", headline_en: "Naval alert", analysis_ar: "جاهزية عالية.", analysis_en: "High readiness.", signals_ar: ["هرمز"], signals_en: ["Hormuz"] },
                    social: { risk_level: "elevated", headline_ar: "تكاليف الشحن", headline_en: "Freight costs", analysis_ar: "أثر تضخمي.", analysis_en: "Inflation impact.", signals_ar: ["تضخم"], signals_en: ["CPI"] },
                    diplomatic_political: { risk_level: "high", headline_ar: "تحرك دولي", headline_en: "Diplomacy", analysis_ar: "مشاورات طارئة.", analysis_en: "Urgent talks.", signals_ar: ["وساطة"], signals_en: ["Mediation"] }
                  },
                  calibration_review: { summary_ar: "تحقق توقع سابق.", summary_en: "Prior forecast verified.", confirmed: ["هرمز"], shifted: [], invalidated: [], watchpoints: ["مضيق هرمز"], open_hypotheses: [] },
                  forecast_grades: [
                    { forecastId: "fc-prev-1", status: "VERIFIED", evidenceUrl: "https://hallucinated.bad/fake" }
                  ],
                  open_forecasts: [
                    { claim: "استمرار ارتفاع تأمين الناقلات خلال 48 ساعة", claim_en: "Tanker insurance stays elevated for 48h", region: "mena", horizonHours: 48, confidence: 82 }
                  ],
                  executive_brief: [{ tag_ar: "طاقة", tag_en: "Energy", severity: 5, ar: "تصعيد في هرمز", en: "Hormuz escalation" }],
                  connections: [],
                  macro_matrix: [{ sector_id: "oil_energy", direction: "up", rationale_ar: "صعود برنت", rationale_en: "Brent up" }]
                })
              }]
            }
          }]
        })
      };
    };

    const res = await runThreePassGen4Pipeline({
      clusters,
      thinkTankInsights: [],
      cumulativeMemory: {
        lastFiveRuns: [createRunSnapshot({ globalTension: 74, gulfTension: 76 })],
        openForecasts: [createForecastRecord({ forecastId: "fc-prev-1", claim: "توقع تصعيد هرمز" })],
        baseline7dGlobal: 75,
        baseline7dGulf: 77
      },
      urlWhitelist,
      apiKey: "fake-free-key",
      apiTier: "auto",
      forceDeep: true,
      paceMs: 0,
      backoffMs: [0, 0, 0],
      nowMs: new Date(nowIso).getTime(),
      fetchImpl: mockFetch
    });

    assert.equal(res.aiMode, "gemini_live");
    assert.equal(res.apiTierMode, "free_gen4", "Must cleanly downgrade to free_gen4 after paid model 429");
    assert.ok(called.every((c) => isAllowedGemini4Model(c.model)), "Every single called model must be in Gen-4 allowlist");
    assert.equal(res.passModels.pass1, "gemini-helium");
    assert.equal(res.passModels.pass2, "gemini-helium");
    assert.equal(res.passModels.pass3, "gemini-helium");
    assert.equal(res.global_tension, 83);
    assert.equal(res.gulf_tension, 88);
    assert.equal(res.urlAudit.rejectedUrlsCount >= 1, true, "Hallucinated forecast URL must be caught and stripped");
    assert.equal(res.forecast_grades[0].evidenceUrl, "", "Hallucinated URL must be wiped");

    // Direct URL gatekeeper unit test on events
    const badEvent = createVerifiedEvent({
      title_ar: "خبر",
      sourceUrl: "https://fake-hallucinated.example/xyz",
      sources: [
        { source_ar: "مزيف", url: "https://fake-hallucinated.example/xyz" },
        { source_ar: "بي بي سي", url: "https://bbc.example/hormuz" }
      ]
    });
    const audit = enforceUrlGatekeeper({ events: [badEvent], urlWhitelist });
    assert.equal(audit.rejectedUrlsCount >= 1, true);
    assert.equal(badEvent.sourceUrl, "https://bbc.example/hormuz");
    assert.equal(badEvent.urlVerified, true);
  });
});

describe("v3.0 Append-Only Cumulative Archive, CSV Safety & Telegram Image-First Delivery", () => {
  it("appends runs, deduplicates events ledger, tracks forecast accuracy, and never wipes history", () => {
    const tmpArchive = mkdtempSync(join(tmpdir(), "marsad-archive-"));
    try {
      const ev1 = createVerifiedEvent({
        eventId: "evt-1",
        fingerprint: "aaaa1111bbbb2222",
        title_ar: "حدث في هرمز",
        location_ar: "مضيق هرمز",
        region: "mena",
        severity: 5,
        sourceTier: "T1",
        sourceName: "BBC",
        sourceUrl: "https://bbc.example/1",
        corroborationCount: 2,
        publishedAtUtc: "2026-12-18T12:00:00Z"
      });
      const payload1 = {
        meta: { updated_at: "2026-12-18T12:00:00Z", dropped_stale_count: 3 },
        telemetry: { apiTierMode: "free_gen4", modelsUsed: ["gemini-helium"], passModels: { pass1: "gemini-helium", pass2: "gemini-helium", pass3: "gemini-helium" } },
        tension_index: 76,
        gulf_tension: 80,
        tension_delta: 0,
        overall_synthesis: { ar: "ملخص الجلسة الأولى" },
        runSnapshot: createRunSnapshot({ runId: "run-202612181200", timestampUtc: "2026-12-18T12:00:00Z", globalTension: 76, gulfTension: 80, verifiedCount: 1 }),
        events: [ev1],
        forecasts: [createForecastRecord({ forecastId: "fc-1", claim: "استمرار التوتر", status: "PENDING" })]
      };
      updateCumulativeArchive(payload1, { archiveDir: tmpArchive });

      const payload2 = {
        meta: { updated_at: "2026-12-19T01:00:00Z", dropped_stale_count: 2 },
        telemetry: { apiTierMode: "paid_gen4", modelsUsed: ["gemini-helium", "gemini-4-neon", "gemini-4-carbon"] },
        tension_index: 84,
        gulf_tension: 88,
        tension_delta: 8,
        overall_synthesis: { ar: "ملخص الجلسة الثانية" },
        runSnapshot: createRunSnapshot({ runId: "run-202612190100", timestampUtc: "2026-12-19T01:00:00Z", globalTension: 84, gulfTension: 88, tensionDelta: 8, verifiedCount: 1 }),
        events: [{ ...ev1, corroborationCount: 4 }],
        forecast_grades: [{ forecastId: "fc-1", status: "VERIFIED", evidenceUrl: "https://bbc.example/1" }],
        forecasts: [createForecastRecord({ forecastId: "fc-2", claim: "توقع جديد", status: "PENDING" })]
      };
      const out2 = updateCumulativeArchive(payload2, { archiveDir: tmpArchive });

      assert.equal(readRunsHistory(tmpArchive).length, 2, "Append-only runs_history must preserve both runs");
      const ledger = readEventsLedger(tmpArchive);
      assert.equal(ledger.length, 1, "Same fingerprint updates existing event rather than duplicating");
      assert.equal(Number(ledger[0].corroboration_count), 4);
      const fcs = readForecastsLedger(tmpArchive);
      assert.equal(fcs.length, 2);
      assert.equal(out2.forecastAccuracyPct, 100);

      const mem = loadCumulativeMemory(tmpArchive);
      assert.equal(mem.runs.length, 2);
      assert.equal(mem.seenFingerprints.includes("aaaa1111bbbb2222"), true);
    } finally {
      rmSync(tmpArchive, { recursive: true, force: true });
    }
  });

  it("exports negative numeric coordinates cleanly while blocking spreadsheet formulas", () => {
    assert.equal(sanitizeCsvCell(-71.0589), "-71.0589");
    assert.equal(clientSanitizeCsv("-71.0589"), "-71.0589");
    assert.equal(sanitizeCsvCell("-1+1"), "'-1+1");
    assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");

    const sample = [
      createVerifiedEvent({
        id: "evt-1",
        publishedAtUtc: "2026-12-19T01:00:00Z",
        severity: 4,
        category: "markets",
        region: "americas",
        location_ar: "بوسطن",
        location_en: "Boston",
        lat: 42.3601,
        lng: -71.0589,
        title_ar: "=اختبار",
        title_en: "+Alert",
        summary_ar: "ملخص",
        summary_en: "@Summary",
        sourceTier: "T1",
        sourceUrl: "https://ex.com",
        sources: [{ source_en: "BBC", sourceTier: "T1", url: "https://ex.com" }]
      })
    ];
    for (const csv of [eventsToCsv(sample), clientBuildCsv(sample)]) {
      assert.equal(csv.charCodeAt(0), UTF8_BOM.charCodeAt(0));
      assert.ok(csv.includes(",42.3601,-71.0589,"));
      assert.ok(!csv.includes("'-71.0589"));
      assert.ok(csv.includes("'=اختبار"));
    }
  });

  it("sends Telegram map via sendPhoto (caption <= 950) + HTML sendMessage with zero PDF attachments", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "marsad-tg-"));
    try {
      const sampleData = {
        meta: { updated_at: "2026-12-19T01:15:00Z" },
        telemetry: { aiMode: "gemini_live", apiTierMode: "free_gen4", modelsUsed: ["gemini-helium"] },
        tension_index: 86,
        gulf_tension: 90,
        tension_delta: 9,
        tension_level_ar: "حرج — استنفار عالٍ",
        forecast_accuracy_pct: 85,
        what_changed_since_last_run: {
          ar: "تصعيد ملحوظ في مضيق هرمز مقارنة بالقراءة السابقة.",
          bullets_ar: ["تصاعد التوتر البحري في هرمز", "ارتفاع علاوة التأمين"]
        },
        overall_synthesis: { ar: "ملخص استراتيجي <script> & تصعيد في هرمز." },
        four_lenses: {
          economic: { headline_ar: "ضغط على النفط & الشحن", analysis_ar: "تحليل اقتصادي" },
          military_strategic: { headline_ar: "تصعيد في الممرات", analysis_ar: "تحليل عسكري" },
          social: { headline_ar: "أثر معيشي مباشر", analysis_ar: "تحليل اجتماعي" },
          diplomatic_political: { headline_ar: "تحركات وساطة عاجلة", analysis_ar: "تحليل دبلوماسي" }
        },
        events: [
          createVerifiedEvent({
            eventId: "evt-1",
            severity: 5,
            region: "mena",
            is_chokepoint: true,
            location_ar: "مضيق هرمز",
            title_ar: "تطور حرج <مهم> في هرمز & الخليج",
            sourceName: "بي بي سي",
            sourceTier: "T1",
            sourceUrl: "https://example.com/1?a=1&b=2",
            corroborationCount: 3,
            publishedAtUtc: "2026-12-19T01:00:00Z",
            sources: [{ source_ar: "بي بي سي", sourceTier: "T1", url: "https://example.com/1?a=1&b=2" }]
          })
        ]
      };

      assert.equal(isHighPriorityEscalation(sampleData), true);
      assert.equal(selectTopHotspots(sampleData.events, 5).length, 1);

      const caption = buildTelegramPhotoCaption(sampleData);
      assert.ok(caption.length <= 950, `Caption must be <= 950 chars, got ${caption.length}`);
      assert.ok(caption.includes("🚨"));
      assert.ok(caption.includes("86/100"));
      assert.ok(caption.includes("90/100"));
      assert.ok(caption.includes("بتوقيت الرياض"));

      const msgs = buildTelegramBriefMessages(sampleData);
      assert.ok(msgs.length >= 1);
      for (const m of msgs) {
        assert.ok(m.length <= 3900);
        assert.ok(!m.includes("<script>"));
      }
      assert.ok(msgs[0].includes("ما تغيّر عن القراءة السابقة"));
      assert.ok(msgs[0].includes("بي بي سي — T1"));
      assert.ok(msgs[0].includes("مؤكد (3 مصادر)"));
      assert.ok(msgs[0].includes("04:00 بتوقيت الرياض"));

      const kb = buildTelegramInlineKeyboard();
      assert.equal(kb.inline_keyboard.flat().length, 2);

      // Write temp latest.json & minimal PNG
      const latestPath = join(tmpDir, "latest.json");
      const pngPath = join(tmpDir, "marsad-map.png");
      writeFileSync(latestPath, JSON.stringify(sampleData), "utf8");
      writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

      const endpoints = [];
      const mockFetch = async (url) => {
        endpoints.push(url);
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 101 } }) };
      };

      const res = await dispatchReports({
        latestJsonPath: latestPath,
        reportsDir: tmpDir,
        gmailUser: "",
        gmailAppPassword: "",
        telegramBotToken: "123:tok",
        telegramChatId: "777",
        fetchImpl: mockFetch
      });
      assert.equal(res.telegram.ok, true);
      assert.ok(endpoints[0].endsWith("/sendPhoto"), "First Telegram call must be /sendPhoto");
      assert.ok(endpoints[1].endsWith("/sendMessage"), "Second Telegram call must be /sendMessage");
      assert.ok(endpoints.every((u) => !u.includes("sendDocument")), "Must NEVER call /sendDocument");

      assert.ok(buildEmailSubject(sampleData).includes("86/100"));
      assert.ok(buildArabicEmailHtml(sampleData).includes("marsad-cumulative-intel.xlsx"));

      const driveSkipped = await syncReportsToDrive({ webhookUrl: "", secret: "" });
      assert.equal(driveSkipped.skipped, true);
      assert.deepEqual(parseGeminiJson('{"ok":true}'), { ok: true });
      assert.equal(shouldRunDeepBrief({ forceReports: true }).run, true);
      assert.equal(
        updateMemory({ cycles: Array.from({ length: 14 }, () => ({ timestamp: "2026-12-01T00:00:00Z", tension_index: 70 })) }, { tension_index: 80 }, sampleData.events).cycles.length,
        MEMORY_MAX_CYCLES
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
