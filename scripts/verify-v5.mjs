#!/usr/bin/env node
/**
 * Marsad Intel v5.0.1 — Comprehensive End-to-End Verification Suite (`npm run test:v5`)
 *
 * Covers all 6 mandatory v5.0 / v5.0.1 suites:
 *  1. Live Hard Signals Fetch + Consistent Hormuz AIS vs UKMTO Label Check + Backup Oil Failover
 *  2. Doctrine System Prompt, Anti-Slop Ban List & Compressed Prompt Budget (<= 7,000 target / 8,000 ceiling)
 *  3. Living Dossier Memory Integrity, Selective Retrieval & Anti-Drift Gate
 *  4. High-IQ Failover Ladder (Fail-Fast 429, 115s/90s Timeouts, 5-Model OpenRouter Rotation, Quality Gate Rejection, 0% Guard)
 *  5. Drive Oversight Protocol (redactSecrets Guard & 00_CONTROL_TOWER_INDEX.md Row Formatter)
 *  6. Full Live-Feed End-to-End Dry Run (<= 7,000 live prompt tokens, < 3m, zero prod mutation, zero Telegram sends)
 */

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LATEST_JSON_PATH } from "./schema.mjs";
import {
  fetchHardSignals,
  formatHardSignalsStripAr,
  persistHardSignalsHistory
} from "./lib/hardSignals.mjs";
import {
  BANNED_SLOP_PATTERNS,
  FIVE_DOCTRINE_LENSES,
  GOLD_FEW_SHOT_ANCHORS,
  buildDoctrineSystemPrompt,
  containsBannedSlop,
  estimatePromptTokens
} from "./lib/doctrine.mjs";
import {
  DOSSIERS_DIR,
  DOSSIER_IDS,
  MAX_DOSSIER_WORDS,
  MAX_UPDATE_WORDS,
  MAX_VERIFIED_LOG_ENTRIES,
  applyDossierUpdates,
  computeDossierWordCount,
  countWords,
  loadAllDossiers,
  selectRelevantDossiers
} from "./lib/dossiers.mjs";
import {
  DEFAULT_GEMINI_FALLBACK_MODELS,
  DEFAULT_GROQ_MODEL,
  DEFAULT_OPENROUTER_MODELS,
  MAX_V5_INPUT_TOKENS,
  TARGET_V5_INPUT_TOKENS,
  V5_GEMINI_TIMEOUT_MS,
  V5_OPENROUTER_TIMEOUT_MS,
  buildUnifiedV5Prompt,
  isFailFast429,
  isWeakOrDisallowedModel,
  parseHighIqModelList,
  runUnifiedV5Pipeline,
  validateAnalyticalQuality
} from "./lib/v5Engine.mjs";
import { formatStepSummaryMarkdown, runIngestion } from "./ingest.mjs";
import { generateReports } from "./generate-reports.mjs";
import {
  dispatchReports,
  formatCalibrationFooterLine,
  shouldKillSwitchAbort
} from "./notify-report.mjs";
import {
  appendControlTowerIndex,
  formatControlTowerRow,
  redactSecrets
} from "./sync-drive.mjs";

const passed = [];
const failed = [];

