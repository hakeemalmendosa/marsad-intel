#!/usr/bin/env node
/**
 * Marsad Intel v5.0 — Comprehensive End-to-End Verification Suite (`npm run test:v5`)
 *
 * Covers all 5 mandatory v5.0 suites:
 *  1. Live Hard Signals Fetch + Backup Oil Failover + Graceful Degradation
 *  2. Strategic Realism Doctrine, Anti-Slop Ban List & Prompt Token Budget (< 12,000)
 *  3. Living Dossier Memory Integrity, Selective Retrieval & Anti-Drift Gate
 *  4. 3-Tier Free Failover Chain (Gemini -> OpenRouter/Groq -> Kill-Switch), 0% Calibration Guard & Step Summary
 *  5. Full Live-Feed End-to-End Dry Run (< 3 min, zero prod mutation, zero Telegram sends)
 */

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LATEST_JSON_PATH } from "./schema.mjs";
import {
  fetchHardSignals,
  formatHardSignalsForPrompt,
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
  DEFAULT_GROQ_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  MAX_V5_INPUT_TOKENS,
  buildUnifiedV5Prompt,
  runUnifiedV5Pipeline
} from "./lib/v5Engine.mjs";
import { formatStepSummaryMarkdown, runIngestion } from "./ingest.mjs";
import { generateReports } from "./generate-reports.mjs";
import {
  buildTelegramBriefMessages,
  buildTelegramPhotoCaption,
  dispatchReports,
  formatCalibrationFooterLine,
  shouldKillSwitchAbort
} from "./notify-report.mjs";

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
// SUITE 1: Live Hard Signals Fetch + Backup Oil Failover + Graceful Outage
// ============================================================================
let liveHardSignalsSnapshot = null;

