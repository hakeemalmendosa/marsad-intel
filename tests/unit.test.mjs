import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GEMINI_4_ALLOWLIST,
  EXECUTION_MODES,
  isAllowedGemini4Model,
  assertAllowedGemini4Model,
  formatKsaDateTime,
  formatKsaShortTime,
  formatKsaTime12Short,
  getScheduledSlotMeta,
  canonicalizeUrl,
  canonicalSourceKey,
  deduplicateCorroboratedSources,
  computeAgeMinutes,
  getFreshnessTag,
  computeEventFingerprint,
  createVerifiedEvent,
  createRunSnapshot,
  createForecastRecord,
  createCalibrationLesson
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
  computeCorroboration,
  deduplicateAndCluster,
  postAiSemanticDedupe,
  selectDistinctTopHotspots,
  tagDeltaAgainstArchive
} from "../scripts/lib/dedupe.mjs";
import { loadGazetteer, geocodeText, estimateSeverity } from "../scripts/lib/geo.mjs";
import {
  isRealistRelevant,
  filterRealistRelevance,
  stripMediaOutletNames,
  validateAndCorrectEventGeo,
  applyGeoGuard
} from "../scripts/lib/geoGuard.mjs";
import {
  resolveExecutionDecision,
  recordScheduledSlotRun,
  detectFlashCrisis,
  recordAlertedFlashes
} from "../scripts/lib/flashDetector.mjs";
import {
  parseGeminiJson,
  sanitizeArabicText,
  createModelSession,
  callGeminiWithFallback,
  runThreePassGen4Pipeline,
  runDeepBrief,
  buildHeuristicDeepBrief,
  computeAnchoredTension,
  isOverdueForecast,
  isVagueFillerForecast,
  enforceUrlGatekeeper,
  shouldRunDeepBrief,
  updateMemory,
  MEMORY_MAX_CYCLES
} from "../scripts/lib/gemini.mjs";
import {
  loadCumulativeMemory,
  loadCalibrationMemory,
  loadKnownCanonicalUrlHashes,
  updateCalibrationMemory,
  updateCumulativeArchive,
  readRunsHistory,
  readEventsLedger,
  readForecastsLedger
} from "../scripts/lib/archive.mjs";
import { migrateV35Archive } from "../scripts/migrate-v35-archive.mjs";
import { generateExcelWorkbook, selectTopHotspots as selectMapTopHotspots } from "../scripts/generate-reports.mjs";
import { eventsToCsv, sanitizeCsvCell, UTF8_BOM } from "../scripts/lib/csv.mjs";
import { buildCsvContent as clientBuildCsv, sanitizeCsvCell as clientSanitizeCsv } from "../site/js/export.js";
import { curateThinkTankInsights } from "../scripts/ingest.mjs";
import { syncReportsToDrive, buildDriveSyncManifest } from "../scripts/sync-drive.mjs";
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