async function runSuite(name, fn) {
  const start = Date.now();
  try {
    await fn();
    const ms = Date.now() - start;
    passed.push({ name, ms });
    console.log(`✅ [PASS] ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - start;
    failed.push({ name, ms, error: err?.message || String(err) });
    console.error(`❌ [FAIL] ${name} (${ms}ms)\n   -> ${err?.stack || err?.message || err}`);
  }
}

// ============================================================================
// SUITE 1: Live Hard Signals Fetch + Consistent Hormuz AIS vs UKMTO Labels
// ============================================================================
let liveHardSignalsSnapshot = null;

await runSuite("1. Live Hard Signals Fetch, Consistent AIS/UKMTO Labels & Backup Oil Failover", async () => {
  const live = await fetchHardSignals({ timeoutMs: 8000 });
  assert.ok(live && typeof live === "object", "fetchHardSignals must return structured object");
  assert.ok(live.health === "ok" || live.health === "partial", `Expected live health ok/partial, got ${live.health}`);
  assert.ok(Number.isFinite(live.oil?.brent) && live.oil.brent > 10, `Expected valid live Brent price, got ${live.oil?.brent}`);
  assert.ok(live.divergence_flags && typeof live.divergence_flags.market_vs_media_note === "string", "divergence_flags must exist");

  const strip = formatHardSignalsStripAr(live, { includeMarket: true });
  assert.ok(strip.includes("برنت"), `Hard signals Arabic strip should include Brent: ${strip}`);
  assert.ok(strip.includes("هرمز"), `Hard signals Arabic strip should include Hormuz: ${strip}`);

  // Deliverable 3 check: consistent AIS % vs UKMTO % (NEVER `3 عبور (20%)`)
  const syntheticStrip = formatHardSignalsStripAr({
    health: "ok",
    oil: { brent: 87.94, change24hPct: 0 },
    hormuz: {
      dailyAisCount: 3,
      dailyAisBaseline: 85,
      dailyAisPctOfPeacetime: null, // force deterministic calculation: round(3/85*100) = 4%
      throughputPct: 20
    },
    insurance: { multiple: 32 }
  });
  assert.ok(syntheticStrip.includes("3 عبور AIS"), `Expected AIS label in strip: ${syntheticStrip}`);
  assert.ok(syntheticStrip.includes("(4%)"), `Expected computed 4% AIS percentage: ${syntheticStrip}`);
  assert.ok(syntheticStrip.includes("UKMTO: 20%"), `Expected separate UKMTO 20% label: ${syntheticStrip}`);
  assert.ok(!/3\s+عبور\s+[^\n]*\(20%\)/.test(syntheticStrip), `Must NEVER mix AIS vessel count with UKMTO 20%: ${syntheticStrip}`);

  liveHardSignalsSnapshot = {
    health: live.health,
    asOf: live.asOf,
    brent: live.oil.brent,
    wti: live.oil.wti,
    oilSource: live.oil.source,
    hormuzStatus: live.hormuz.status,
    hormuzWeeklyTransits: `${live.hormuz.transitsCount}/${live.hormuz.transitsBaseline} (${live.hormuz.throughputPct}%)`,
    hormuzDailyAis: `${live.hormuz.dailyAisCount}/${live.hormuz.dailyAisBaseline} (${live.hormuz.dailyAisPctOfPeacetime ?? Math.round((live.hormuz.dailyAisCount / (live.hormuz.dailyAisBaseline || 85)) * 100)}%)`,
    babElMandebDaily: live.chokepoints?.bab_el_mandeb?.nTotal ?? null,
    suezDaily: live.chokepoints?.suez?.nTotal ?? null,
    insuranceMultiple: live.insurance.multiple,
    crisisPressure: live.hormuz.crisisPressure,
    escalationProbability: live.hormuz.escalationProbability,
    topMarketsCount: live.predictionMarkets.length,
    stripAr: strip
  };

  // Backup oil failover test when straits.live/status lacks oil prices
  const mockFailoverFetch = async (url) => {
    const u = String(url);
    if (u.includes("straits.live/status")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          verdict: { status: "restricted" },
          transits: { count: 140, baseline: 870, throughputPct: 16 },
          insurance: { multiple: 28 },
          asOf: "2026-12-27T12:00:00Z"
        })
      };
    }
    if (u.includes("straits.live/api/v1/chokepoints")) {
      return { ok: true, status: 200, json: async () => ({ chokepoints: [] }) };
    }
    if (u.includes("straits.live/api/v1/markets")) {
      return { ok: true, status: 200, json: async () => ({ markets: [] }) };
    }
    if (u.includes("americasoilwatch.com/api/v1/brent")) {
      return { ok: true, status: 200, json: async () => ({ priceUsd: 93.45, changePct: 4.8 }) };
    }
    if (u.includes("americasoilwatch.com/api/v1/wti")) {
      return { ok: true, status: 200, json: async () => ({ priceUsd: 84.1, changePct: 4.1 }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const backupRes = await fetchHardSignals({ fetchImpl: mockFailoverFetch });
  assert.equal(backupRes.oil.brent, 93.45);
  assert.equal(backupRes.oil.source, "americasoilwatch.com");
  assert.equal(backupRes.divergence_flags.hormuz_severe_restriction, true);

  // Total outage graceful degradation
  const outageRes = await fetchHardSignals({
    fetchImpl: async () => {
      throw new Error("Simulated outage");
    }
  });
  assert.equal(outageRes.health, "degraded");
  assert.equal(formatHardSignalsStripAr(outageRes), "");

  // Dry-run persistence guard
  const tmpHist = mkdtempSync(join(tmpdir(), "marsad-hs-"));
  try {
    assert.equal(persistHardSignalsHistory(live, { archiveDir: tmpHist, dryRun: true }).persisted, false);
    assert.equal(persistHardSignalsHistory(live, { archiveDir: tmpHist, dryRun: false }).persisted, true);
  } finally {
    rmSync(tmpHist, { recursive: true, force: true });
  }
});

// ============================================================================
// SUITE 2: Strategic Realism Doctrine, Anti-Slop & Compressed <=7,000 Token Budget
// ============================================================================
await runSuite("2. Doctrine System Prompt, Anti-Slop Ban List & Compressed <=7,000 Token Budget", async () => {
  assert.equal(FIVE_DOCTRINE_LENSES.length, 5);
  assert.ok(GOLD_FEW_SHOT_ANCHORS.length >= 2);
  assert.ok(BANNED_SLOP_PATTERNS.length >= 6);

  const sysPrompt = buildDoctrineSystemPrompt();
  assert.ok(sysPrompt.includes("عقيدة مرصد للواقعية الاستراتيجية"));
  assert.ok(!/هشام الغنام|Hesham Alghannam/i.test(sysPrompt), "Doctrine must remain strictly institutional");

  const slopSamples = [
    "دوافع الأطراف تتقاطع عند أمن الطاقة والملاحة الإقليمية.",
    "يبقى الوضع مرشحاً للتصعيد خلال المرحلة المقبلة.",
    "في ظل التوترات المتصاعدة تشهد المنطقة ترقباً.",
    "قد تشهد الأسواق تقلبات محتملة في الفترة القادمة."
  ];
  for (const sample of slopSamples) {
    assert.equal(containsBannedSlop(sample).hasSlop, true, `Banned slop must be caught: ${sample}`);
  }

  // Worst-case 35-event input must compress cleanly to <= 7,000 target tokens (top 22 ranked events + top 2 dossiers + compact GCC)
  const fakeEvents = Array.from({ length: 35 }, (_, i) => ({
    id: `evt-${i + 1}`,
    severity: i < 5 ? 5 : 3,
    region: i % 2 === 0 ? "mena" : "global",
    is_gulf_impact: i < 4,
    is_kinetic: i < 2,
    location_ar: i % 2 === 0 ? "مضيق هرمز" : "واشنطن",
    location_id: i % 2 === 0 ? "hormuz" : "washington",
    sourceTier: i % 3 === 0 ? "T1" : "T2",
    corroborationCount: i % 2 === 0 ? 3 : 1,
    sourceName: "Reuters",
    sourceUrl: `https://example.com/very/long/url/path/article-${i + 1}?utm_source=rss&tracking=123456`,
    title_en: `<b>Strategic maritime energy development ${i + 1}</b> affecting Gulf security and tanker insurance`,
    snippet: `<p>Verified multi-source field report detailing naval posture, port operations, and oil export resilience across the Gulf theater (${i + 1}).</p>`
  }));
  const fakeTT = Array.from({ length: 12 }, (_, i) => ({
    id: `tt-${i + 1}`,
    center_en: "CSIS",
    title_en: `Strategic assessment ${i + 1} on Red Sea deterrence and energy corridors`
  }));
  const allDossiers = loadAllDossiers();
  const { systemInstruction, userPrompt, estimatedTokens, selectedEventCount } = buildUnifiedV5Prompt({
    events: fakeEvents,
    thinkTankInsights: fakeTT,
    canonicalMetrics: {
      verified_count: 35,
      critical_count: 5,
      high_count: 10,
      gulf_score: 79,
      global_score: 72,
      gulf_7d_avg: 76,
      global_7d_avg: 71,
      gulf_delta_7d: 3,
      global_delta_7d: 1,
      alert_level: "elevated"
    },
    hardSignals: {
      health: "ok",
      asOf: "2026-12-27T12:00:00Z",
      oil: { brent: 90.52, wti: 80.63, change24hPct: 0.2, source: "straits.live" },
      hormuz: { status: "restricted", transitsCount: 174, transitsBaseline: 870, throughputPct: 20, dailyAisCount: 3, dailyAisBaseline: 85, crisisPressure: 88, escalationProbability: 73 },
      insurance: { multiple: 32 },
      chokepoints: {},
      predictionMarkets: [],
      divergence_flags: { hormuz_severe_restriction: true, insurance_extreme_flag: true }
    },
    selectedDossiers: allDossiers
  });

  const totalTokens = estimatePromptTokens(`${systemInstruction}\n${userPrompt}`);
  assert.equal(selectedEventCount, 22, "Compressed prompt must select strictly top 22 ranked events");
  assert.ok(
    totalTokens <= TARGET_V5_INPUT_TOKENS && estimatedTokens <= TARGET_V5_INPUT_TOKENS,
    `Compressed prompt tokens (${totalTokens}/${estimatedTokens}) must be <= ${TARGET_V5_INPUT_TOKENS}`
  );
  assert.ok(!userPrompt.includes("<b>") && !userPrompt.includes("utm_source"), "HTML remnants and redundant URLs must be stripped");
  assert.ok(userPrompt.includes("HARD SIGNALS"), "Prompt must include Hard Signals");
  assert.ok(userPrompt.includes("gcc-power-balance"), "Prompt must include compact GCC anchor");
});