await runSuite("1. Live Hard Signals Fetch (straits.live + americasoilwatch backup + graceful degradation)", async () => {
  const live = await fetchHardSignals({ timeoutMs: 8000 });
  assert.ok(live && typeof live === "object", "fetchHardSignals must return structured object");
  assert.ok(live.health === "ok" || live.health === "partial", `Expected live health ok/partial, got ${live.health}`);
  assert.ok(Number.isFinite(live.oil?.brent) && live.oil.brent > 10, `Expected valid live Brent price, got ${live.oil?.brent}`);
  assert.ok(live.hormuz && typeof live.hormuz.status === "string", "Hormuz status must be populated");
  assert.ok(live.divergence_flags && typeof live.divergence_flags.market_vs_media_note === "string", "divergence_flags must exist");

  const strip = formatHardSignalsStripAr(live, { includeMarket: true });
  assert.ok(strip.includes("برنت"), `Hard signals Arabic strip should include Brent: ${strip}`);
  assert.ok(strip.includes("هرمز"), `Hard signals Arabic strip should include Hormuz: ${strip}`);

  liveHardSignalsSnapshot = {
    health: live.health,
    asOf: live.asOf,
    brent: live.oil.brent,
    wti: live.oil.wti,
    oilSource: live.oil.source,
    hormuzStatus: live.hormuz.status,
    hormuzWeeklyTransits: `${live.hormuz.transitsCount}/${live.hormuz.transitsBaseline} (${live.hormuz.throughputPct}%)`,
    hormuzDailyAis: `${live.hormuz.dailyAisCount}/${live.hormuz.dailyAisBaseline}`,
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
      return { ok: true, status: 200, json: async () => ({ priceUsd: 84.10, changePct: 4.1 }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const backupRes = await fetchHardSignals({ fetchImpl: mockFailoverFetch });
  assert.equal(backupRes.oil.brent, 93.45, "Should fail over to americasoilwatch Brent when straits.live omits oil");
  assert.equal(backupRes.oil.wti, 84.10, "Should fail over to americasoilwatch WTI");
  assert.equal(backupRes.oil.source, "americasoilwatch.com");
  assert.equal(backupRes.divergence_flags.hormuz_severe_restriction, true, "Throughput 16% must set hormuz_severe_restriction");
  assert.equal(backupRes.divergence_flags.oil_shock_flag, true, "4.8% oil move must set oil_shock_flag");

  // Total outage graceful degradation (never crashes)
  const outageRes = await fetchHardSignals({
    fetchImpl: async () => {
      throw new Error("Simulated network outage");
    }
  });
  assert.equal(outageRes.health, "degraded");
  assert.equal(outageRes.oil.brent, null);
  assert.equal(formatHardSignalsStripAr(outageRes), "");

  // Dry-run persistence guard
  const tmpHist = mkdtempSync(join(tmpdir(), "marsad-hs-"));
  try {
    const dryPersist = persistHardSignalsHistory(live, { archiveDir: tmpHist, dryRun: true });
    assert.equal(dryPersist.persisted, false, "dryRun must not persist hard-signals-history.json");
    const realPersist = persistHardSignalsHistory(live, { archiveDir: tmpHist, dryRun: false });
    assert.equal(realPersist.persisted, true);
    assert.equal(realPersist.count, 1);
  } finally {
    rmSync(tmpHist, { recursive: true, force: true });
  }
});

// ============================================================================
// SUITE 2: Strategic Realism Doctrine, Anti-Slop Validator & Token Budget
// ============================================================================
await runSuite("2. Doctrine System Prompt, Anti-Slop Ban List & <12,000 Input Token Budget", async () => {
  assert.equal(FIVE_DOCTRINE_LENSES.length, 5, "Doctrine must define exactly 5 mandatory analytical lenses");
  assert.ok(GOLD_FEW_SHOT_ANCHORS.length >= 2, "Doctrine must include >= 2 structured Arabic few-shot anchors");
  assert.ok(BANNED_SLOP_PATTERNS.length >= 6, "Doctrine must define banned slop regexes");

  const sysPrompt = buildDoctrineSystemPrompt();
  assert.ok(sysPrompt.includes("عقيدة مرصد للواقعية الاستراتيجية"), "System prompt must carry institutional doctrine title");
  assert.ok(!/هشام الغنام|Hesham Alghannam/i.test(sysPrompt), "Doctrine must remain strictly institutional with zero persona impersonation");

  const slopSamples = [
    "دوافع الأطراف تتقاطع عند أمن الطاقة والملاحة الإقليمية.",
    "يبقى الوضع مرشحاً للتصعيد خلال المرحلة المقبلة.",
    "في ظل التوترات المتصاعدة تشهد المنطقة ترقباً.",
    "قد تشهد الأسواق تقلبات محتملة في الفترة القادمة."
  ];
  for (const sample of slopSamples) {
    assert.equal(containsBannedSlop(sample).hasSlop, true, `Banned slop must be caught: ${sample}`);
  }
  assert.equal(
    containsBannedSlop("بيانات UKMTO تسجل تراجع العبور في مضيق هرمز إلى 20% مع صعود أقساط التأمين الحربي إلى 32 ضعفاً.").hasSlop,
    false,
    "Clean quantitative realism prose must pass Anti-Slop validator"
  );

  // Build worst-case prompt (35 events + 12 think tanks + 4 dossiers + live hard signals) and enforce < 12,000 tokens
  const fakeEvents = Array.from({ length: 35 }, (_, i) => ({
    id: `evt-${i + 1}`,
    severity: i < 5 ? 5 : 3,
    region: i % 2 === 0 ? "mena" : "global",
    location_ar: i % 2 === 0 ? "مضيق هرمز" : "واشنطن",
    location_id: i % 2 === 0 ? "hormuz" : "washington",
    sourceTier: i % 3 === 0 ? "T1" : "T2",
    corroborationCount: i % 2 === 0 ? 2 : 1,
    sourceName: "Reuters",
    sourceUrl: `https://example.com/article-${i + 1}`,
    publishedAtKsa: "2026-12-27 12:00 م بتوقيت الرياض",
    title_en: `Strategic maritime energy development number ${i + 1} affecting Gulf security and tanker insurance`,
    summary_en: `Verified multi-source field report detailing naval posture, port operations, and oil export resilience across the Gulf theater (${i + 1}).`
  }));
  const fakeTT = Array.from({ length: 12 }, (_, i) => ({
    id: `tt-${i + 1}`,
    center_en: "CSIS",
    title_en: `Strategic assessment ${i + 1} on Red Sea deterrence and energy corridors`,
    snippet: "Analysis of hybrid actor supply lines, dual-track hedging, and Gulf maritime security architecture."
  }));
  const allDossiers = loadAllDossiers();
  const { systemInstruction, userPrompt, estimatedTokens } = buildUnifiedV5Prompt({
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
      alert_level: "elevated",
      alert_header_ar: "⚠️ استنفار مرتفع"
    },
    hardSignals: {
      health: "ok",
      asOf: "2026-12-27T12:00:00Z",
      oil: { brent: 90.52, wti: 80.63, change24hPct: 0.2, source: "straits.live" },
      hormuz: { status: "restricted", transitsCount: 174, transitsBaseline: 870, throughputPct: 20, dailyAisCount: 3, dailyAisBaseline: 85, crisisPressure: 88, escalationProbability: 73 },
      insurance: { multiple: 32, vlccPremiumLow: 250000, vlccPremiumHigh: 10000000 },
      chokepoints: {},
      predictionMarkets: [],
      divergence_flags: { hormuz_severe_restriction: true, insurance_extreme_flag: true }
    },
    selectedDossiers: allDossiers,
    cumulativeMemory: { runs: [], openForecasts: [] }
  });

  const totalTokens = estimatePromptTokens(`${systemInstruction}\n${userPrompt}`);
  assert.ok(
    totalTokens < MAX_V5_INPUT_TOKENS && estimatedTokens < MAX_V5_INPUT_TOKENS,
    `Worst-case unified prompt tokens (${totalTokens}/${estimatedTokens}) must stay strictly below ${MAX_V5_INPUT_TOKENS}`
  );
  assert.ok(userPrompt.includes("HARD SIGNALS TELEMETRY"), "Prompt must inject Hard Signals Telemetry");
  assert.ok(userPrompt.includes("iran-hormuz") && userPrompt.includes("gcc-power-balance"), "Prompt must inject Living Regional Dossiers");
});

// ============================================================================
// SUITE 3: Living Dossier Memory Integrity, Selective Retrieval & Anti-Drift
// ============================================================================
await runSuite("3. Living Dossier Memory Integrity (<=500w, Selective Retrieval, Anti-Rumor Gate)", async () => {
  const dossiers = loadAllDossiers(DOSSIERS_DIR);
  assert.equal(dossiers.length, 4, "All 4 regional dossiers must load cleanly");

  for (const id of DOSSIER_IDS) {
    const d = dossiers.find((x) => x.id === id);
    assert.ok(d, `Missing required dossier: ${id}`);
    assert.ok(d.title_ar && d.structural_baseline, `Dossier ${id} must have title_ar & structural_baseline`);
    assert.ok(Array.isArray(d.red_lines) && d.red_lines.length >= 2, `Dossier ${id} must define red_lines`);
    assert.ok(Array.isArray(d.verified_log) && d.verified_log.length <= MAX_VERIFIED_LOG_ENTRIES);
    const words = computeDossierWordCount(d);
    assert.ok(words <= MAX_DOSSIER_WORDS, `Dossier ${id} word count (${words}) must be <= ${MAX_DOSSIER_WORDS}`);
  }

  // Selective retrieval test: a pure Levant event should prioritize levant-axis (NOT pull yemen-redsea)
  const levantEvents = [
    {
      id: "evt-lev",
      title_en: "Israeli strikes target Hezbollah logistics in southern Lebanon and Beirut",
      summary_en: "Litani border clashes escalate near Damascus corridor.",
      location_id: "beirut"
    }
  ];
  const selected = selectRelevantDossiers(levantEvents, dossiers);
  assert.ok(selected.some((d) => d.id === "levant-axis"), "Levant event must select levant-axis dossier");
  assert.ok(selected.length <= 2, `Selective retrieval should avoid dumping all 4 dossiers for single theater, got ${selected.length}`);

  // Anti-drift & anti-rumor test in isolated temp copy
  const tmpDossiers = mkdtempSync(join(tmpdir(), "marsad-dossiers-"));
  try {
    cpSync(DOSSIERS_DIR, tmpDossiers, { recursive: true });
    const sampleEvents = [
      {
        id: "evt-rumor",
        corroborationCount: 1,
        sourceTier: "T2",
        sourceUrl: "https://example.com/single-source-rumor"
      },
      {
        id: "evt-verified",
        corroborationCount: 3,
        sourceTier: "T1",
        sourceUrl: "https://reuters.com/verified-hormuz-shift"
      }
    ];

    const updates = [
      // Should be REJECTED: single-source T2 rumor without hard-signal confirmation
      {
        dossier_id: "iran-hormuz",
        shift_ar: "شائعة غير مؤكدة من مصدر واحد حول إغلاق فوري لمضيق هرمز بالكامل.",
        event_id: "evt-rumor",
        evidence_url: "https://example.com/single-source-rumor"
      },
      // Should be ACCEPTED: corroborated T1 event (3 sources)
      {
        dossier_id: "iran-hormuz",
        shift_ar: "ارتفاع أقساط التأمين الحربي للناقلات شمال شرق الجبيل مع استمرار تقييد العبور عبر مضيق هرمز دون ربع المتوسط الطبيعي.",
        event_id: "evt-verified",
        evidence_url: "https://reuters.com/verified-hormuz-shift"
      },
      // Should be REJECTED: second update for same dossier in same run (max 1/dossier/run)
      {
        dossier_id: "iran-hormuz",
        shift_ar: "تحديث ثانٍ مكرر لنفس الملف في الجلسة نفسها.",
        event_id: "evt-verified",
        evidence_url: "https://reuters.com/verified-hormuz-shift"
      }
    ];

    const res = applyDossierUpdates(updates, {
      dossiersDir: tmpDossiers,
      events: sampleEvents,
      hardSignals: null,
      dryRun: false,
      nowIso: "2026-12-27T18:00:00Z"
    });

    assert.equal(res.accepted.length, 1, `Expected exactly 1 accepted update, got ${res.accepted.length}`);
    assert.equal(res.rejected.length, 2, `Expected 2 rejected updates (rumor + duplicate), got ${res.rejected.length}`);
    assert.ok(res.rejected.some((r) => /corroborat|rumor|unverified/i.test(String(r.reason || ""))), `Single-source rumor must be rejected: ${JSON.stringify(res.rejected)}`);
    assert.ok(res.rejected.some((r) => /max_1_update|already|duplicate|per_dossier/i.test(String(r.reason || ""))), `Second update per dossier/run must be rejected: ${JSON.stringify(res.rejected)}`);
    assert.ok(countWords(res.accepted[0].shift_ar) <= MAX_UPDATE_WORDS, "Accepted update must respect <= 35 word cap");

    const reloaded = loadAllDossiers(tmpDossiers).find((d) => d.id === "iran-hormuz");
    assert.ok(reloaded.verified_log.length <= MAX_VERIFIED_LOG_ENTRIES, "verified_log must never exceed 10 entries");
    const lastEntry = reloaded.verified_log[reloaded.verified_log.length - 1];
    assert.ok(String(lastEntry.shift_ar || lastEntry.shift || "").includes("الجبيل"), "Persisted shift must appear in verified_log");
  } finally {
    rmSync(tmpDossiers, { recursive: true, force: true });
  }
});

// ============================================================================
// SUITE 4: 3-Tier Free Failover, Calibration 0% Guard & Step Summary Formatter
// ============================================================================
await runSuite("4. 3-Tier Free Failover (Gemini -> OpenRouter/Groq -> Kill-Switch), 0% Guard & Step Summary", async () => {
  const validPayloadJson = JSON.stringify({
    event_translations: [{ id: "evt-1", drop: false, title_ar: "ضربة بحرية شمال شرق الجبيل", title_en: "Tanker strike NE of Jubail", summary_ar: "رصد موثق لحادث بحري قرب الجبيل.", summary_en: "Verified maritime incident near Jubail." }],
    think_tank_translations: [],
    bluf: { ar: "تؤكد بيانات UKMTO تقييد عبور هرمز عند 20% مع استقرار برنت قرب 90.5 دولاراً. الاستهداف قرب الجبيل يرفع حساسية أمن الطاقة الخليجي.", en: "UKMTO data confirms Hormuz transits at 20% with Brent near $90.5." },
    overall_synthesis: { ar: "تصاعد الاحتكاك البحري داخل الخليج يترافق مع تحوط خليجي مزدوج المسار.", en: "Escalating maritime friction inside the Gulf pairs with dual-track Gulf hedging." },
    structural_caveat_ar: "تبطل هذه القراءة إذا تراجعت أقساط التأمين الحربي دون 10 أضعاف خلال أسبوع.",
    core_dossiers: [{ title_ar: "أمن الملاحة قرب الجبيل وهرمز", reality_vs_noise_short: "عبور هرمز عند 20% والتأمين 32x يثبتان اختناقاً حقيقياً.", gulf_impact_level: "high", gulf_impact_short: "يرفع كلفة تصدير الخام الخليجي ومخاطر الموانئ الشرقية.", event_id: "evt-1", source_url: "https://reuters.com/jubail-1" }],
    signposts_72h: [{ ar: "مراقبة بيانات العبور اليومي عبر هرمز وارتفاع أقساط التأمين الحربي." }],
    four_lenses: {
      economic: { risk_level: "high", headline_ar: "علاوة مخاطر مرتفعة", analysis_ar: "برنت فوق 90 دولاراً مع تضاعف التأمين الحربي." },
      military_strategic: { risk_level: "critical", headline_ar: "توسع نطاق الاشتباك البحري", analysis_ar: "وصول الاستهداف البحري إلى شمال شرق الجبيل." },
      social: { risk_level: "moderate", headline_ar: "استقرار محلي", analysis_ar: "استقرار إمدادات الداخل الخليجي رغم ضغط الشحن." },
      diplomatic_political: { risk_level: "high", headline_ar: "تحوط دبلوماسي مزدوج", analysis_ar: "مساعٍ خليجية لضبط الاشتباك دون انزلاق لحرب شاملة." }
    },
    macro_matrix: [
      { sector_id: "oil_energy", direction: "up", rationale_ar: "تضييق هرمز يبقي علاوة المخاطر.", rationale_en: "Hormuz squeeze sustains premium." },
      { sector_id: "shipping", direction: "volatile", rationale_ar: "التأمين الحربي عند 32x.", rationale_en: "War-risk insurance at 32x." },
      { sector_id: "gold", direction: "up", rationale_ar: "تحوط دفاعي.", rationale_en: "Defensive hedging." },
      { sector_id: "markets", direction: "neutral", rationale_ar: "حذر تسعيري.", rationale_en: "Cautious pricing." },
      { sector_id: "gulf", direction: "volatile", rationale_ar: "ضغط على الملاحة الشرقية.", rationale_en: "Pressure on eastern maritime lanes." }
    ],
    open_forecasts: [
      { actor: "سوق التأمين البحري", claim: "بقاء علاوة التأمين الحربي في هرمز فوق 20 ضعفاً خلال 48 ساعة", region: "mena", horizonHours: 48, confidence: 85, falsificationCondition: "هبوط علاوة التأمين دون 15 ضعفاً" }
    ],
    dossier_updates: [],
    connections: []
  });

  const baseInput = {
    events: [{ id: "evt-1", severity: 5, region: "mena", location_ar: "الجبيل", location_id: "jubail", sourceTier: "T1", corroborationCount: 2, sourceName: "Reuters", sourceUrl: "https://reuters.com/jubail-1", title_en: "Tanker struck NE of Jubail", summary_en: "UKMTO report." }],
    thinkTankInsights: [],
    canonicalMetrics: { verified_count: 1, critical_count: 1, high_count: 0, gulf_score: 82, global_score: 74, gulf_7d_avg: 78, global_7d_avg: 72, gulf_delta_7d: 4, global_delta_7d: 2, alert_level: "emergency", alert_header_ar: "🚨 تنبيه طارئ" },
    hardSignals: { health: "ok", oil: { brent: 90.52, wti: 80.63, change24hPct: 0.2 }, hormuz: { throughputPct: 20, status: "restricted" }, insurance: { multiple: 32 }, divergence_flags: { hormuz_severe_restriction: true } },
    cumulativeMemory: { runs: [], openForecasts: [] },
    backoffMs: [1, 1],
    dryRun: true
  };

  // Case A: Tier 1 (gemini-4-hydrogen) returns 429 -> Tier 2 (gemini-3.8-flash) succeeds
  const resA = await runUnifiedV5Pipeline({
    ...baseInput,
    apiKey: "test-gemini-key",
    primaryModel: "gemini-4-hydrogen",
    fallbackModel: "gemini-3.8-flash",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("gemini-4-hydrogen")) {
        return { ok: false, status: 429, text: async () => "Resource exhausted" };
      }
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: validPayloadJson }] } }] }) };
    }
  });
  assert.equal(resA.aiFailed, false, "Failover to Tier 2 must succeed");
  assert.equal(resA.modelUsed, "gemini-3.8-flash");
  assert.equal(resA.provider, "gemini");
  assert.ok(resA.open_forecasts[0].confidence <= 70, "48h forecast confidence must be capped at <= 70%");

  // Case B: Both Gemini tiers fail -> Tier 3 OpenRouter (z-ai/glm-5.3:free) succeeds
  const resB = await runUnifiedV5Pipeline({
    ...baseInput,
    apiKey: "test-gemini-key",
    openRouterApiKey: "test-or-key",
    groqApiKey: "",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("generativelanguage.googleapis.com")) {
        return { ok: false, status: 503, text: async () => "Unavailable" };
      }
      if (u.includes("openrouter.ai")) {
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: validPayloadJson } }] }) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    }
  });
  assert.equal(resB.aiFailed, false, "Tier 3 OpenRouter failover must succeed when both Gemini models fail");
  assert.equal(resB.provider, "openrouter");
  assert.equal(resB.modelUsed, DEFAULT_OPENROUTER_MODEL);

  // Case C: Both Gemini tiers fail, no OpenRouter key -> Tier 3 Groq (qwen/qwen3.8-27b) succeeds
  const resC = await runUnifiedV5Pipeline({
    ...baseInput,
    apiKey: "test-gemini-key",
    openRouterApiKey: "",
    groqApiKey: "test-groq-key",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("generativelanguage.googleapis.com")) {
        return { ok: false, status: 429, text: async () => "Quota exceeded" };
      }
      if (u.includes("api.groq.com")) {
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: validPayloadJson } }] }) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    }
  });
  assert.equal(resC.aiFailed, false, "Tier 3 Groq failover must succeed");
  assert.equal(resC.provider, "groq");
  assert.equal(resC.modelUsed, DEFAULT_GROQ_MODEL);

  // Case D: Total failure -> Kill-Switch triggers & Telegram refuses to send
  const resD = await runUnifiedV5Pipeline({
    ...baseInput,
    apiKey: "test-gemini-key",
    openRouterApiKey: "",
    groqApiKey: "",
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => "All models down" })
  });
  assert.equal(resD.aiFailed, true, "Total outage must set aiFailed=true");
  assert.equal(shouldKillSwitchAbort({ ai_failed: true, telemetry: { aiFailed: true, aiMode: "ai_failed" } }).abort, true);

  // Case E: Calibration 0% Display Guard
  const footerUnder5 = formatCalibrationFooterLine({
    cumulative_summary: { forecastStats: { v4Graded: 2, v4AccuracyPct: 0, brierScore: null } }
  });
  assert.ok(!footerUnder5.includes("0%"), `Footer MUST NEVER render 0% when v4Graded < 5: ${footerUnder5}`);
  assert.ok(footerUnder5.includes("بناء سجل v5") && footerUnder5.includes("2/5 مقيّم"), `Expected building status: ${footerUnder5}`);

  const footerZero = formatCalibrationFooterLine({
    cumulative_summary: { forecastAccuracyPct: 0 }
  });
  assert.ok(!footerZero.includes("0%"), `Footer MUST NEVER render 0% for zero accuracy without sample: ${footerZero}`);

  const footerOver5 = formatCalibrationFooterLine({
    cumulative_summary: { forecastStats: { v4Graded: 7, v4AccuracyPct: 71.4, brierScore: 0.19 } }
  });
  assert.ok(footerOver5.includes("71%") && footerOver5.includes("Brier: 0.19"), `Expected v5 accuracy + Brier: ${footerOver5}`);

  // Case F: $GITHUB_STEP_SUMMARY Markdown formatter
  const md = formatStepSummaryMarkdown({
    status: "success",
    runMode: "SCHEDULED_BRIEF",
    dryRun: true,
    modelUsed: resA.modelUsed,
    provider: resA.provider,
    elapsedSec: 42.5,
    estimatedInputTokens: resA.estimatedInputTokens,
    canonicalMetrics: baseInput.canonicalMetrics,
    hardSignals: baseInput.hardSignals,
    dossiersUpdated: ["iran-hormuz"],
    telegramSent: "dry_run"
  });
  assert.ok(md.includes("Marsad Intel v5.0") && md.includes("gemini-3.8-flash") && md.includes("42.5s"));
});

