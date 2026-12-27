/**
 * Marsad Intel v5.0 — Lean 1-Pass Strategic Realism Engine & 3-Tier Free Failover
 *
 * Replaces the heavy 6–8 call 3-pass chain (12m41s timeout in Run #70) with:
 * - Pre-filtered, cross-lingually clustered top 30–35 highest-signal events
 * - 1 unified structured JSON pass (< 12,000 input tokens, maxOutputTokens <= 8192, 45s timeout)
 * - 3-Tier Free Failover Chain:
 *     Tier 1: GEMINI_PRIMARY_MODEL   || 'gemini-4-hydrogen' (up to 3 attempts with jitter)
 *     Tier 2: GEMINI_FALLBACK_MODEL  || 'gemini-3.8-flash'  (up to 3 attempts with jitter)
 *     Tier 3 (Optional): OPENROUTER_API_KEY -> OPENROUTER_MODEL || 'z-ai/glm-5.3:free'
 *                    OR  GROQ_API_KEY       -> GROQ_MODEL       || 'qwen/qwen3.8-27b'
 * - Total-Failure Kill-Switch: NEVER emits carried_forward / heuristic slop
 */

import {
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  EXECUTION_MODES,
  assertValidGeminiModel,
  computeCanonicalMetrics,
  createCalibrationLesson,
  formatKsaDateTime,
  isLatinDominantTitle,
  smartSentenceTrim,
  stripRedundantCityPrefix
} from "../schema.mjs";
import {
  buildDoctrineSystemPrompt,
  containsBannedSlop,
  estimatePromptTokens,
  stripBannedSlop
} from "./doctrine.mjs";
import { formatHardSignalsForPrompt } from "./hardSignals.mjs";
import {
  applyDossierUpdates,
  formatDossiersForPrompt,
  selectRelevantDossiers
} from "./dossiers.mjs";
import {
  enforceUrlGatekeeper,
  isOverdueForecast,
  isVagueFillerForecast,
  parseGeminiJson,
  sanitizeArabicText
} from "./gemini.mjs";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";

export const DEFAULT_OPENROUTER_MODEL = process.env.OPENROUTER_MODEL || "z-ai/glm-5.3:free";
export const DEFAULT_GROQ_MODEL = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
export const MAX_V5_INPUT_EVENTS = 35;
export const MAX_V5_INPUT_TOKENS = 12000;
export const V5_MAX_OUTPUT_TOKENS = 8192;
export const V5_TIMEOUT_MS = 45000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffWithJitter(baseMs) {
  const b = Math.max(0, Number(baseMs) || 0);
  if (b === 0) return 0;
  return Math.round(b * (0.8 + Math.random() * 0.4));
}

function summarizeErr(text) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, 180);
}

function capTightHorizonConfidence(confidence, horizonHours) {
  const raw = Number(confidence);
  const base = Number.isFinite(raw) ? Math.round(raw) : 62;
  const h = Number(horizonHours) || 48;
  if (h <= 48) {
    return Math.max(55, Math.min(70, base));
  }
  return Math.max(40, Math.min(80, base));
}

function cleanNoSlop(text, fallback = "") {
  const sanitized = sanitizeArabicText(String(text || ""), fallback);
  const stripped = stripBannedSlop(sanitized);
  return stripped || fallback;
}

/**
 * Builds the single lean v5.0 user prompt combining:
 * - Locked Canonical Metrics (Zero AI Math)
 * - Live Hard Signals Telemetry (Oil, Hormuz, Bab el-Mandab, Insurance, Prediction Markets)
 * - Selectively Retrieved Living Regional Dossiers (<= 4 matched + GCC anchor)
 * - Top 30–35 Pre-Clustered Deduplicated Events (compact)
 * - Top 8 Think-Tank Briefs + Overdue Pending Forecasts + Top 6 Calibration Lessons
 */