// ============================================================================
// SUITE 3: Living Dossier Memory Integrity, Selective Retrieval & Anti-Drift
// ============================================================================
await runSuite("3. Living Dossier Memory Integrity (<=500w, Selective Retrieval, Anti-Rumor Gate)", async () => {
  const dossiers = loadAllDossiers(DOSSIERS_DIR);
  assert.equal(dossiers.length, 4);

  for (const id of DOSSIER_IDS) {
    const d = dossiers.find((x) => x.id === id);
    assert.ok(d && d.title_ar && d.structural_baseline);
    assert.ok(Array.isArray(d.verified_log) && d.verified_log.length <= MAX_VERIFIED_LOG_ENTRIES);
    const words = computeDossierWordCount(d);
    assert.ok(words <= MAX_DOSSIER_WORDS, `Dossier ${id} word count (${words}) must be <= ${MAX_DOSSIER_WORDS}`);
  }

  const levantEvents = [
    {
      id: "evt-lev",
      title_en: "Israeli strikes target Hezbollah logistics in southern Lebanon and Beirut",
      summary_en: "Litani border clashes escalate near Damascus corridor.",
      location_id: "beirut"
    }
  ];
  const selected = selectRelevantDossiers(levantEvents, dossiers);
  assert.ok(selected.some((d) => d.id === "levant-axis"));
  assert.ok(selected.length <= 2);

  const tmpDossiers = mkdtempSync(join(tmpdir(), "marsad-dossiers-"));
  try {
    cpSync(DOSSIERS_DIR, tmpDossiers, { recursive: true });
    const sampleEvents = [
      { id: "evt-rumor", corroborationCount: 1, sourceTier: "T2", sourceUrl: "https://example.com/single-source-rumor" },
      { id: "evt-verified", corroborationCount: 3, sourceTier: "T1", sourceUrl: "https://reuters.com/verified-hormuz-shift" }
    ];
    const updates = [
      { dossier_id: "iran-hormuz", shift_ar: "شائعة غير مؤكدة من مصدر واحد حول إغلاق فوري لمضيق هرمز بالكامل.", event_id: "evt-rumor" },
      { dossier_id: "iran-hormuz", shift_ar: "ارتفاع أقساط التأمين الحربي للناقلات شمال شرق الجبيل مع استمرار تقييد العبور عبر مضيق هرمز دون ربع المتوسط الطبيعي.", event_id: "evt-verified" },
      { dossier_id: "iran-hormuz", shift_ar: "تحديث ثانٍ مكرر لنفس الملف في الجلسة نفسها.", event_id: "evt-verified" }
    ];
    const res = applyDossierUpdates(updates, {
      dossiersDir: tmpDossiers,
      events: sampleEvents,
      hardSignals: null,
      dryRun: false,
      nowIso: "2026-12-27T18:00:00Z"
    });
    assert.equal(res.accepted.length, 1);
    assert.equal(res.rejected.length, 2);
    assert.ok(countWords(res.accepted[0].shift_ar) <= MAX_UPDATE_WORDS);
    const reloaded = loadAllDossiers(tmpDossiers).find((d) => d.id === "iran-hormuz");
    const lastEntry = reloaded.verified_log[reloaded.verified_log.length - 1];
    assert.ok(String(lastEntry.shift_ar || lastEntry.shift || "").includes("الجبيل"));
  } finally {
    rmSync(tmpDossiers, { recursive: true, force: true });
  }
});