// ============================================================================
// SUITE 5: Full Live-Feed End-to-End Dry Run (< 3 min, Zero Prod Mutation)
// ============================================================================
let e2eSummary = null;

await runSuite("5. Full Live End-to-End Dry Run (<3m, Real RSS/GDELT/Hard Signals, Zero Prod Mutation)", async () => {
  const startMs = Date.now();
  const beforeLatestRaw = existsSync(LATEST_JSON_PATH) ? readFileSync(LATEST_JSON_PATH, "utf8") : null;
  const beforeDossiers = loadAllDossiers(DOSSIERS_DIR).map((d) => JSON.stringify(d));
  const tmpDry = mkdtempSync(join(tmpdir(), "marsad-v5-e2e-"));

  try {
    const dryJsonPath = join(tmpDry, "latest.json");
    const dryReportsDir = join(tmpDry, "reports");
    const hasLiveGeminiKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 10);

    // Let ALL RSS, GDELT, Think-Tank, straits.live, and americasoilwatch fetches hit live public endpoints!
    // Intercept ONLY the LLM endpoint if GEMINI_API_KEY is unset locally in this sandbox.
    const hybridFetch = hasLiveGeminiKey
      ? fetch
      : async (url, init) => {
          const u = String(url);
          if (!u.includes("generativelanguage.googleapis.com")) {
            return fetch(url, init);
          }
          const bodyStr = String(init?.body || "");
          const eventIds = [...new Set([...bodyStr.matchAll(/"id"\s*:\s*"(evt-\d+)"/g)].map((m) => m[1]))];
          const ttIds = [...new Set([...bodyStr.matchAll(/"id"\s*:\s*"(tt-\d+)"/g)].map((m) => m[1]))];
          const firstUrlMatch = bodyStr.match(/"url"\s*:\s*"(https?:\/\/[^"]+)"/);
          const verifiedUrl = firstUrlMatch ? firstUrlMatch[1] : "https://www.bbc.co.uk/news";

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
                        title_en: `Verified strategic development (${id})`,
                        summary_ar: "متابعة ميدانية مقاطعة مع مؤشرات السوق والملاحة الصلبة لتوازنات الخليج وأمن الطاقة.",
                        summary_en: "Field tracking cross-checked against oil and maritime hard signals."
                      })),
                      think_tank_translations: ttIds.map((id) => ({
                        id,
                        title_ar: `قراءة بحثية استراتيجية (${id}) حول توازنات الردع والملاحة`,
                        takeaway_ar: "تقدير بحثي يربط التحوط الخليجي المزدوج بتكلفة الملاحة في مضيق هرمز.",
                        takeaway_en: "Policy analysis linking dual-track Gulf hedging with Hormuz shipping costs."
                      })),
                      bluf: {
                        ar: "بيانات UKMTO وAIS تثبت تقييد عبور هرمز عند 20% وصعود التأمين الحربي إلى 32 ضعفاً، ما يجعل الخطر البحري هيكلياً لا ضجيجاً إعلامياً. معادلة الخليج تتطلب موازنة حماية موانئ التصدير الشرقية مع خفض كلفة الاشتباك.",
                        en: "UKMTO/AIS telemetry confirms Hormuz transits at 20% and 32x war-risk insurance, validating structural maritime pressure."
                      },
                      overall_synthesis: {
                        ar: "مقاطعة الرصد الإخباري الحي مع الإشارات الصلبة للنفط والملاحة تكشف استمرار الضغط الهيكلي على مضيق هرمز مع تحوط مالي وأمني خليجي مزدوج المسار.",
                        en: "Cross-checking live feeds with oil and shipping hard signals confirms persistent structural pressure in Hormuz."
                      },
                      structural_caveat_ar: "تفترض هذه القراءة بقاء منشآت التصدير الخليجية خارج الاستهداف المباشر؛ أي إصابة لمحطة تصدير رئيسية تعيد تسعير المخاطر فوراً.",
                      core_dossiers: [
                        {
                          title_ar: "اختناق مضيق هرمز وتصاعد علاوة التأمين الحربي",
                          reality_vs_noise_short: "تراجع العبور الموثق إلى 20% والتأمين إلى 32x يثبتان أزمة ملاحة فعلية تتجاوز الخطاب.",
                          gulf_impact_level: "high",
                          gulf_impact_short: "يرفع كلفة تصدير النفط الخليجي ويزيد حساسية أمن الساحل الشرقي والجبيل.",
                          event_id: eventIds[0] || "evt-1",
                          source_url: verifiedUrl
                        },
                        {
                          title_ar: "توازن الردع في البحر الأحمر وباب المندب",
                          reality_vs_noise_short: "مرونة سلاسل الإمداد الحوثية تبقي تهديد الملاحة قائماً رغم الضربات الجوية.",
                          gulf_impact_level: "high",
                          gulf_impact_short: "يؤثر مباشرة على مسار الصادرات عبر البحر الأحمر وكلفة الواردات للخليج.",
                          event_id: eventIds[1] || "evt-2",
                          source_url: verifiedUrl
                        },
                        {
                          title_ar: "حسابات القوى الكبرى والتحوط الخليجي المزدوج",
                          reality_vs_noise_short: "تجمع العواصم الخليجية بين ردع دفاعي غربي وشراكات اقتصادية آسيوية متوازنة.",
                          gulf_impact_level: "medium",
                          gulf_impact_short: "يخفض احتمالات الانجرار المباشر لحرب استنزاف مع الحفاظ على مرونة السوق.",
                          event_id: eventIds[2] || "evt-3",
                          source_url: verifiedUrl
                        }
                      ],
                      signposts_72h: [
                        { ar: "رصد عبور الناقلات اليومي في هرمز (AIS) فوق أو دون عتبة 10 سفن يومياً." },
                        { ar: "متابعة أقساط التأمين الحربي في لويدز ومستوى خام برنت حول 90 دولاراً." },
                        { ar: "مراقبة أي إشارات تصعيد بحري جديد شمال شرق الجبيل أو قبالة رأس تنورة." }
                      ],
                      four_lenses: {
                        economic: { risk_level: "high", headline_ar: "علاوة مخاطر ملاحية مرتفعة", analysis_ar: "برنت قرب 90.5 دولاراً مع تضاعف التأمين الحربي 32x يرفع كلفة الشحن الخليجي." },
                        military_strategic: { risk_level: "critical", headline_ar: "استنزاف بحري مضبوط", analysis_ar: "تقييد فعلي للملاحة في هرمز واختبار لقواعد الاشتباك في الخليج والبحر الأحمر." },
                        social: { risk_level: "moderate", headline_ar: "ضغوط تضخمية محتملة", analysis_ar: "كلفة الشحن والتأمين تنعكس تدريجياً على سلاسل الإمداد دون اضطراب داخلي." },
                        diplomatic_political: { risk_level: "high", headline_ar: "تحوط دبلوماسي مزدوج المسار", analysis_ar: "قنوات إقليمية ودولية لمنع تحول التضييق البحري إلى إغلاق كامل ومواجهة شاملة." }
                      },
                      macro_matrix: [
                        { sector_id: "oil_energy", direction: "volatile", rationale_ar: "برنت عند $90.5 مدعوم بعلاوة مخاطر هرمز.", rationale_en: "Brent near $90.5 supported by Hormuz risk premium." },
                        { sector_id: "shipping", direction: "up", rationale_ar: "قفزة التأمين الحربي إلى 32 ضعفاً.", rationale_en: "War-risk premiums surged to 32x." },
                        { sector_id: "gold", direction: "up", rationale_ar: "تحوط مؤسسي ضد مخاطر الملاحة.", rationale_en: "Institutional hedging against maritime escalation." },
                        { sector_id: "markets", direction: "neutral", rationale_ar: "ترقب مسار التضخم وأسعار الطاقة.", rationale_en: "Monitoring energy-driven inflation path." },
                        { sector_id: "gulf", direction: "volatile", rationale_ar: "أولوية قصوى لحماية التصدير البحري والردع المزدوج.", rationale_en: "Top priority on export lane security and dual-track deterrence." }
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
                          shift_ar: "استمرار تقييد العبور عبر مضيق هرمز عند 20% مع تضاعف التأمين الحربي إلى 32 ضعفاً وفق بيانات UKMTO الحية.",
                          event_id: eventIds[0] || "evt-1",
                          evidence_url: verifiedUrl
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
    assert.ok(elapsedSec < 180, `End-to-end dry run must complete in < 180s (3 min), took ${elapsedSec}s`);
    assert.equal(payload.meta.schema_version, "5.0.0", "Schema version must be 5.0.0");
    assert.ok(payload.hard_signals && payload.hard_signals.health !== "degraded", "Live hard_signals must be embedded");
    assert.ok(Array.isArray(payload.dossiers) && payload.dossiers.length === 4, "All 4 dossiers must be attached");
    assert.equal(payload.gulf_tension, payload.metrics.gulf_score);
    assert.equal(payload.global_tension, payload.metrics.global_score);

    const rep = await generateReports({
      latestJsonPath: dryJsonPath,
      reportsDir: dryReportsDir,
      dryRun: true,
      skipPdf: true
    });
    assert.ok(existsSync(rep.mapPngPath), "Dry-run marsad-map.png must be generated");
    assert.ok(existsSync(rep.cumulativeExcelPath), "Dry-run cumulative Excel workbook must be generated");

    const tgPreview = await dispatchReports({
      latestJsonPath: dryJsonPath,
      reportsDir: dryReportsDir,
      dryRun: true
    });
    assert.equal(tgPreview.dryRun, true);
    assert.equal(tgPreview.killed, false);
    assert.ok(tgPreview.caption.length <= 450, `Telegram photo caption must be <= 450 chars, got ${tgPreview.caption.length}`);
    assert.ok(tgPreview.caption.includes("برنت"), "Telegram photo caption must contain Hard Signals Strip (Brent)");
    assert.ok(tgPreview.messages[0].length <= 2200, `Telegram brief must be <= 2200 chars, got ${tgPreview.messages[0].length}`);
    assert.ok(!tgPreview.messages[0].includes("دقة التوقعات <b>0%</b>"), "Telegram brief MUST NOT display misleading 0% accuracy");

    // Verify ZERO mutation of production latest.json and dossier files
    const afterLatestRaw = existsSync(LATEST_JSON_PATH) ? readFileSync(LATEST_JSON_PATH, "utf8") : null;
    assert.equal(afterLatestRaw, beforeLatestRaw, "Dry-run MUST NOT mutate production site/data/latest.json");
    const afterDossiers = loadAllDossiers(DOSSIERS_DIR).map((d) => JSON.stringify(d));
    assert.deepEqual(afterDossiers, beforeDossiers, "Dry-run MUST NOT mutate production site/data/dossiers/*.json");

    e2eSummary = {
      elapsedSec,
      liveAiKeyUsed: hasLiveGeminiKey,
      modelUsed: payload.telemetry.activeDeepModel || payload.telemetry.activeFastModel || payload.telemetry.modelsUsed?.[0],
      provider: payload.telemetry.provider,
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
console.log(`MARSAD INTEL v5.0 VERIFICATION SUMMARY: ${passed.length} passed, ${failed.length} failed`);
if (liveHardSignalsSnapshot) {
  console.log("\n[1. Live Hard Signals Snapshot]:");
  console.log(JSON.stringify(liveHardSignalsSnapshot, null, 2));
}
if (e2eSummary) {
  console.log(`\n[2. E2E Dry-Run Telemetry]: runtime=${e2eSummary.elapsedSec}s | model=${e2eSummary.modelUsed} (${e2eSummary.provider}) | liveKey=${e2eSummary.liveAiKeyUsed} | feeds=${e2eSummary.feedsHealthy}`);
  console.log("[3. Proposed Dossier Updates]:", JSON.stringify(e2eSummary.proposedDossierUpdates, null, 2));
  console.log(`\n[4. Rendered Telegram Photo Caption (${e2eSummary.telegramCaption.length} chars)]:\n${e2eSummary.telegramCaption}`);
  console.log(`\n[5. Rendered Telegram HTML Brief (${e2eSummary.telegramBrief.length} chars)]:\n${e2eSummary.telegramBrief}`);
}
console.log("======================================================================");

if (failed.length > 0) {
  process.exitCode = 1;
}