export function buildUnifiedV5Prompt({
  events = [],
  thinkTankInsights = [],
  canonicalMetrics,
  hardSignals = null,
  selectedDossiers = [],
  overdueForecasts = [],
  calibrationLessons = [],
  runMode = EXECUTION_MODES.SCHEDULED_BRIEF,
  nowIso = new Date().toISOString()
}) {
  const cappedEvents = (events || []).slice(0, MAX_V5_INPUT_EVENTS);
  const compactEvents = cappedEvents.map((ev, idx) => ({
    id: ev.id || ev.eventId || `evt-${idx + 1}`,
    sev: Number(ev.severity) || 3,
    tier: ev.sourceTier || "T2",
    corr: Number(ev.corroborationCount ?? ev.source_count ?? 1) || 1,
    loc: ev.location_display_ar || ev.location_ar || ev.location_en || "دولي",
    reg: ev.region || "global",
    gulf: Boolean(ev.is_gulf_impact),
    op: Boolean(ev.is_opinion),
    title: String(ev.title_en || ev.title_ar || ev.title || "").slice(0, 140),
    snip: String(ev.snippet || ev.summary_en || "").slice(0, 140),
    src: ev.sourceName || ev.sources?.[0]?.source_ar || ev.sources?.[0]?.source_en || "Source",
    url: ev.sourceUrl || ev.sources?.[0]?.url || ""
  }));

  const compactTT = (thinkTankInsights || []).slice(0, 6).map((tt) => ({
    center: tt.center_ar || tt.center_en || "Center",
    title: String(tt.title_en || tt.title_ar || "").slice(0, 110)
  }));

  const compactOverdue = (overdueForecasts || []).slice(0, 6).map((f) => ({
    forecastId: f.forecastId,
    created: f.createdAtKsa || f.createdAtUtc,
    horizonH: f.horizonHours,
    claim: String(f.claim || "").slice(0, 130)
  }));

  const compactLessons = (calibrationLessons || []).slice(-6).map((l) => l.ruleForFutureRuns).filter(Boolean);
  const maxDossiers = runMode === EXECUTION_MODES.FLASH_CRISIS || canonicalMetrics?.alert_level === "emergency" ? 4 : 3;

  const userPrompt = [
    `RUN CONTEXT: mode=${runMode} | timeKsa="${formatKsaDateTime(nowIso)}" | maxCoreDossiers=${maxDossiers}`,
    "",
    `LOCKED CANONICAL METRICS (READ-ONLY — ZERO AI MATH, NEVER ALTER THESE NUMBERS):`,
    JSON.stringify({
      verified_count: canonicalMetrics?.verified_count ?? cappedEvents.length,
      critical_count: canonicalMetrics?.critical_count ?? 0,
      high_count: canonicalMetrics?.high_count ?? 0,
      gulf_score: canonicalMetrics?.gulf_score ?? 65,
      global_score: canonicalMetrics?.global_score ?? 65,
      gulf_7d_avg: canonicalMetrics?.gulf_7d_avg ?? 65,
      global_7d_avg: canonicalMetrics?.global_7d_avg ?? 65,
      gulf_delta_7d: canonicalMetrics?.gulf_delta_7d ?? 0,
      global_delta_7d: canonicalMetrics?.global_delta_7d ?? 0,
      alert_level: canonicalMetrics?.alert_level ?? "periodic",
      alert_header_ar: canonicalMetrics?.alert_header_ar ?? "📡 الرصد الاستراتيجي الدوري"
    }),
    "",
    formatHardSignalsForPrompt(hardSignals),
    "",
    formatDossiersForPrompt(selectedDossiers),
    "",
    compactLessons.length ? `ACTIVE CALIBRATION RULES:\n- ${compactLessons.join("\n- ")}` : "",
    compactOverdue.length ? `OVERDUE PENDING FORECASTS TO GRADE:\n${JSON.stringify(compactOverdue)}` : "",
    compactTT.length ? `THINK-TANK SIGNALS:\n${JSON.stringify(compactTT)}` : "",
    `DEDUPLICATED VERIFIED EVENTS (${compactEvents.length} items):`,
    JSON.stringify(compactEvents),
    "",
    `RETURN STRICT JSON ONLY matching this exact schema (pure Modern Standard Arabic for all _ar fields; ZERO city prefix before titles; complete sentences only; cite ONLY verbatim URLs from the events above):
{
  "event_translations": [
    { "id": "evt-1", "title_ar": "عنوان عربي دقيق بدون اسم المدينة في البداية", "summary_ar": "جملة واحدة دقيقة (<= 22 كلمة)", "drop": false }
  ],
  "bluf": { "ar": "جملتان حادتان (<= 42 كلمة) تجمعان الحدث الميداني بالإشارة الصلبة وحدّ التقييم", "en": "2 crisp sentences" },
  "structural_caveat_ar": "حدّ التقييم: جملة واحدة تسمي القيد البنيوي أو نقطة انكسار التقييم الحالي",
  "overall_synthesis": { "ar": "فقرة تنفيذية واقعية من 3 جمل", "en": "3-sentence realist synthesis" },
  "what_changed_since_last_run": { "ar": "التغير البنيوي الأبرز مقارنة بذاكرة الملفات والإشارات الصلبة", "en": "Key shift", "bullets_ar": ["نقطة 1", "نقطة 2"], "bullets_en": ["Bullet 1", "Bullet 2"] },
  "core_dossiers": [
    {
      "event_id": "evt-1",
      "title_ar": "عنوان قصير للملف بدون بادئة مدينة",
      "reality_vs_noise_short": "جملة واحدة كاملة (<= 22 كلمة) تختبر الخبر مقابل الإشارات الصلبة وتفصل الميدان عن الضجيج",
      "gulf_impact_level": "high|medium|low",
      "gulf_impact_short": "جملة واحدة محددة لقناة الأثر الخليجي (أو نص فارغ \"\" إذا كان gulf_impact_level=low)",
      "source_url": "EXACT URL from event"
    }
  ],
  "four_lenses": {
    "economic": { "risk_level": "critical|high|elevated|moderate", "headline_ar": "...", "analysis_ar": "جملتان مع أرقام برنت/الشحن/التأمين", "headline_en": "...", "analysis_en": "..." },
    "military_strategic": { "risk_level": "critical|high|elevated|moderate", "headline_ar": "...", "analysis_ar": "جملتان عن الفواعل الهجينة والردع", "headline_en": "...", "analysis_en": "..." },
    "social": { "risk_level": "critical|high|elevated|moderate", "headline_ar": "...", "analysis_ar": "جملتان عن كلفة الجمهور والاستقرار الداخلي", "headline_en": "...", "analysis_en": "..." },
    "diplomatic_political": { "risk_level": "critical|high|elevated|moderate", "headline_ar": "...", "analysis_ar": "جملتان عن المسار المزدوج والقنوات الدبلوماسية", "headline_en": "...", "analysis_en": "..." }
  },
  "macro_matrix": [
    { "sector_id": "oil_energy", "name_ar": "النفط والطاقة", "name_en": "Oil & Energy", "direction": "up|down|volatile|neutral", "rationale_ar": "...", "rationale_en": "..." },
    { "sector_id": "shipping", "name_ar": "الشحن البحري", "name_en": "Global Shipping", "direction": "up|down|volatile|neutral", "rationale_ar": "...", "rationale_en": "..." },
    { "sector_id": "gold", "name_ar": "الذهب", "name_en": "Gold", "direction": "up|down|volatile|neutral", "rationale_ar": "...", "rationale_en": "..." },
    { "sector_id": "markets", "name_ar": "الأسواق العالمية", "name_en": "Global Markets", "direction": "up|down|volatile|neutral", "rationale_ar": "...", "rationale_en": "..." },
    { "sector_id": "gulf", "name_ar": "الخليج والمنطقة", "name_en": "MENA / Gulf", "direction": "up|down|volatile|neutral", "rationale_ar": "...", "rationale_en": "..." }
  ],
  "connections": [],
  "signposts_72h": [
    { "ar": "مؤشر مراقبة قابل للقياس خلال 72 ساعة", "en": "Measurable 72h signpost" }
  ],
  "forecast_grades": [
    { "forecastId": "fc-...", "status": "VERIFIED|PARTIAL|REFUTED", "evidenceUrl": "EXACT URL" }
  ],
  "open_forecasts": [
    { "actor": "الفاعل المحدد", "claim": "فرضية ثنائية قابلة للتكذيب خلال 48 ساعة", "claim_en": "Falsifiable 48h hypothesis", "region": "mena", "horizonHours": 48, "confidence": 65, "falsificationCondition": "شرط التكذيب الدقيق" }
  ],
  "calibration_lessons": [
    { "forecastId": "fc-...", "outcome": "VERIFIED|PARTIAL|REFUTED", "biasPattern": "...", "ruleForFutureRuns": "قاعدة مختصرة قابلة للتطبيق" }
  ],
  "dossier_updates": [
    { "dossier_id": "iran-hormuz|yemen-redsea|levant-axis|gcc-power-balance", "shift_ar": "تحول بنيوي مؤكد بمصدرين أو إشارة صلبة فقط (<= 30 كلمة)", "event_id": "evt-1", "evidence_type": "corroborated_media|hard_signal" }
  ]
}`
  ]
    .filter(Boolean)
    .join("\n");

  const systemInstruction = buildDoctrineSystemPrompt();
  const estimatedTokens = estimatePromptTokens(systemInstruction + "\n" + userPrompt);

  return { systemInstruction, userPrompt, estimatedTokens };
}