// ============================================================================
// SUITE 4: High-IQ Failover Ladder, Fail-Fast 429, 115s Timeout, Quality Gate & 0% Guard
// ============================================================================
await runSuite("4. High-IQ Failover Ladder (Fail-Fast 429, 115s Timeout, 5-Model OpenRouter, Quality Gate, 0% Guard)", async () => {
  // Check strict v5.0.1 timeout and weak-model guard configs
  assert.equal(V5_GEMINI_TIMEOUT_MS, 115000, "Gemini timeout must be 115,000ms");
  assert.equal(V5_OPENROUTER_TIMEOUT_MS, 90000, "OpenRouter timeout must be 90,000ms");
  assert.equal(DEFAULT_OPENROUTER_MODELS.length, 5, "OpenRouter ladder must contain 5 frontier free models");
  assert.deepEqual([...DEFAULT_GEMINI_FALLBACK_MODELS], ["gemini-3.8-flash", "gemini-3.6-flash"]);
  assert.equal(isWeakOrDisallowedModel("gemini-3.5-flash-lite"), true, "Must reject flash-lite");
  assert.equal(isWeakOrDisallowedModel("qwen/qwen3-1.7b:free"), true, "Must reject 1.7B toy model");
  assert.equal(isWeakOrDisallowedModel("openrouter/free"), true, "Must reject openrouter/free auto-router");
  assert.equal(isWeakOrDisallowedModel("nvidia/nemotron-3-ultra-550b-a55b:free"), false, "Must allow 550B frontier model");
  assert.equal(isFailFast429(429, "You exceeded your current quota, please check your plan"), true);
  assert.equal(isFailFast429(429, "google/gemma-4-31b-it:free is temporarily rate-limited upstream"), true);

  const sanitizedList = parseHighIqModelList("openrouter/free,gemini-3.5-flash-lite,z-ai/glm-5.3:free", "", DEFAULT_OPENROUTER_MODELS);
  assert.ok(!sanitizedList.includes("openrouter/free") && !sanitizedList.includes("gemini-3.5-flash-lite"));
  assert.equal(sanitizedList.length, 5);

  const validPayloadJson = JSON.stringify({
    event_translations: [{ id: "evt-1", drop: false, title_ar: "ضربة بحرية شمال شرق الجبيل", summary_ar: "رصد موثق لحادث بحري قرب الجبيل." }],
    bluf: { ar: "تؤكد بيانات UKMTO تقييد عبور هرمز عند 20% مع استقرار برنت قرب 90.5 دولاراً. الاستهداف قرب الجبيل يرفع حساسية أمن الطاقة الخليجي.", en: "UKMTO confirms Hormuz restriction." },
    overall_synthesis: { ar: "تصاعد الاحتكاك البحري داخل الخليج يترافق مع تحوط خليجي مزدوج المسار.", en: "Maritime friction inside the Gulf." },
    structural_caveat_ar: "حدّ التقييم: تبطل هذه القراءة إذا تراجعت أقساط التأمين الحربي دون 10 أضعاف خلال أسبوع.",
    core_dossiers: [{ title_ar: "أمن الملاحة قرب الجبيل وهرمز", reality_vs_noise_short: "عبور هرمز عند 20% والتأمين 32x يثبتان اختناقاً حقيقياً.", gulf_impact_level: "high", gulf_impact_short: "يرفع كلفة تصدير الخام الخليجي ومخاطر الموانئ الشرقية.", event_id: "evt-1" }],
    signposts_72h: [{ ar: "مراقبة بيانات العبور اليومي عبر هرمز وارتفاع أقساط التأمين الحربي." }],
    four_lenses: {
      economic: { risk_level: "high", headline_ar: "علاوة مخاطر مرتفعة", analysis_ar: "برنت فوق 90 دولاراً مع تضاعف التأمين الحربي." },
      military_strategic: { risk_level: "critical", headline_ar: "توسع نطاق الاشتباك البحري", analysis_ar: "وصول الاستهداف البحري إلى شمال شرق الجبيل." },
      social: { risk_level: "moderate", headline_ar: "استقرار محلي", analysis_ar: "استقرار إمدادات الداخل الخليجي رغم ضغط الشحن." },
      diplomatic_political: { risk_level: "high", headline_ar: "تحوط دبلوماسي مزدوج", analysis_ar: "مساعٍ خليجية لضبط الاشتباك دون انزلاق لحرب شاملة." }
    },
    macro_matrix: [
      { sector_id: "oil_energy", direction: "up", rationale_ar: "تضييق هرمز يبقي علاوة المخاطر.", rationale_en: "Hormuz squeeze sustains premium." }
    ],
    open_forecasts: [
      { actor: "سوق التأمين البحري", claim: "بقاء علاوة التأمين الحربي في هرمز فوق 20 ضعفاً خلال 48 ساعة", region: "mena", horizonHours: 48, confidence: 85, falsificationCondition: "هبوط علاوة التأمين دون 15 ضعفاً" }
    ],
    dossier_updates: [],
    connections: []
  });

  // Quality Gate unit checks
  assert.equal(validateAnalyticalQuality(JSON.parse(validPayloadJson)).ok, true);
  const sloppyJson = JSON.stringify({
    bluf: { ar: "في ظل التوترات المتصاعدة يبقى الوضع مرشحاً للتصعيد في المنطقة." },
    core_dossiers: [{ title_ar: "Breaking News Update Worldwide Today", reality_vs_noise_short: "الأوضاع متقلبة وتفرض متابعة دقيقة." }]
  });
  const qCheck = validateAnalyticalQuality(JSON.parse(sloppyJson));
  assert.equal(qCheck.ok, false, "Quality Gate must reject banned slop + Latin title + missing hard signal anchor");
  assert.ok(qCheck.reasons.some((r) => r.startsWith("banned_slop:")));
  assert.ok(qCheck.reasons.some((r) => r.startsWith("latin_dominant_title:")));

  const baseInput = {
    events: [{ id: "evt-1", severity: 5, region: "mena", location_ar: "الجبيل", location_id: "jubail", sourceTier: "T1", corroborationCount: 2, sourceName: "Reuters", sourceUrl: "https://reuters.com/jubail-1", title_en: "Tanker struck NE of Jubail", summary_en: "UKMTO report." }],
    thinkTankInsights: [],
    canonicalMetrics: { verified_count: 1, critical_count: 1, high_count: 0, gulf_score: 82, global_score: 74, gulf_7d_avg: 78, global_7d_avg: 72, gulf_delta_7d: 4, global_delta_7d: 2, alert_level: "emergency", alert_header_ar: "🚨 تنبيه طارئ" },
    hardSignals: { health: "ok", oil: { brent: 90.52, wti: 80.63, change24hPct: 0.2 }, hormuz: { throughputPct: 20, dailyAisCount: 3, dailyAisBaseline: 85, status: "restricted" }, insurance: { multiple: 32 }, divergence_flags: { hormuz_severe_restriction: true } },
    cumulativeMemory: { runs: [], openForecasts: [] },
    backoffMs: [1],
    dryRun: true
  };

  // Case A: Fail-Fast 429 on Gemini Primary (0 wasted retries!) -> Quality Gate rejects Gemini Backup 1 -> Backup 2 succeeds
  const hitCounts = new Map();
  const resA = await runUnifiedV5Pipeline({
    ...baseInput,
    apiKey: "test-gemini-key",
    primaryModel: "gemini-4-hydrogen",
    fallbackModels: "gemini-3.8-flash,gemini-3.6-flash",
    fetchImpl: async (url) => {
      const u = String(url);
      const modelKey = u.match(/models\/([^:]+):/)?.[1] || "unknown";
      hitCounts.set(modelKey, (hitCounts.get(modelKey) || 0) + 1);
      if (modelKey === "gemini-4-hydrogen") {
        return { ok: false, status: 429, text: async () => "You exceeded your current quota" };
      }
      if (modelKey === "gemini-3.8-flash") {
        // Returns sloppy response -> MUST be rejected by Quality Gate and advance to gemini-3.6-flash!
        return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: sloppyJson }] } }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: validPayloadJson }] } }] }) };
    }
  });
  assert.equal(hitCounts.get("gemini-4-hydrogen"), 1, "Fail-fast 429 MUST execute 1 attempt only (0 wasted retries!)");
  assert.equal(resA.aiFailed, false);
  assert.equal(resA.modelUsed, "gemini-3.6-flash", "Quality Gate rejection on 3.8-flash must advance to 3.6-flash");
  assert.ok(resA.modelErrors.some((e) => e.reason.startsWith("quality_rejected:")), "Quality rejection must be logged in modelErrors");
  assert.ok(resA.open_forecasts[0].confidence <= 70);

  // Case B: All 3 Gemini models fail-fast 429 -> OpenRouter rotates through all 5 frontier free models until #5 succeeds!
  const orModelsTried = [];
  const resB = await runUnifiedV5Pipeline({
    ...baseInput,
    apiKey: "test-gemini-key",
    fallbackModels: "gemini-3.8-flash,gemini-3.6-flash",
    openRouterApiKey: "test-or-key",
    openRouterModels: "",
    openRouterModel: "",
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.includes("generativelanguage.googleapis.com")) {
        return { ok: false, status: 429, text: async () => "RESOURCE_EXHAUSTED daily limit" };
      }
      if (u.includes("openrouter.ai")) {
        const body = JSON.parse(String(init?.body || "{}"));
        orModelsTried.push(body.model);
        if (body.model !== DEFAULT_OPENROUTER_MODELS[4]) {
          return { ok: false, status: 429, text: async () => `${body.model} is temporarily rate-limited upstream` };
        }
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: validPayloadJson } }] }) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    }
  });
  assert.deepEqual(orModelsTried, [...DEFAULT_OPENROUTER_MODELS], "OpenRouter must fail-fast and rotate through all 5 high-IQ models in exact order");
  assert.equal(resB.aiFailed, false);
  assert.equal(resB.provider, "openrouter");
  assert.equal(resB.modelUsed, DEFAULT_OPENROUTER_MODELS[4]);

  // Case C: Optional Groq backup succeeds when Gemini + OpenRouter fail
  const resC = await runUnifiedV5Pipeline({
    ...baseInput,
    apiKey: "test-gemini-key",
    openRouterApiKey: "",
    groqApiKey: "test-groq-key",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("generativelanguage.googleapis.com")) {
        return { ok: false, status: 429, text: async () => "You exceeded your current quota" };
      }
      if (u.includes("api.groq.com")) {
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: validPayloadJson } }] }) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    }
  });
  assert.equal(resC.aiFailed, false);
  assert.equal(resC.provider, "groq");
  assert.equal(resC.modelUsed, DEFAULT_GROQ_MODEL);

  // Case D: Total failure -> Kill-Switch
  const resD = await runUnifiedV5Pipeline({
    ...baseInput,
    apiKey: "test-gemini-key",
    openRouterApiKey: "",
    groqApiKey: "",
    fetchImpl: async () => ({ ok: false, status: 429, text: async () => "You exceeded your current quota" })
  });
  assert.equal(resD.aiFailed, true);
  assert.equal(shouldKillSwitchAbort({ ai_failed: true, telemetry: { aiFailed: true, aiMode: "ai_failed" } }).abort, true);

  // Case E: Calibration 0% Guard + Step Summary Formatter
  const footerUnder5 = formatCalibrationFooterLine({
    cumulative_summary: { forecastStats: { v4Graded: 2, v4AccuracyPct: 0, brierScore: null } }
  });
  assert.ok(!footerUnder5.includes("0%") && footerUnder5.includes("بناء سجل v5"));
  const footerOver5 = formatCalibrationFooterLine({
    cumulative_summary: { forecastStats: { v4Graded: 7, v4AccuracyPct: 71.4, brierScore: 0.19 } }
  });
  assert.ok(footerOver5.includes("71%") && footerOver5.includes("Brier: 0.19"));

  const md = formatStepSummaryMarkdown({
    status: "success",
    runMode: "SCHEDULED_BRIEF",
    dryRun: true,
    modelUsed: "gemini-3.6-flash",
    provider: "gemini",
    elapsedSec: 42.5,
    estimatedInputTokens: 5800,
    canonicalMetrics: baseInput.canonicalMetrics,
    hardSignals: baseInput.hardSignals,
    dossiersUpdated: ["iran-hormuz"],
    telegramSent: "dry_run"
  });
  assert.ok(md.includes("Marsad Intel v5.0.1") && md.includes("5800 tokens") && md.includes("3/day AIS (4%) • UKMTO: 20%"));
});