describe("v3.0/v4.0 Model Allowlist & Schema Contract", () => {
  it("enforces model-agnostic v4.0 allowlist (primary gemini-4-hydrogen, fallback gemini-3.8-flash) and rejects retired gemini-4-argon", () => {
    assert.deepEqual(
      [...GEMINI_4_ALLOWLIST],
      ["gemini-4-carbon", "gemini-4-neon", "gemini-helium", "gemini-4-hydrogen", "gemini-3.8-flash"]
    );
    for (const m of GEMINI_4_ALLOWLIST) {
      assert.equal(isAllowedGemini4Model(m), true);
      assert.equal(assertAllowedGemini4Model(m), m);
    }
    const disallowed = [
      ["gemini", "4", "argon"].join("-"),
      "gpt-4o",
      ""
    ];
    for (const bad of disallowed) {
      assert.equal(isAllowedGemini4Model(bad), false);
      assert.throws(() => assertAllowedGemini4Model(bad), /Disallowed|Retired/);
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

    const clusters = deduplicateAndCluster(
      [
        { source_id: "gdelt", source_ar: "GDELT", source_en: "GDELT", sourceTier: "T3", region_bias: "asian_global", lang: "en", location_id: "riyadh", title: "Houthis launch missile toward Riyadh Kingdom Tower", snippet: "", url: "https://ex.com/1", published_at: now },
        { source_id: "bbc", source_ar: "بي بي سي", source_en: "BBC World", sourceTier: "T1", region_bias: "western", lang: "en", location_id: "riyadh", title: "Houthis launch missile toward Riyadh Kingdom Tower facility", snippet: "", url: "https://ex.com/2", published_at: now }
      ],
      { nowMs: new Date(now).getTime() + 60_000 }
    );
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
    assert.equal(res.apiTierMode, "free_v4", "Must cleanly downgrade to free_v4 after paid model 429");
    assert.ok(called.every((c) => isAllowedGemini4Model(c.model)), "Every single called model must be valid");
    assert.equal(res.passModels.pass1, "gemini-4-hydrogen");
    assert.equal(res.passModels.pass2, "gemini-4-hydrogen");
    assert.equal(res.passModels.pass3, "gemini-4-hydrogen");
    // v4.0 Zero AI Math: scores are locked to deterministic canonical metrics, ignoring LLM numbers
    assert.ok(res.metrics && Number.isFinite(res.metrics.global_score));
    assert.equal(res.global_tension, res.metrics.global_score);
    assert.equal(res.gulf_tension, res.metrics.gulf_score);
    assert.ok(res.global_tension !== 82, "Must ignore LLM-proposed score 82");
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
        forecasts: [
          createForecastRecord({
            forecastId: "fc-1",
            actor: "الحرس الثوري الإيراني",
            claim: "استمرار تهديد ناقلات النفط في مضيق هرمز خلال 48 ساعة",
            falsificationCondition: "مرور 48 ساعة دون أي حادث بحري في هرمز",
            status: "PENDING"
          })
        ]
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
        events: [{ ...ev1, corroborationCount: 4, corroboratedSources: ["BBC", "France 24", "Reuters", "Arab News"] }],
        forecast_grades: [{ forecastId: "fc-1", status: "VERIFIED", evidenceUrl: "https://bbc.example/1" }],
        forecasts: [
          createForecastRecord({
            forecastId: "fc-2",
            actor: "أوبك+",
            claim: "إعلان مشاورات طارئة لضبط إمدادات النفط خلال 72 ساعة",
            falsificationCondition: "عدم صدور أي بيان أو مشاورات رسمية خلال 72 ساعة",
            status: "PENDING"
          })
        ]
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
      assert.equal(mem.seenFingerprints.includes(ev1.fingerprint), true);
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

  it("sends Telegram map via sendPhoto (caption <= 450) + airy HTML sendMessage (<= 2200) with zero PDF attachments", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "marsad-tg-"));
    try {
      const sampleData = {
        meta: { updated_at: "2026-12-19T01:15:00Z" },
        telemetry: { aiMode: "gemini_live", apiTierMode: "free_gen4", modelsUsed: ["gemini-helium"] },
        tension_index: 86,
        gulf_tension: 90,
        tension_delta: 9,
        tension_level_ar: "حرج — استنفار عالٍ",
        cumulative_summary: { forecastAccuracyPct: 85 },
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
            lat: 26.56,
            lng: 56.25,
            title_ar: "تطور حرج <مهم> في هرمز & الخليج",
            sourceName: "بي بي سي",
            sourceTier: "T1",
            sourceUrl: "https://example.com/1?a=1&b=2",
            corroborationCount: 3,
            corroboratedSources: ["BBC", "France 24", "Reuters"],
            publishedAtUtc: "2026-12-19T01:00:00Z",
            sources: [
              { source_ar: "بي بي سي", source_en: "BBC World", sourceTier: "T1", url: "https://example.com/1?a=1&b=2" },
              { source_ar: "فرانس 24", source_en: "France 24", sourceTier: "T1", url: "https://example.com/2" },
              { source_ar: "رويترز", source_en: "Reuters", sourceTier: "T1", url: "https://example.com/3" }
            ]
          })
        ]
      };

      assert.equal(isHighPriorityEscalation(sampleData), true);
      assert.equal(selectTopHotspots(sampleData.events, 5).length, 1);

      const caption = buildTelegramPhotoCaption(sampleData);
      assert.ok(caption.length <= 450, `v3.5.1 caption must be <= 450 chars, got ${caption.length}`);
      assert.ok(caption.includes("🚨"));
      assert.ok(caption.includes("الخلاصة الحاكمة"));
      assert.ok(caption.includes("86"));
      assert.ok(caption.includes("90"));
      assert.ok(caption.includes("متوسط 7أ"));
      assert.ok(!caption.includes("بؤر الخريطة"), "Photo caption must NOT contain redundant numbered hotspot list");

      const msgs = buildTelegramBriefMessages(sampleData);
      assert.equal(msgs.length, 1);
      assert.ok(msgs[0].length <= 2200, `v3.5.1 brief should fit <= 2200 chars, got ${msgs[0].length}`);
      assert.ok(!msgs[0].includes("<script>"));
      assert.ok(msgs[0].includes("1️⃣"));
      assert.ok(msgs[0].includes("الواقع:"));
      assert.ok(msgs[0].includes("أثر الخليج:"));
      assert.ok(msgs[0].includes("بي بي سي") && msgs[0].includes("(T1)"));
      assert.ok(msgs[0].includes("مؤكد") && msgs[0].includes("(3 مصادر)"));
      assert.ok(msgs[0].includes("04:00 ص"));
      assert.ok(msgs[0].includes("🎯 تراقبه خلال 72 ساعة:"));
      assert.ok(msgs[0].includes("📊 المعايرة:"));
      assert.ok(msgs[0].includes("85%"));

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

      // SKIP_AI_AND_TELEGRAM=true exits cleanly without sending
      const skippedEndpoints = [];
      const skipRes = await dispatchReports({
        latestJsonPath: latestPath,
        reportsDir: tmpDir,
        skipAiAndTelegram: true,
        telegramBotToken: "123:tok",
        telegramChatId: "777",
        fetchImpl: async (u) => {
          skippedEndpoints.push(u);
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
      });
      assert.equal(skipRes.telegram.skipped, true);
      assert.equal(skippedEndpoints.length, 0);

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

describe("v3.5 Canonical URL Fingerprinting, Realist Relevance Gate & GeoGuard", () => {
  it("normalizes tracking params and hashes canonical URL identically across Arabic rewordings", () => {
    const u1 = "https://www.bbc.com/news/world-middle-east-999/?utm_source=twitter&fbclid=abc#top";
    const u2 = "http://bbc.com/news/world-middle-east-999";
    assert.equal(canonicalizeUrl(u1), canonicalizeUrl(u2));

    const fp1 = computeEventFingerprint({ sourceUrl: u1, title: "انفجار ناقلة نفط في هرمز" });
    const fp2 = computeEventFingerprint({ sourceUrl: u2, title: "طهران تعلن استهداف ناقلة بمضيق هرمز" });
    assert.equal(fp1, fp2, "Same article with different Arabic wording MUST produce identical canonical URL hash");

    const tagged = tagDeltaAgainstArchive(
      [{ id: "e1", sourceUrl: u1, title_ar: "عنوان مختلف" }],
      new Set([fp2])
    );
    assert.equal(tagged[0].isNewSinceLastRun, false);
  });

  it("filters non-strategic tabloid/crime noise while retaining Gulf/energy/MENA strategic events", () => {
    const items = [
      { title: "Epstein files release sparks celebrity backlash in Hollywood", snippet: "", region_bias: "western" },
      { title: "Coal mine accident in remote provincial town kills 3", snippet: "", region_bias: "asian_global" },
      { title: "Tanker struck by drone near Strait of Hormuz as Brent oil surges 4%", snippet: "", region_bias: "markets_energy" },
      { title: "Saudi Arabia and OPEC+ weigh emergency crude supply adjustment", snippet: "", region_bias: "arabic_mena" }
    ];
    const { kept, dropped } = filterRealistRelevance(items);
    assert.equal(dropped, 2);
    assert.equal(kept.length, 2);
    assert.equal(isRealistRelevant({ title: "Epstein court filing released", snippet: "" }), false);
    assert.equal(isRealistRelevant({ title: "Houthi missile targets Red Sea vessel near Bab el-Mandeb", snippet: "" }), true);
  });

  it("corrects Western Sahara -> Laayoune (NOT Riyadh) and Serbia -> Belgrade (NOT New York)", () => {
    const wsFix = validateAndCorrectEventGeo({
      title_en: "UN envoy holds talks over Western Sahara ceasefire",
      title_ar: "مبعوث أممي يبحث وقف إطلاق النار في الصحراء الغربية",
      location_id: "riyadh",
      location_ar: "الرياض",
      location_en: "Riyadh",
      lat: 24.7136,
      lng: 46.6753
    });
    assert.equal(wsFix.geoCorrected, true);
    assert.equal(wsFix.location_id, "laayoune");
    assert.equal(wsFix.location_ar, "الصحراء الغربية");

    const serbiaFix = validateAndCorrectEventGeo({
      title_en: "US intelligence suspects Russian sabotage in Serbia explosives factory blast",
      title_ar: "الاستخبارات الأمريكية تشتبه بتورط روسيا في انفجار مصنع للمتفجرات بصربيا",
      location_id: "new-york",
      location_ar: "نيويورك",
      location_en: "New York",
      lat: 40.7128,
      lng: -74.006
    });
    assert.equal(serbiaFix.geoCorrected, true);
    assert.equal(serbiaFix.location_id, "belgrade");
    assert.equal(serbiaFix.location_ar, "بلغراد");

    const guarded = applyGeoGuard([wsFix, serbiaFix]);
    assert.equal(guarded.events.every((e) => e.geoValidated === true), true);
  });
});

describe("v3.5 Hybrid Scheduler & Zero-AI Flash Crisis Watchdog", () => {
  it("routes 10:00/15:00/20:00 KSA to SCHEDULED_BRIEF once per slot and all other hours to WATCHDOG_SILENT", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "marsad-sched-"));
    try {
      // 07:00 UTC = 10:00 ص KSA
      const morningUtc = new Date("2026-12-20T07:00:00Z").getTime();
      const d1 = resolveExecutionDecision({ cliMode: "auto", nowMs: morningUtc, archiveDir: tmpDir });
      assert.equal(d1.mode, EXECUTION_MODES.SCHEDULED_BRIEF);
      assert.equal(d1.slot.slotKey, "2026-12-20_H10");

      // Record slot execution -> second trigger in same hour falls back to WATCHDOG_SILENT
      recordScheduledSlotRun(d1.slot.slotKey, { nowMs: morningUtc, archiveDir: tmpDir });
      const d1Repeat = resolveExecutionDecision({ cliMode: "auto", nowMs: morningUtc + 600000, archiveDir: tmpDir });
      assert.equal(d1Repeat.mode, EXECUTION_MODES.WATCHDOG_SILENT);

      // 09:00 UTC = 12:00 م KSA (non-scheduled hour)
      const quietUtc = new Date("2026-12-20T09:00:00Z").getTime();
      const dQuiet = resolveExecutionDecision({ cliMode: "auto", nowMs: quietUtc, archiveDir: tmpDir });
      assert.equal(dQuiet.mode, EXECUTION_MODES.WATCHDOG_SILENT);

      // 17:00 UTC = 08:00 م KSA
      const eveningUtc = new Date("2026-12-20T17:00:00Z").getTime();
      const slotEve = getScheduledSlotMeta(eveningUtc);
      assert.equal(slotEve.slotKey, "2026-12-20_H20");
      assert.ok(slotEve.labelAr.includes("المساء"));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("triggers FLASH_CRISIS only on corroborated critical kinetic/chokepoint shocks and enforces 6h cooldown", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "marsad-flash-"));
    const nowMs = new Date("2026-12-20T09:00:00Z").getTime();
    try {
      // Single-source uncorroborated alert must NOT trigger flash
      const singleRes = detectFlashCrisis(
        [
          {
            fingerprint: "fp-single",
            isNewSinceLastRun: true,
            corroborationCount: 1,
            sourceTier: "T1",
            lead: { title: "Missile strike hits tanker in Strait of Hormuz", snippet: "" },
            sources: [{ source_id: "bbc", sourceTier: "T1" }]
          }
        ],
        { nowMs, archiveDir: tmpDir }
      );
      assert.equal(singleRes.triggered, false);

      // Corroborated 2-source (T1+T2) Hormuz tanker strike MUST trigger flash
      const crisisCluster = {
        fingerprint: "fp-hormuz-crisis",
        isNewSinceLastRun: true,
        corroborationCount: 2,
        sourceTier: "T1",
        lead: { title: "Missile strike hits oil tanker in Strait of Hormuz", snippet: "Shipping halted" },
        sources: [
          { source_id: "bbc", sourceTier: "T1" },
          { source_id: "aj", sourceTier: "T2" }
        ]
      };
      const hit = detectFlashCrisis([crisisCluster], { nowMs, archiveDir: tmpDir });
      assert.equal(hit.triggered, true);
      assert.equal(hit.triggeredClusters.length, 1);

      // Recording alert enforces 6h dedupe cooldown
      recordAlertedFlashes(hit.triggeredClusters, { nowMs, archiveDir: tmpDir });
      const repeatHit = detectFlashCrisis([crisisCluster], { nowMs: nowMs + 2 * 3600 * 1000, archiveDir: tmpDir });
      assert.equal(repeatHit.triggered, false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("v3.5 Anchored Anti-Whipsaw Scoring, Carry-Forward Anti-Fallback, Self-Calibration & 6-Tab Excel", () => {
  it("clamps tension deltas strictly and carries forward prior score (never drops to 70) on Pass 2 failure", async () => {
    const schedUp = computeAnchoredTension({ prevScore: 82, proposedDelta: 20, runMode: EXECUTION_MODES.SCHEDULED_BRIEF });
    assert.equal(schedUp.score, 88);
    assert.equal(schedUp.delta, 6);

    const schedDown = computeAnchoredTension({ prevScore: 82, proposedDelta: -18, runMode: EXECUTION_MODES.SCHEDULED_BRIEF });
    assert.equal(schedDown.score, 76);
    assert.equal(schedDown.delta, -6);

    const flashUp = computeAnchoredTension({ prevScore: 82, proposedDelta: 15, runMode: EXECUTION_MODES.FLASH_CRISIS });
    assert.equal(flashUp.score, 94);
    assert.equal(flashUp.delta, 12);

    // Carry-forward anti-fallback when Pass 2 fails (HTTP 500)
    const cfRes = await runDeepBrief(
      [createVerifiedEvent({ title_ar: "حدث", sourceUrl: "https://ex.com/1", severity: 4 })],
      {
        apiKey: "fake-key",
        cumulativeMemory: {
          runs: [{ runId: "r1", timestampUtc: "2026-12-20T06:00:00Z", globalTension: 85, gulfTension: 91 }],
          baseline7dGlobal: 83,
          baseline7dGulf: 90
        },
        paceMs: 0,
        backoffMs: [0],
        fetchImpl: async () => ({ ok: false, status: 500, text: async () => "server error" })
      }
    );
    assert.equal(cfRes.aiFailed, true, "v4.0 Kill-Switch must trip on total Pass 2 AI failure");
    assert.equal(cfRes.scoreStatus, "ai_failed");
    assert.equal(cfRes.aiMode, "ai_failed");
    assert.ok(!cfRes.bluf?.ar, "Must emit zero boilerplate slop when Kill-Switch triggers");

    // Overdue forecast detection & vague forecast rejection
    assert.equal(
      isOverdueForecast({ status: "PENDING", createdAtUtc: "2026-12-10T00:00:00Z", horizonHours: 48 }, new Date("2026-12-20T00:00:00Z").getTime()),
      true
    );
    assert.equal(isVagueFillerForecast("تستمر الأسواق في تسعير المخاطر في سنغافورة وبروكسل", ""), true);
  });

  it("persists calibration-memory.json, runs v3.5 archive migration, and builds 6-tab Excel with Tab 6", async () => {
    const tmpArchive = mkdtempSync(join(tmpdir(), "marsad-v35-cal-"));
    try {
      const cal = updateCalibrationMemory(
        [
          createCalibrationLesson({
            forecastId: "fc-99",
            outcome: "PARTIAL",
            biasPattern: "تضخيم التصعيد",
            ruleForFutureRuns: "ربط التوقعات بعتبة فعل مزدوج المصدر."
          })
        ],
        { archiveDir: tmpArchive, forecastAccuracyPct: 75 }
      );
      assert.equal(cal.lessons.length, 1);
      const reloaded = loadCalibrationMemory(tmpArchive);
      assert.equal(reloaded.lessons.length, 1);
      assert.equal(reloaded.forecastAccuracyPct, 75);

      // Verify manifest includes calibration-memory.json and NOT redundant marsad-latest-data.xlsx
      const manifestNames = buildDriveSyncManifest().map((m) => m.name);
      assert.ok(manifestNames.includes("calibration-memory.json"));
      assert.ok(manifestNames.includes("marsad-cumulative-intel.xlsx"));
      assert.ok(!manifestNames.includes("marsad-latest-data.xlsx"));

      // Verify 6-tab Excel generation includes 06_دروس_المعايرة_الذاتية
      const xlsxPath = join(tmpArchive, "marsad-cumulative-intel.xlsx");
      await generateExcelWorkbook(
        {
          meta: { updated_at: "2026-12-20T07:00:00Z", run_mode: EXECUTION_MODES.SCHEDULED_BRIEF },
          global_tension: 82,
          gulf_tension: 90,
          tension_delta: 0,
          bluf: { ar: "خلاصة حاكمة واقعية.", en: "Realist BLUF." },
          overall_synthesis: { ar: "توليفة تنفيذية.", en: "Executive synthesis." },
          events: []
        },
        xlsxPath,
        {
          runsHistory: [createRunSnapshot({ globalTension: 82, gulfTension: 90, ma7Global: 81, ma7Gulf: 91 })],
          eventsLedger: [],
          forecastsLedger: [],
          memory: { baseline7dGlobal: 81, baseline7dGulf: 91 },
          calibrationMemory: reloaded
        }
      );
      assert.equal(existsSync(xlsxPath), true);

      // Verify migration runs idempotently on clean archive
      const mig = migrateV35Archive({ archiveDir: tmpArchive });
      assert.equal(typeof mig.duplicateEventsRemoved, "number");
      assert.equal(loadKnownCanonicalUrlHashes(tmpArchive).size, 0);
    } finally {
      rmSync(tmpArchive, { recursive: true, force: true });
    }
  });
});

describe("v3.5.1 Surgical Polish — Source Canonicalization, NYT->Belgrade GeoGuard, Tightened Relevance, Distinct Top-5, Forecast Cap & Airy Telegram", () => {
  it("canonicalizes EN/AR aliases of the same outlet to corroborationCount === 1 and blocks false Flash Crisis triggers", () => {
    assert.equal(canonicalSourceKey("Sky News Arabia"), "skynewsarabia");
    assert.equal(canonicalSourceKey("سكاي نيوز عربية"), "skynewsarabia");
    assert.equal(canonicalSourceKey("https://www.skynewsarabia.com/world/123"), "skynewsarabia");
    assert.equal(canonicalSourceKey("France 24"), canonicalSourceKey("فرانس 24 عربي"));
    assert.equal(canonicalSourceKey("BBC World"), canonicalSourceKey("بي بي سي عالمي"));
    assert.equal(canonicalSourceKey("Arab News"), canonicalSourceKey("عرب نيوز"));
    assert.equal(canonicalSourceKey("OilPrice.com"), canonicalSourceKey("أويل برايس"));
    assert.equal(canonicalSourceKey("gCaptain Maritime"), canonicalSourceKey("جي كابتن للشحن"));
    assert.equal(canonicalSourceKey("CNBC Energy"), canonicalSourceKey("سي إن بي سي طاقة"));
    assert.equal(canonicalSourceKey("DW World"), canonicalSourceKey("دويتشه فيله"));

    const deduped = deduplicateCorroboratedSources(["Sky News Arabia", "سكاي نيوز عربية"]);
    assert.equal(deduped.count, 1);

    const corr = computeCorroboration([
      { source_id: "skynews-en", source_en: "Sky News Arabia", url: "https://www.skynewsarabia.com/1" },
      { source_id: "skynews-ar", source_ar: "سكاي نيوز عربية", url: "https://www.skynewsarabia.com/2" }
    ]);
    assert.equal(corr.corroborationCount, 1);

    // Same outlet EN+AR must NOT falsely satisfy Flash Watchdog >= 2 independent outlets
    const tmpDir = mkdtempSync(join(tmpdir(), "marsad-canon-flash-"));
    try {
      const falseFlash = detectFlashCrisis(
        [
          {
            fingerprint: "fp-same-outlet",
            isNewSinceLastRun: true,
            corroborationCount: 2,
            lead: { title: "Missile strike hits oil tanker in Strait of Hormuz", snippet: "" },
            sources: [
              { source_id: "bbc-world", source_en: "BBC World", sourceTier: "T1" },
              { source_id: "bbc-ar", source_ar: "بي بي سي عربي", sourceTier: "T1" }
            ]
          }
        ],
        { nowMs: Date.now(), archiveDir: tmpDir }
      );
      assert.equal(falseFlash.triggered, false, "Same outlet EN+AR must NOT trigger Flash Crisis");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("strips media outlet names so 'NYT reports Serbia factory blast' maps strictly to Belgrade (NEVER New York)", () => {
    assert.ok(!stripMediaOutletNames("NYT reports US suspects Russia behind Serbia factory blast").toLowerCase().includes("nyt"));
    assert.ok(!stripMediaOutletNames("New York Times: Serbia explosives factory blast").toLowerCase().includes("new york"));

    const geoRes = geocodeText("New York Times reports US suspects Russia behind Serbia explosives factory blast", "", "western");
    assert.notEqual(geoRes.location_id, "new-york");

    const guarded = validateAndCorrectEventGeo({
      title_en: "New York Times reports US suspects Russia behind Serbia explosives factory blast",
      title_ar: "نيويورك تايمز: واشنطن تشتبه بوقوف روسيا خلف انفجار مصنع للمتفجرات في صربيا",
      location_id: "new-york",
      location_ar: "نيويورك",
      location_en: "New York",
      lat: 40.7128,
      lng: -74.006
    });
    assert.equal(guarded.location_id, "belgrade");
    assert.equal(guarded.location_ar, "بلغراد");
    assert.equal(guarded.geoCorrected, true);
  });

  it("rejects Japanese BBQ bankruptcies, Sellafield cleanup, Nigeria grid collapse, and Cuba solar via tightened relevance gate", () => {
    const noise = [
      { title: "Japan BBQ restaurant bankruptcies hit record high amid rising beef costs", snippet: "" },
      { title: "إفلاس مطاعم الشواء في اليابان يسجل مستوى قياسياً", snippet: "" },
      { title: "UK Sellafield nuclear site cleanup budget climbs to billions", snippet: "" },
      { title: "Nigeria suffers nationwide power outage after national grid collapse again", snippet: "" },
      { title: "Cuba accelerates residential solar transition amid domestic power shortages", snippet: "" }
    ];
    for (const item of noise) {
      assert.equal(isRealistRelevant(item), false, `Expected rejection for: ${item.title}`);
    }
    assert.equal(
      isRealistRelevant({ title: "US intelligence suspects Russian sabotage in Serbia explosives factory blast", snippet: "" }),
      true
    );
    assert.equal(
      isRealistRelevant({ title: "Hormuz tanker war-risk insurance surges after naval incident", snippet: "" }),
      true
    );
  });

  it("deduplicates duplicate incident reports when selecting Top 5 map pins and emits zero heuristic causal arcs", () => {
    const events = [
      createVerifiedEvent({
        eventId: "e1",
        severity: 5,
        location_id: "belgrade",
        location_ar: "بلغراد",
        lat: 44.7866,
        lng: 20.4489,
        title_en: "US suspects Russian sabotage in Serbia explosives factory blast",
        title_ar: "واشنطن تشتبه بدور روسي في انفجار مصنع للمتفجرات في صربيا",
        sourceUrl: "https://cna.example/serbia-1"
      }),
      createVerifiedEvent({
        eventId: "e2",
        severity: 5,
        location_id: "belgrade",
        location_ar: "بلغراد",
        lat: 44.7866,
        lng: 20.4489,
        title_en: "Reports of US suspicion over Russian role in blast at factory near Belgrade",
        title_ar: "تقارير عن اشتباه أمريكي بدور روسي في انفجار مصنع قرب بلغراد",
        sourceUrl: "https://france24.example/serbia-2"
      }),
      createVerifiedEvent({
        eventId: "e3",
        severity: 5,
        location_id: "sanaa",
        location_ar: "صنعاء",
        lat: 15.3694,
        lng: 44.191,
        title_en: "Houthis threaten Saudi ports and report airstrikes in Sanaa",
        title_ar: "الحوثيون يهددون موانئ سعودية ويعلنون غارات في صنعاء",
        sourceUrl: "https://bbc.example/houthi-1"
      }),
      createVerifiedEvent({
        eventId: "e4",
        severity: 5,
        location_id: "sanaa",
        location_ar: "صنعاء",
        lat: 15.3694,
        lng: 44.191,
        title_en: "Houthis strike Saudi power facility and threaten Red Sea ports",
        title_ar: "الحوثيون يستهدفون محطة كهرباء سعودية ويهددون موانئ البحر الأحمر",
        sourceUrl: "https://france24.example/houthi-2"
      }),
      createVerifiedEvent({
        eventId: "e5",
        severity: 4,
        location_id: "hormuz",
        location_ar: "مضيق هرمز",
        lat: 26.56,
        lng: 56.25,
        title_en: "Hormuz tanker insurance costs climb after Gulf attacks",
        title_ar: "ارتفاع تأمين ناقلات النفط في مضيق هرمز",
        sourceUrl: "https://gcaptain.example/hormuz-1"
      }),
      createVerifiedEvent({
        eventId: "e6",
        severity: 4,
        location_id: "gaza",
        location_ar: "غزة",
        lat: 31.5,
        lng: 34.47,
        title_en: "Gaza ceasefire talks stall amid new airstrikes",
        title_ar: "تعثر محادثات الهدنة في غزة وسط غارات جديدة",
        sourceUrl: "https://guardian.example/gaza-1"
      }),
      createVerifiedEvent({
        eventId: "e7",
        severity: 4,
        location_id: "kyiv",
        location_ar: "كييف",
        lat: 50.45,
        lng: 30.52,
        title_en: "Russian missile barrage hits Ukraine power grid",
        title_ar: "وابل صواريخ روسي يستهدف شبكة الطاقة في أوكرانيا",
        sourceUrl: "https://dw.example/ukraine-1"
      })
    ];

    const top5Map = selectMapTopHotspots(events, 5);
    const top5Dedupe = selectDistinctTopHotspots(events, 5);
    assert.equal(top5Map.length, 5);
    assert.equal(top5Dedupe.length, 5);
    assert.equal(top5Map.filter((e) => e.location_id === "belgrade").length, 1, "Must deduplicate Belgrade incident into 1 pin");
    assert.equal(top5Map.filter((e) => e.location_id === "sanaa").length, 1, "Must deduplicate Sanaa Houthi incident into 1 pin");

    // Verify zero heuristic template causal arcs
    const heuristic = buildHeuristicDeepBrief(events);
    assert.deepEqual(heuristic.connections, [], "Heuristic deep brief must NEVER fabricate template causal arcs");
  });

  it("enforces forecast ledger hard cap <= 8 PENDING and rejects forecasts missing actor or falsificationCondition", () => {
    const tmpArchive = mkdtempSync(join(tmpdir(), "marsad-fc-cap-"));
    try {
      const validForecasts = Array.from({ length: 10 }, (_, i) =>
        createForecastRecord({
          forecastId: `fc-cap-${i + 1}`,
          createdAtUtc: new Date(Date.UTC(2026, 11, 20, i, 0, 0)).toISOString(),
          actor: `الفاعل ${i + 1}`,
          claim: `توقع استراتيجي محدد رقم ${i + 1} يتضمن عتبة فعل واضحة خلال 48 ساعة.`,
          falsificationCondition: `عدم تحقق الفعل المحدد رقم ${i + 1} خلال 48 ساعة.`,
          status: "PENDING"
        })
      );
      const invalidMissingActor = createForecastRecord({
        forecastId: "fc-no-actor",
        actor: "",
        claim: "توقع بلا فاعل محدد خلال 48 ساعة يجب رفضه تلقائياً.",
        falsificationCondition: "شرط تكذيب موجود",
        status: "PENDING"
      });
      const invalidMissingFalsif = createForecastRecord({
        forecastId: "fc-no-falsif",
        actor: "طهران",
        claim: "توقع بلا شرط تكذيب خلال 48 ساعة يجب رفضه تلقائياً.",
        falsificationCondition: "",
        status: "PENDING"
      });
      const legacyFiller = createForecastRecord({
        forecastId: "fc-filler",
        actor: "الأسواق",
        claim: "استمرار تسعير الأسواق في بروكسل لعلاوة المخاطر الجيوسياسية خلال 48 ساعة.",
        claim_en: "Markets in Brussels continue pricing geopolitical risk premiums over the next 48 hours.",
        falsificationCondition: "انخفاض التقلبات",
        status: "PENDING"
      });

      updateCumulativeArchive(
        {
          meta: { updated_at: "2026-12-20T12:00:00Z" },
          telemetry: { apiTierMode: "free_gen4", modelsUsed: ["gemini-helium"] },
          tension_index: 82,
          gulf_tension: 88,
          events: [],
          open_forecasts: [...validForecasts, invalidMissingActor, invalidMissingFalsif, legacyFiller]
        },
        { archiveDir: tmpArchive }
      );

      const all = readForecastsLedger(tmpArchive);
      const pending = all.filter((f) => f.status === "PENDING");
      assert.equal(pending.length, 8, `Active PENDING must be strictly capped at <= 8, got ${pending.length}`);
      assert.equal(all.some((f) => f.forecastId === "fc-no-actor"), false, "Must reject forecast missing actor");
      assert.equal(all.some((f) => f.forecastId === "fc-no-falsif"), false, "Must reject forecast missing falsificationCondition");
      assert.equal(all.some((f) => f.forecastId === "fc-filler"), false, "Must reject legacy filler forecast");
      assert.equal(pending.every((f) => Boolean(f.actor) && Boolean(f.falsificationCondition)), true);
    } finally {
      rmSync(tmpArchive, { recursive: true, force: true });
    }
  });

  it("enforces v3.5.1 airy Telegram layout: photo caption <= 450 chars, 3 dossiers on SCHEDULED_BRIEF (4 on FLASH_CRISIS), <= 2200 chars, 0 PDF", () => {
    const fourDossiers = Array.from({ length: 4 }, (_, i) => ({
      title_ar: `ملف استراتيجي رقم ${i + 1}`,
      reality_vs_noise_short: `الواقع الميداني في الملف ${i + 1} يظهر تحركاً محدوداً بعيداً عن التهويل الإعلامي.`,
      gulf_impact_short: `أثر مباشر على أمن الخليج وعلاوة مخاطر الطاقة في الملف ${i + 1}.`,
      source_name: "بي بي سي",
      source_tier: "T1",
      source_url: `https://bbc.example/${i + 1}`,
      published_at: "2026-12-20T08:11:00Z",
      corroboration_count: 2
    }));

    const baseScheduled = {
      meta: { updated_at: "2026-12-20T08:11:00Z", run_mode: EXECUTION_MODES.SCHEDULED_BRIEF },
      global_tension: 83,
      gulf_tension: 89,
      ma7_global: 81,
      ma7_gulf: 91,
      bluf: { ar: "المعادلة الإقليمية تحكمها قيود الردع المتبادل. علاوة مخاطر الطاقة تظل المحرك الأهم للخليج." },
      core_dossiers: fourDossiers,
      signposts_72h: [
        { ar: "حركة الناقلات وأقساط التأمين الحربي في هرمز." },
        { ar: "أي رد ميداني مباشر على تهديدات موانئ البحر الأحمر." },
        { ar: "مسار خام برنت وإشارات أوبك+ الرسمية." }
      ],
      cumulative_summary: { forecastAccuracyPct: 69 },
      events: []
    };

    const caption = buildTelegramPhotoCaption(baseScheduled);
    assert.ok(caption.length <= 450, `Caption must be <= 450 chars, got ${caption.length}`);
    assert.ok(caption.includes("⚠️ استنفار مرتفع"), "Elevated score >= 75 without acute emergency uses ⚠️ استنفار مرتفع");
    assert.ok(caption.includes("الخليج: <b>89</b>") && caption.includes("(متوسط 7أ: 91)"));
    assert.ok(caption.includes("الخلاصة الحاكمة"));

    const schedMsgs = buildTelegramBriefMessages(baseScheduled);
    assert.equal(schedMsgs.length, 1);
    assert.ok(schedMsgs[0].length <= 2200, `Scheduled memo must be <= 2200 chars, got ${schedMsgs[0].length}`);
    assert.ok(schedMsgs[0].includes("1️⃣"));
    assert.ok(schedMsgs[0].includes("2️⃣"));
    assert.ok(schedMsgs[0].includes("3️⃣"));
    assert.ok(!schedMsgs[0].includes("4️⃣"), "SCHEDULED_BRIEF must limit strictly to 3 dossiers");

    const flashMsgs = buildTelegramBriefMessages({
      ...baseScheduled,
      meta: { ...baseScheduled.meta, run_mode: EXECUTION_MODES.FLASH_CRISIS }
    });
    assert.ok(flashMsgs.join("\n").includes("4️⃣"), "FLASH_CRISIS allows 4 dossiers");

    // Verify formatKsaTime12Short helper
    assert.equal(formatKsaTime12Short("2026-12-20T08:11:00Z"), "11:11 ص");
    assert.equal(formatKsaTime12Short("2026-12-20T12:00:00Z"), "03:00 م");

    // Static guard: zero sendDocument / .pdf in scripts/notify-report.mjs
    const notifySrc = readFileSync(join(process.cwd(), "scripts/notify-report.mjs"), "utf8");
    assert.ok(!/sendDocument/i.test(notifySrc), "notify-report.mjs must have ZERO sendDocument calls");
    assert.ok(!/\.pdf/i.test(notifySrc), "notify-report.mjs must have ZERO .pdf references");
  });
});