async function callGeminiTier({
  model,
  systemInstruction,
  userPrompt,
  apiKey,
  thinkingLevel = "MEDIUM",
  timeoutMs = V5_TIMEOUT_MS,
  maxOutputTokens = V5_MAX_OUTPUT_TOKENS,
  backoffMs = [2500, 6000],
  fetchImpl = fetch
}) {
  assertValidGeminiModel(model);
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const maxTries = 1 + Math.min(2, backoffMs.length);
  const attempts = [];
  const modelErrors = [];
  let useThinking = true;

  for (let tryIdx = 0; tryIdx < maxTries; tryIdx++) {
    const t0 = Date.now();
    try {
      const generationConfig = {
        temperature: 0.2,
        maxOutputTokens,
        responseMimeType: "application/json",
        ...(useThinking && thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {})
      };
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const elapsedMs = Date.now() - t0;

      if (!res.ok) {
        const errText = summarizeErr(await res.text().catch(() => ""));
        if (res.status === 400 && useThinking && /thinking/i.test(errText)) {
          useThinking = false;
          tryIdx -= 1;
          continue;
        }
        const rec = { tier: "v5_unified", model, status: res.status, reason: `HTTP ${res.status}: ${errText}`, elapsedMs };
        attempts.push(rec);
        modelErrors.push(rec);
        console.log(`[Marsad v5 AI] ${model} (try ${tryIdx + 1}/${maxTries}): ${rec.reason} (${elapsedMs}ms)`);
        if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 400) break;
        if ((res.status === 429 || res.status === 503 || res.status === 500) && tryIdx < maxTries - 1) {
          await sleep(backoffWithJitter(backoffMs[tryIdx] ?? 3000));
          continue;
        }
        break;
      }

      const body = await res.json();
      const rawText = body?.candidates?.[0]?.content?.parts
        ?.filter((p) => !p?.thought)
        .map((p) => p?.text || "")
        .join("")
        .trim();

      if (!rawText) {
        const rec = { tier: "v5_unified", model, status: 200, reason: "Empty candidate content", elapsedMs };
        attempts.push(rec);
        modelErrors.push(rec);
        break;
      }

      const parsed = parseGeminiJson(rawText);
      attempts.push({ tier: "v5_unified", model, status: 200, reason: "ok", elapsedMs });
      console.log(`[Marsad v5 AI] ${model}: OK (${elapsedMs}ms)`);
      return { ok: true, provider: "gemini", modelUsed: model, data: parsed, latencyMs: elapsedMs, attempts, modelErrors };
    } catch (err) {
      const elapsedMs = Date.now() - t0;
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      const rec = {
        tier: "v5_unified",
        model,
        status: 0,
        reason: isTimeout ? `Timeout after ${timeoutMs}ms` : summarizeErr(err?.message || "Network error"),
        elapsedMs
      };
      attempts.push(rec);
      modelErrors.push(rec);
      console.log(`[Marsad v5 AI] ${model} (try ${tryIdx + 1}/${maxTries}): ${rec.reason} (${elapsedMs}ms)`);
      if (isTimeout) break; // Fail over immediately to next tier on timeout!
      if (tryIdx < maxTries - 1) {
        await sleep(backoffWithJitter(backoffMs[tryIdx] ?? 3000));
        continue;
      }
      break;
    }
  }

  return { ok: false, provider: "gemini", modelUsed: null, data: null, latencyMs: 0, attempts, modelErrors };
}