// ============================================================================
// SUITE 5: Drive Oversight Protocol — Secret Redaction Guard & Control Tower Index
// ============================================================================
await runSuite("5. Drive Oversight Protocol (redactSecrets Guard & 00_CONTROL_TOWER_INDEX Row)", async () => {
  const dirtyText = [
    "Google: AIzaSyDummyFakeKey1234567890abcdef",
    "OpenRouter: sk-or-v1-0123456789abcdef0123456789abcdef",
    "GitHub: ghp_FakeGitHubToken1234567890abcdef",
    "Auth: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.fake.sig",
    "TG: https://api.telegram.org/bot123456789:AAFakeTelegramTokenXYZ1234567890/sendMessage",
    "Key: -----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg==\n-----END PRIVATE KEY-----"
  ].join("\n");

  const cleaned = redactSecrets(dirtyText);
  assert.ok(!cleaned.includes("AIzaSyDummyFakeKey"), "Must redact AIza Google API keys");
  assert.ok(!cleaned.includes("sk-or-v1-0123456789"), "Must redact OpenRouter sk-or-v1 keys");
  assert.ok(!cleaned.includes("ghp_FakeGitHubToken"), "Must redact GitHub tokens");
  assert.ok(!cleaned.includes("eyJhbGciOiJIUzI1Ni"), "Must redact Bearer tokens");
  assert.ok(!cleaned.includes("AAFakeTelegramToken"), "Must redact Telegram bot tokens");
  assert.ok(!cleaned.includes("MIIEvQIBADANBg"), "Must redact PEM private keys");
  assert.ok(cleaned.includes("[REDACTED_GOOGLE_KEY]") && cleaned.includes("[REDACTED_OPENROUTER_KEY]") && cleaned.includes("[REDACTED_TOKEN]"));

  const row = formatControlTowerRow({
    timestampKsa: "2026-12-27 23:10 KSA",
    phaseOrRun: "v5.0.1 Session",
    status: "OK",
    modelAndTokens: "gemini-3.6-flash (5820 tok)",
    keyChanges: "Compressed prompt | added 5-model ladder | leaked key AIzaSyDummyFakeKey1234567890abcdef",
    runtime: "16s",
    commitRef: "abc1234"
  });
  assert.ok(row.startsWith("| 2026-12-27 23:10 KSA |") && row.endsWith("| abc1234 |"));
  assert.ok(!row.includes("AIzaSyDummyFakeKey"), "Control Tower row must auto-redact secrets");
  assert.equal(row.split("|").length, 9, "7-column Markdown table row must escape internal pipes cleanly");

  const tmpOversight = mkdtempSync(join(tmpdir(), "marsad-oversight-"));
  try {
    const res = appendControlTowerIndex(
      { phaseOrRun: "Unit Test", status: "PASS", modelAndTokens: "mock (5000 tok)", keyChanges: "Verified", runtime: "1s", commitRef: "test" },
      { oversightDir: tmpOversight, dryRun: false }
    );
    assert.equal(res.written, true);
    const body = readFileSync(res.path, "utf8");
    assert.ok(body.includes("# Marsad Intel (مرصد) — Control Tower Oversight Index") && body.includes("| Unit Test | PASS |"));
  } finally {
    rmSync(tmpOversight, { recursive: true, force: true });
  }
});