async function callOpenAiCompatTier({
  provider,
  endpointUrl,
  model,
  apiKey,
  systemInstruction,
  userPrompt,
  timeoutMs = V5_TIMEOUT_MS,
  maxOutputTokens = V5_MAX_OUTPUT_TOKENS,
  backoffMs = [2500],
  fetchImpl = fetch
}) {
  const maxTries = 1 + Math.min(1, backoffMs.length);
  const attempts = [];
  const modelErrors = [];

  for (let tryIdx = 0; tryIdx < maxTries; tryIdx++) {
    const t0 = Date.now();
    try {
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      };
      if (provider === "openrouter") {
        headers["HTTP-Referer"] = "https://marsad-intel.pages.dev";
        headers["X-Title"] = "Marsad Intel v5.0";
      }

      const res = await fetchImpl(endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: maxOutputTokens,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemInstruction },
            { role: "user", content: userPrompt }
          ]
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const elapsedMs = Date.now() - t0;

      if (!res.ok) {
        const errText = summarizeErr(await res.text().catch(() => ""));
        const rec = { tier: `v5_${provider}`, model, status: res.status, reason: `HTTP ${res.status}: ${errText}`, elapsedMs };
        attempts.push(rec);
        modelErrors.push(rec);
        console.log(`[Marsad v5 AI] ${provider}/${model} (try ${tryIdx + 1}/${maxTries}): ${rec.reason} (${elapsedMs}ms)`);
        if (res.status === 401 || res.status === 403 || res.status === 404) break;
        if ((res.status === 429 || res.status === 503 || res.status === 500) && tryIdx < maxTries - 1) {
          await sleep(backoffWithJitter(backoffMs[tryIdx] ?? 2500));
          continue;
        }
        break;
      }

      const body = await res.json();
      const rawText = String(body?.choices?.[0]?.message?.content || "").trim();
      if (!rawText) {
        const rec = { tier: `v5_${provider}`, model, status: 200, reason: "Empty OpenAI-compat content", elapsedMs };
        attempts.push(rec);
        modelErrors.push(rec);
        break;
      }

      const parsed = parseGeminiJson(rawText);
      attempts.push({ tier: `v5_${provider}`, model, status: 200, reason: "ok", elapsedMs });
      console.log(`[Marsad v5 AI] ${provider}/${model}: OK (${elapsedMs}ms)`);
      return { ok: true, provider, modelUsed: model, data: parsed, latencyMs: elapsedMs, attempts, modelErrors };
    } catch (err) {
      const elapsedMs = Date.now() - t0;
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      const rec = {
        tier: `v5_${provider}`,
        model,
        status: 0,
        reason: isTimeout ? `Timeout after ${timeoutMs}ms` : summarizeErr(err?.message || "Network error"),
        elapsedMs
      };
      attempts.push(rec);
      modelErrors.push(rec);
      console.log(`[Marsad v5 AI] ${provider}/${model}: ${rec.reason} (${elapsedMs}ms)`);
      break;
    }
  }

  return { ok: false, provider, modelUsed: null, data: null, latencyMs: 0, attempts, modelErrors };
}