// ============================================================================
// SUITE 6: Full Live-Feed End-to-End Dry Run (<=7,000 Live Tokens, <3m, Zero Prod Mutation)
// ============================================================================
let e2eSummary = null;

await runSuite("6. Full Live End-to-End Dry Run (<=7,000 Live Tokens, <3m, Zero Prod Mutation)", async () => {
  const startMs = Date.now();
  const beforeLatestRaw = existsSync(LATEST_JSON_PATH) ? readFileSync(LATEST_JSON_PATH, "utf8") : null;
  const beforeDossiers = loadAllDossiers(DOSSIERS_DIR).map((d) => JSON.stringify(d));
  const tmpDry = mkdtempSync(join(tmpdir(), "marsad-v5-e2e-"));

  try {
    const dryJsonPath = join(tmpDry, "latest.json");
    const dryReportsDir = join(tmpDry, "reports");
    const hasLiveGeminiKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 10);

    const hybridFetch = hasLiveGeminiKey
      ? fetch
      : async (url, init) => {
          const u = String(url);
          if (!u.includes("generativelanguage.googleapis.com")) {
            return fetch(url, init);
          }
          const bodyStr = String(init?.body || "");
          const eventIds = [...new Set([...bodyStr.matchAll(/\b(evt-\d+)\b/g)].map((m) => m[1]))];

          return {
            ok: true,
            status: 200,
            json: async () => ({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      event_translations: eventIds.map((id) => ({
                        id,
                        drop: false,
                        title_ar: `رصد ميداني موثق (${id}) في مسارح الشرق الأوسط والطاقة`,
                        summary_ar: "متابعة ميدانية مقاطعة مع مؤشرات السوق والملاحة الصلبة لتوازنات الخليج وأمن الطاقة."
                      })),
                      bluf: {
                        ar: "بيانات AIS تسجل 3 عبور يومياً في مضيق هرمز (4% من خط الأساس) وUKMTO عند 20% مع تأمين حربي 32x، ما يثبت اختناقاً هيكلياً. الأولوية للرياض حماية موانئ التصدير الشرقية ضمن تحوط مزدوج المسار.",
                        en: "AIS/UKMTO telemetry confirms severe structural restriction in Hormuz alongside 32x war-risk insurance."
                      },
                      overall_synthesis: {
                        ar: "مقاطعة الرصد الحي مع الإشارات الصلبة للنفط والملاحة تؤكد استمرار التضييق الهيكلي في هرمز بالتوازي مع تحوط خليجي مزدوج المسار.",
                        en: "Live feeds cross-checked with maritime hard signals confirm sustained Hormuz restriction."
                      },
                      structural_caveat_ar: "حدّ التقييم: أي ضربة مباشرة لمحطة تصدير خليجية رئيسية ستدفع برنت فوق 95 دولاراً فوراً.",
                      core_dossiers: [
                        {
                          title_ar: "اختناق مضيق هرمز وتصاعد علاوة التأمين الحربي",
                          reality_vs_noise_short: "عبور AIS عند 4% وUKMTO عند 20% والتأمين 32x تثبت أزمة ملاحة فعلية تتجاوز الخطاب.",
                          gulf_impact_level: "high",
                          gulf_impact_short: "يرفع كلفة تصدير النفط الخليجي ويزيد حساسية أمن الساحل الشرقي والجبيل.",
                          event_id: eventIds[0] || "evt-1"
                        },
                        {
                          title_ar: "توازن الردع في البحر الأحمر وباب المندب",
                          reality_vs_noise_short: "مرونة سلاسل الإمداد الحوثية تبقي تهديد الملاحة قائماً رغم الضربات الجوية.",
                          gulf_impact_level: "high",
                          gulf_impact_short: "يؤثر مباشرة على مسار الصادرات عبر البحر الأحمر وكلفة الواردات للخليج.",
                          event_id: eventIds[1] || "evt-2"
                        },
                        {
                          title_ar: "حسابات القوى الكبرى والتحوط الخليجي المزدوج",
                          reality_vs_noise_short: "تجمع العواصم الخليجية بين ردع دفاعي غربي وشراكات اقتصادية آسيوية متوازنة.",
                          gulf_impact_level: "medium",
                          gulf_impact_short: "يخفض احتمالات الانجرار المباشر لحرب استنزاف مع الحفاظ على مرونة السوق.",
                          event_id: eventIds[2] || "evt-3"
                        }
                      ],
                      signposts_72h: [
                        { ar: "رصد عبور الناقلات اليومي في هرمز (AIS) فوق أو دون عتبة 10 سفن يومياً." },
                        { ar: "متابعة أقساط التأمين الحربي في لويدز ومستوى خام برنت حول 90 دولاراً." },
                        { ar: "مراقبة أي إشارات تصعيد بحري جديد شمال شرق الجبيل أو قبالة رأس تنورة." }
                      ],
                      four_lenses: {
                        economic: { risk_level: "high", headline_ar: "علاوة مخاطر ملاحية مرتفعة", analysis_ar: "برنت قرب 90 دولاراً مع تضاعف التأمين الحربي 32x يرفع كلفة الشحن الخليجي." },
                        military_strategic: { risk_level: "critical", headline_ar: "استنزاف بحري مضبوط", analysis_ar: "تقييد فعلي للملاحة في هرمز واختبار لقواعد الاشتباك في الخليج والبحر الأحمر." },
                        social: { risk_level: "moderate", headline_ar: "ضغوط تضخمية محتملة", analysis_ar: "كلفة الشحن والتأمين تنعكس تدريجياً على سلاسل الإمداد دون اضطراب داخلي." },
                        diplomatic_political: { risk_level: "high", headline_ar: "تحوط دبلوماسي مزدوج المسار", analysis_ar: "قنوات إقليمية ودولية لمنع تحول التضييق البحري إلى إغلاق كامل." }
                      },
                      macro_matrix: [
                        { sector_id: "oil_energy", direction: "volatile", rationale_ar: "برنت مدعوم بعلاوة مخاطر هرمز.", rationale_en: "Brent supported by Hormuz premium." },
                        { sector_id: "shipping", direction: "up", rationale_ar: "قفزة التأمين الحربي إلى 32 ضعفاً.", rationale_en: "War-risk premiums at 32x." },
                        { sector_id: "gold", direction: "up", rationale_ar: "تحوط مؤسسي ضد مخاطر الملاحة.", rationale_en: "Institutional hedging." },
                        { sector_id: "markets", direction: "neutral", rationale_ar: "ترقب مسار التضخم وأسعار الطاقة.", rationale_en: "Monitoring energy inflation." },
                        { sector_id: "gulf", direction: "volatile", rationale_ar: "أولوية قصوى لحماية التصدير البحري والردع المزدوج.", rationale_en: "Top priority on export lane security." }
                      ],
                      open_forecasts: [
                        {
                          actor: "سوق الشحن في مضيق هرمز",
                          claim: "بقاء عبور الناقلات عبر مضيق هرمز دون 25% من المتوسط الطبيعي خلال 48 ساعة",
                          claim_en: "Hormuz tanker throughput stays below 25% of pre-war baseline for 48h",
                          region: "mena",
                          horizonHours: 48,
                          confidence: 66,
                          falsificationCondition: "صعود العبور الموثق عبر UKMTO/AIS فوق 35% من المتوسط"
                        }
                      ],
                      dossier_updates: [
                        {
                          dossier_id: "iran-hormuz",
                          shift_ar: "استمرار تقييد العبور عبر مضيق هرمز (AIS 4% وUKMTO 20%) مع تضاعف التأمين الحربي إلى 32 ضعفاً.",
                          event_id: eventIds[0] || "evt-1",
                          evidence_type: "corroborated_media"
                        }
                      ],
                      connections: []
                    })
                  }]
                }
              }]
            })
          };
        };

    const payload = await runIngestion({
      cliMode: "scheduled",
      dryRun: true,
      dryRunOutputPath: dryJsonPath,
      apiKey: hasLiveGeminiKey ? process.env.GEMINI_API_KEY : "dry-run-v5-mock-key",
      fetchImpl: hybridFetch
    });

    const elapsedSec = Number(((Date.now() - startMs) / 1000).toFixed(2));
    assert.ok(elapsedSec < 180, `E2E dry run must finish in < 180s, took ${elapsedSec}s`);
    assert.ok(
      payload.telemetry.estimatedInputTokens <= TARGET_V5_INPUT_TOKENS,
      `Live E2E prompt tokens (${payload.telemetry.estimatedInputTokens}) must be <= ${TARGET_V5_INPUT_TOKENS}`
    );
    assert.ok(payload.hard_signals && payload.hard_signals.health !== "degraded");

    const rep = await generateReports({
      latestJsonPath: dryJsonPath,
      reportsDir: dryReportsDir,
      dryRun: true,
      skipPdf: true
    });
    assert.ok(existsSync(rep.mapPngPath));
    assert.ok(existsSync(rep.cumulativeExcelPath));

    const tgPreview = await dispatchReports({
      latestJsonPath: dryJsonPath,
      reportsDir: dryReportsDir,
      dryRun: true
    });
    assert.equal(tgPreview.dryRun, true);
    assert.equal(tgPreview.killed, false);
    assert.ok(tgPreview.caption.length <= 450, `Caption len ${tgPreview.caption.length} must be <= 450`);
    assert.ok(tgPreview.caption.includes("AIS") && tgPreview.caption.includes("UKMTO"), `Caption must separate AIS & UKMTO: ${tgPreview.caption}`);
    assert.ok(!/3\s+عبور\s+[^\n]*\(20%\)/.test(tgPreview.caption), "Caption must never mix AIS count with UKMTO %");
    assert.ok(tgPreview.messages[0].length <= 2200);
    assert.ok(!tgPreview.messages[0].includes("دقة التوقعات <b>0%</b>"));

    const afterLatestRaw = existsSync(LATEST_JSON_PATH) ? readFileSync(LATEST_JSON_PATH, "utf8") : null;
    assert.equal(afterLatestRaw, beforeLatestRaw, "Dry-run MUST NOT mutate prod latest.json");
    const afterDossiers = loadAllDossiers(DOSSIERS_DIR).map((d) => JSON.stringify(d));
    assert.deepEqual(afterDossiers, beforeDossiers, "Dry-run MUST NOT mutate prod dossiers");

    e2eSummary = {
      elapsedSec,
      liveAiKeyUsed: hasLiveGeminiKey,
      modelUsed: payload.telemetry.activeDeepModel || payload.telemetry.activeFastModel,
      provider: payload.telemetry.provider,
      promptTokens: payload.telemetry.estimatedInputTokens,
      rawItemsFetched: payload.meta.raw_items_count,
      feedsHealthy: `${payload.meta.sources_healthy}/${payload.meta.sources_total}`,
      metrics: payload.metrics,
      proposedDossierUpdates: payload.dossier_updates || [],
      telegramCaption: tgPreview.caption,
      telegramBrief: tgPreview.messages[0]
    };
  } finally {
    rmSync(tmpDry, { recursive: true, force: true });
  }
});