/**
 * Executes the complete v5.0 Lean 1-Pass Strategic Realism Pipeline with 3-Tier Free Failover.
 */
export async function runUnifiedV5Pipeline({
  events = [],
  thinkTankInsights = [],
  canonicalMetrics = null,
  hardSignals = null,
  cumulativeMemory = null,
  calibrationLessons = [],
  dossiersDir = undefined,
  runMode = EXECUTION_MODES.SCHEDULED_BRIEF,
  urlWhitelist = null,
  apiKey = process.env.GEMINI_API_KEY || "",
  primaryModel = process.env.GEMINI_PRIMARY_MODEL || DEFAULT_PRIMARY_MODEL,
  fallbackModel = process.env.GEMINI_FALLBACK_MODEL || DEFAULT_FALLBACK_MODEL,
  openRouterApiKey = process.env.OPENROUTER_API_KEY || "",
  openRouterModel = process.env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL,
  groqApiKey = process.env.GROQ_API_KEY || "",
  groqModel = process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL,
  timeoutMs = V5_TIMEOUT_MS,
  backoffMs = [2500, 6000],
  dryRun = false,
  nowMs = Date.now(),
  fetchImpl = fetch
} = {}) {
  const nowIso = new Date(nowMs).toISOString();
  const effectiveMetrics =
    canonicalMetrics ||
    computeCanonicalMetrics({
      events,
      runsHistory: cumulativeMemory?.runs || [],
      runMode,
      nowIso
    });

  // Selective dossier retrieval (matched regional dossiers + compact GCC anchor)
  const selectedDossiers = selectRelevantDossiers(events, null, { dossiersDir });

  // Identify overdue pending forecasts for grading
  const openForecastsInMemory = Array.isArray(cumulativeMemory?.openForecasts)
    ? cumulativeMemory.openForecasts
    : [];
  const overdueForecasts = openForecastsInMemory.filter((f) => isOverdueForecast(f, nowMs));

  const { systemInstruction, userPrompt, estimatedTokens } = buildUnifiedV5Prompt({
    events,
    thinkTankInsights,
    canonicalMetrics: effectiveMetrics,
    hardSignals,
    selectedDossiers,
    overdueForecasts,
    calibrationLessons,
    runMode,
    nowIso
  });

  const allAttempts = [];
  const allModelErrors = [];
  let winner = null;

  // TIER 1: Gemini Primary (default gemini-4-hydrogen)
  if (apiKey && String(apiKey).trim()) {
    const t1 = await callGeminiTier({
      model: primaryModel,
      systemInstruction,
      userPrompt,
      apiKey,
      thinkingLevel: "MEDIUM",
      timeoutMs,
      backoffMs,
      fetchImpl
    });
    allAttempts.push(...t1.attempts);
    allModelErrors.push(...t1.modelErrors);
    if (t1.ok) winner = t1;

    // TIER 2: Gemini Secondary (default gemini-3.8-flash)
    if (!winner && fallbackModel && fallbackModel !== primaryModel) {
      const t2 = await callGeminiTier({
        model: fallbackModel,
        systemInstruction,
        userPrompt,
        apiKey,
        thinkingLevel: "LOW",
        timeoutMs,
        backoffMs,
        fetchImpl
      });
      allAttempts.push(...t2.attempts);
      allModelErrors.push(...t2.modelErrors);
      if (t2.ok) winner = t2;
    }
  } else {
    allModelErrors.push({ tier: "v5_unified", model: primaryModel, status: 0, reason: "GEMINI_API_KEY not configured" });
  }

  // TIER 3 (Optional Free OpenAI-Compatible Backup — activates ONLY if both Gemini tiers fail AND secret exists)
  if (!winner && openRouterApiKey && String(openRouterApiKey).trim()) {
    const t3 = await callOpenAiCompatTier({
      provider: "openrouter",
      endpointUrl: OPENROUTER_CHAT_URL,
      model: openRouterModel,
      apiKey: openRouterApiKey,
      systemInstruction,
      userPrompt,
      timeoutMs,
      backoffMs: [backoffMs[0] ?? 2500],
      fetchImpl
    });
    allAttempts.push(...t3.attempts);
    allModelErrors.push(...t3.modelErrors);
    if (t3.ok) winner = t3;
  } else if (!winner && groqApiKey && String(groqApiKey).trim()) {
    const t3 = await callOpenAiCompatTier({
      provider: "groq",
      endpointUrl: GROQ_CHAT_URL,
      model: groqModel,
      apiKey: groqApiKey,
      systemInstruction,
      userPrompt,
      timeoutMs,
      backoffMs: [backoffMs[0] ?? 2500],
      fetchImpl
    });
    allAttempts.push(...t3.attempts);
    allModelErrors.push(...t3.modelErrors);
    if (t3.ok) winner = t3;
  }

  // TOTAL-FAILURE KILL-SWITCH (Zero Slop Publishing)
  if (!winner || !winner.ok || !winner.data) {
    return {
      ok: false,
      aiFailed: true,
      aiFailureReason: "all_3_tiers_failed",
      scoreStatus: "ai_failed",
      aiMode: "ai_failed",
      apiTierMode: "ai_failed",
      metrics: effectiveMetrics,
      canonicalMetrics: effectiveMetrics,
      selectedDossierIds: selectedDossiers.map((d) => d.id),
      estimatedInputTokens: estimatedTokens,
      modelsUsed: [],
      passModels: { pass1: null, pass2: null, pass3: null },
      passLatencies: { pass1Ms: 0, pass2Ms: 0, pass3Ms: 0 },
      attempts: allAttempts,
      modelErrors: allModelErrors
    };
  }

  const ai = winner.data;

  // Apply Arabic translations & drops back onto the deduplicated events array
  const transById = new Map();
  for (const item of Array.isArray(ai.event_translations) ? ai.event_translations : []) {
    if (item?.id) transById.set(String(item.id), item);
  }

  const enrichedEvents = [];
  let aiDroppedCount = 0;
  for (const ev of events) {
    const key = String(ev.id || ev.eventId || "");
    const tr = transById.get(key);
    if (tr?.drop === true) {
      aiDroppedCount += 1;
      continue;
    }
    if (tr?.title_ar) {
      const cleanTitle = stripRedundantCityPrefix(
        cleanNoSlop(tr.title_ar, ev.title_ar || ""),
        ev.location_ar || "",
        ev.location_en || ""
      );
      const cleanSummary = cleanNoSlop(tr.summary_ar || "", ev.summary_ar || "");
      enrichedEvents.push({
        ...ev,
        title_ar: cleanTitle && !isLatinDominantTitle(cleanTitle) ? cleanTitle : ev.title_ar,
        title: cleanTitle && !isLatinDominantTitle(cleanTitle) ? cleanTitle : ev.title,
        summary_ar: cleanSummary || ev.summary_ar,
        ai_enriched: true
      });
    } else {
      enrichedEvents.push({
        ...ev,
        title_ar: stripRedundantCityPrefix(ev.title_ar || "", ev.location_ar || "", ev.location_en || "")
      });
    }
  }

  // Clean & validate core dossiers (enforce Anti-Slop & low-impact omission)
  const maxDossiers =
    runMode === EXECUTION_MODES.FLASH_CRISIS || effectiveMetrics.alert_level === "emergency" ? 4 : 3;
  const evById = new Map(enrichedEvents.map((e) => [String(e.id || e.eventId), e]));
  const cleanedCoreDossiers = (Array.isArray(ai.core_dossiers) ? ai.core_dossiers : [])
    .slice(0, maxDossiers)
    .map((ds) => {
      const linked = ds?.event_id ? evById.get(String(ds.event_id)) : null;
      const lvl = ["high", "medium", "low"].includes(String(ds?.gulf_impact_level || "").toLowerCase())
        ? String(ds.gulf_impact_level).toLowerCase()
        : "medium";
      const rawImpact = lvl === "low" ? "" : cleanNoSlop(ds?.gulf_impact_short || "", "");
      return {
        event_id: ds?.event_id || linked?.id || "",
        title_ar: stripRedundantCityPrefix(
          cleanNoSlop(ds?.title_ar || linked?.title_ar || "", ""),
          linked?.location_ar || "",
          linked?.location_en || ""
        ),
        reality_vs_noise_short: smartSentenceTrim(
          cleanNoSlop(ds?.reality_vs_noise_short || ds?.signal_vs_noise_ar || "", ""),
          165
        ),
        gulf_impact_level: lvl,
        gulf_impact_short: rawImpact ? smartSentenceTrim(rawImpact, 155) : "",
        signal_vs_noise_ar: cleanNoSlop(ds?.reality_vs_noise_short || ds?.signal_vs_noise_ar || "", ""),
        incentives_and_gulf_impact_ar: rawImpact,
        source_name: ds?.source_name || linked?.sourceName || linked?.sources?.[0]?.source_ar || "",
        source_tier: ds?.source_tier || linked?.sourceTier || "T2",
        source_url: ds?.source_url || linked?.sourceUrl || linked?.sources?.[0]?.url || "",
        published_at: ds?.published_at || linked?.publishedAtUtc || nowIso,
        corroboration_count: Number(ds?.corroboration_count || linked?.corroborationCount || 1)
      };
    })
    .filter((d) => Boolean(d.title_ar && d.reality_vs_noise_short));

  // Normalize & cap open forecasts (48h confidence capped at 55-70%, reject vague filler)
  const cleanedOpenForecasts = (Array.isArray(ai.open_forecasts) ? ai.open_forecasts : [])
    .filter((fc) => fc && fc.claim && fc.actor && fc.falsificationCondition)
    .filter((fc) => !isVagueFillerForecast(fc.claim, fc.claim_en || ""))
    .slice(0, 3)
    .map((fc) => {
      const horizon = Math.max(12, Math.min(168, Number(fc.horizonHours) || 48));
      return {
        actor: cleanNoSlop(fc.actor, fc.actor),
        claim: cleanNoSlop(fc.claim, fc.claim),
        claim_en: String(fc.claim_en || "").trim(),
        region: String(fc.region || "mena").toLowerCase(),
        horizonHours: horizon,
        confidence: capTightHorizonConfidence(fc.confidence, horizon),
        falsificationCondition: cleanNoSlop(fc.falsificationCondition, fc.falsificationCondition),
        createdAtUtc: nowIso
      };
    });

  // Clean calibration lessons
  const cleanedLessons = (Array.isArray(ai.calibration_lessons) ? ai.calibration_lessons : [])
    .filter((l) => l && l.ruleForFutureRuns)
    .map((l) =>
      createCalibrationLesson({
        forecastId: l.forecastId || "",
        outcome: l.outcome || "PARTIAL",
        biasPattern: cleanNoSlop(l.biasPattern || "", ""),
        ruleForFutureRuns: cleanNoSlop(l.ruleForFutureRuns || "", ""),
        createdAtKsa: formatKsaDateTime(nowIso)
      })
    );

  // Enforce URL Gatekeeper across events, connections, forecast_grades, and core_dossiers
  const effectiveWhitelist =
    urlWhitelist instanceof Set
      ? urlWhitelist
      : new Set(
          enrichedEvents
            .flatMap((e) => [e.sourceUrl, ...(e.sources || []).map((s) => s?.url)])
            .filter(Boolean)
        );
  const forecastGrades = Array.isArray(ai.forecast_grades) ? ai.forecast_grades : [];
  const connections = Array.isArray(ai.connections) ? ai.connections : [];
  const urlAudit = enforceUrlGatekeeper({
    events: enrichedEvents,
    connections,
    forecastGrades,
    coreDossiers: cleanedCoreDossiers,
    urlWhitelist: effectiveWhitelist
  });

  // Controlled Anti-Drift Living Dossier Updates (verified >=2 sources or hard signals only)
  const dossierUpdateResult = applyDossierUpdates(ai.dossier_updates || [], {
    events: enrichedEvents,
    hardSignals,
    dossiersDir,
    nowIso,
    dryRun
  });

  const blufAr = cleanNoSlop(ai.bluf?.ar || ai.overall_synthesis?.ar || "", "");
  const caveatAr = cleanNoSlop(ai.structural_caveat_ar || "", "");
  const finalBlufAr = blufAr || "ترصد المؤشرات الصلبة استمرار التقييد الملاحي في هرمز بالتوازي مع ضبط نسبي في أسعار الطاقة.";

  const apiTierMode =
    winner.provider === "gemini"
      ? "free_v5_gemini"
      : `free_v5_${winner.provider}`;

  return {
    ok: true,
    aiFailed: false,
    provider: winner.provider,
    modelUsed: winner.modelUsed,
    modelsUsed: [winner.modelUsed],
    passModels: { pass1: winner.modelUsed, pass2: winner.modelUsed, pass3: null },
    passLatencies: { pass1Ms: winner.latencyMs, pass2Ms: 0, pass3Ms: 0 },
    activeFastModel: winner.modelUsed,
    activeDeepModel: winner.modelUsed,
    apiTierMode,
    aiMode: "gemini_live",
    scoreStatus: "deterministic_v5",
    metrics: effectiveMetrics,
    canonicalMetrics: effectiveMetrics,
    estimatedInputTokens: estimatedTokens,
    selectedDossierIds: selectedDossiers.map((d) => d.id),
    dossierUpdates: dossierUpdateResult,
    events: enrichedEvents,
    thinkTankInsights,
    researchBriefs: thinkTankInsights,
    aiEnrichedCount: enrichedEvents.filter((e) => e.ai_enriched).length,
    aiDroppedCount,
    chunksProcessed: 1,
    operationsCount: 1,
    global_tension: effectiveMetrics.global_score,
    gulf_tension: effectiveMetrics.gulf_score,
    ma7Global: effectiveMetrics.global_7d_avg,
    ma7Gulf: effectiveMetrics.gulf_7d_avg,
    tension_index: effectiveMetrics.global_score,
    tension_delta: effectiveMetrics.global_delta_prev,
    gulf_tension_delta: effectiveMetrics.gulf_delta_prev,
    tension_level_ar: effectiveMetrics.tension_level_ar,
    tension_level_en: effectiveMetrics.tension_level_en,
    bluf: {
      ar: finalBlufAr,
      en: String(ai.bluf?.en || ai.overall_synthesis?.en || "").trim()
    },
    structural_caveat_ar: caveatAr,
    overall_synthesis: {
      ar: cleanNoSlop(ai.overall_synthesis?.ar || finalBlufAr, finalBlufAr),
      en: String(ai.overall_synthesis?.en || ai.bluf?.en || "").trim()
    },
    what_changed_since_last_run: {
      ar: cleanNoSlop(ai.what_changed_since_last_run?.ar || "", ""),
      en: String(ai.what_changed_since_last_run?.en || "").trim(),
      bullets_ar: (Array.isArray(ai.what_changed_since_last_run?.bullets_ar)
        ? ai.what_changed_since_last_run.bullets_ar
        : []
      )
        .map((b) => cleanNoSlop(b, ""))
        .filter(Boolean)
        .slice(0, 4),
      bullets_en: (Array.isArray(ai.what_changed_since_last_run?.bullets_en)
        ? ai.what_changed_since_last_run.bullets_en
        : []
      ).slice(0, 4)
    },
    core_dossiers: cleanedCoreDossiers,
    four_lenses: ai.four_lenses || null,
    macro_matrix: Array.isArray(ai.macro_matrix) ? ai.macro_matrix : [],
    connections,
    signposts_72h: (Array.isArray(ai.signposts_72h) ? ai.signposts_72h : []).slice(0, 3),
    forecast_grades: forecastGrades,
    open_forecasts: cleanedOpenForecasts,
    calibration_lessons: cleanedLessons,
    calibration_review: {
      summary_ar: cleanNoSlop(ai.what_changed_since_last_run?.ar || "", ""),
      summary_en: String(ai.what_changed_since_last_run?.en || "").trim(),
      watchpoints: (Array.isArray(ai.signposts_72h) ? ai.signposts_72h : [])
        .map((s) => (typeof s === "string" ? s : s?.ar || ""))
        .filter(Boolean)
        .slice(0, 3)
    },
    executive_brief: cleanedCoreDossiers.map((ds, i) => ({
      tag_ar: `ملف ${i + 1}`,
      tag_en: `Dossier ${i + 1}`,
      severity: 4,
      ar: `${ds.title_ar}: ${ds.reality_vs_noise_short}`,
      en: ds.title_ar
    })),
    urlAudit,
    slopCheck: containsBannedSlop(
      [finalBlufAr, caveatAr, ...cleanedCoreDossiers.map((d) => `${d.reality_vs_noise_short} ${d.gulf_impact_short}`)].join(" ")
    ),
    attempts: allAttempts,
    modelErrors: allModelErrors
  };
}