console.log("\n======================================================================");
console.log(`MARSAD INTEL v5.0.1 VERIFICATION SUMMARY: ${passed.length} passed, ${failed.length} failed`);
if (liveHardSignalsSnapshot) {
  console.log("\n[1. Live Hard Signals Snapshot]:");
  console.log(JSON.stringify(liveHardSignalsSnapshot, null, 2));
}
if (e2eSummary) {
  console.log(`\n[2. E2E Dry-Run Telemetry]: runtime=${e2eSummary.elapsedSec}s | promptTokens=${e2eSummary.promptTokens} (<=7,000 target) | model=${e2eSummary.modelUsed} (${e2eSummary.provider}) | feeds=${e2eSummary.feedsHealthy}`);
  console.log("[3. Proposed Dossier Updates]:", JSON.stringify(e2eSummary.proposedDossierUpdates, null, 2));
  console.log(`\n[4. Rendered Telegram Photo Caption (${e2eSummary.telegramCaption.length} chars)]:\n${e2eSummary.telegramCaption}`);
  console.log(`\n[5. Rendered Telegram HTML Brief (${e2eSummary.telegramBrief.length} chars)]:\n${e2eSummary.telegramBrief}`);
}
console.log("======================================================================");

if (failed.length > 0) {
  process.exitCode = 1;
}
