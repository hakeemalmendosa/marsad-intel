/**
 * Marsad Intel v5.0.1 — High-IQ Resilience Engine, Smart Prompt Compression & Analytical Quality Gate
 *
 * - Smart Prompt Compression: Top 22 ranked events (tabular, HTML/URL-stripped, <=140c snippets)
 *   + top 2 regional dossiers + <=120-word GCC summary -> ~5,000–6,500 input tokens (<=7,000 target, 8,000 ceiling)
 * - High-IQ-Only Failover Ladder (strictly NO flash-lite / tiny toy models / openrouter/free):
 *     Tier 1: GEMINI_PRIMARY_MODEL || 'gemini-4-hydrogen' (115s timeout)
 *     Tier 2: GEMINI_FALLBACK_MODELS -> ['gemini-3.8-flash', 'gemini-3.6-flash'] (115s timeout)
 *     Tier 3 (OpenRouter Free High-IQ Rotation when OPENROUTER_API_KEY is set, 90s timeout):
 *       1. z-ai/glm-5.3:free
 *       2. nvidia/nemotron-3-ultra-550b-a55b:free
 *       3. prime-intellect/intellect-4:free
 *       4. google/gemma-4-31b-it:free
 *       5. nvidia/nemotron-3.5-super-vl:free
 *     Tier 3b (Optional Groq when GROQ_API_KEY is set): qwen/qwen3.8-27b (90s timeout)
 * - Fail-Fast on Daily Quota / Upstream 429 (0 retries), max 1 short retry (4s) on transient 503
 * - Post-Generation Analytical Quality Gate: rejects slop/Latin titles/generic filler and advances ladder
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
  countWords,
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

export const DEFAULT_GEMINI_FALLBACK_MODELS = Object.freeze([
  "gemini-3.8-flash",
  "gemini-3.6-flash"
]);

export const DEFAULT_OPENROUTER_MODELS = Object.freeze([
  "z-ai/glm-5.3:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "prime-intellect/intellect-4:free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3.5-super-vl:free"
]);

export const DEFAULT_OPENROUTER_MODEL = process.env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODELS[0];
export const DEFAULT_GROQ_MODEL = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";

export const MAX_V5_INPUT_EVENTS = 22;
export const TARGET_V5_INPUT_TOKENS = 7000;
export const MAX_V5_INPUT_TOKENS = 8000;
export const V5_MAX_OUTPUT_TOKENS = 8192;
export const V5_GEMINI_TIMEOUT_MS = 115000;
export const V5_OPENROUTER_TIMEOUT_MS = 90000;
export const V5_TIMEOUT_MS = V5_GEMINI_TIMEOUT_MS;
export const V5_MAX_TOTAL_AI_BUDGET_MS = 330000; // 5.5 minutes ceiling well inside 12m CI job

const WEAK_OR_DISALLOWED_MODEL_RE =
  /flash-lite|gemini-2\.|gemini-1\.|gemini-4-argon|\b(1\.7b|2b|3b|4b|7b|8b|9b)\b|^openrouter\/free$/i;

const FAIL_FAST_429_RE =
  /exceeded\s+your\s+current\s+quota|RESOURCE_EXHAUSTED|daily\s+limit|temporarily\s+rate-?limited\s+upstream|rate\s*limit\s*exceeded|quota\s+exceeded/i;

const CONCRETE_REALISM_ANCHOR_RE =
  /برنت|WTI|هرمز|باب\s*المندب|البحر\s*الأحمر|AIS|UKMTO|التأمين|عبور|ناقلة|ناقلات|\$\d+|\d+%|32x|الرياض|واشنطن|طهران|تل\s*أبيب|بكين|موسكو|بيروت|صنعاء|الجبيل|أرامكو|أوبك|الحوثي|حزب\s*الله|إيران|إسرائيل|السعودية|الخليج|ردع|تحوط|سلاسل\s*الإمداد|حصار|تخصيب|مضيق/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffWithJitter(baseMs) {
  const b = Math.max(0, Number(baseMs) || 0);
  if (b === 0) return 0;
  return Math.round(b * (0.85 + Math.random() * 0.3));
}

function summarizeErr(text) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, 180);
}

function stripHtmlAndNoise(text = "") {
  return String(text || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:amp|quot|nbsp|lt|gt|#39|#x27);/gi, " ")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\|/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateWords(text = "", maxWords = 120) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  return `${words.slice(0, maxWords).join(" ")}…`;
}

export function isWeakOrDisallowedModel(modelId = "") {
  const clean = String(modelId || "").trim();
  if (!clean) return true;
  return WEAK_OR_DISALLOWED_MODEL_RE.test(clean);
}

export function parseHighIqModelList(csvEnv, singleEnv, defaults = [], { exclude = [] } = {}) {
  const excludeSet = new Set(exclude.map((m) => String(m || "").trim().toLowerCase()).filter(Boolean));
  const seen = new Set();
  const list = [];

  const pushIfValid = (raw) => {
    const clean = String(raw || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key) || excludeSet.has(key) || isWeakOrDisallowedModel(clean)) return;
    seen.add(key);
    list.push(clean);
  };

  if (csvEnv && String(csvEnv).trim()) {
    for (const part of String(csvEnv).split(",")) pushIfValid(part);
  }
  if (singleEnv && String(singleEnv).trim()) {
    pushIfValid(singleEnv);
  }
  for (const def of defaults) {
    pushIfValid(def);
  }
  return list;
}

export function isFailFast429(status, errText = "") {
  if (Number(status) !== 429) return false;
  return FAIL_FAST_429_RE.test(String(errText || ""));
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

function tierRank(tier) {
  const t = String(tier || "T2").toUpperCase().trim();
  if (t === "T1") return 3;
  if (t === "T2") return 2;
  return 1;
}

/**
 * Deterministic v5.0.1 event priority ranker before prompt compression:
 * 1. Verified Gulf kinetic impact
 * 2. Corroboration count (desc)
 * 3. Source tier (T1 > T2 > T3)
 * 4. Severity (desc)
 */
export function rankHighSignalEvents(events = [], limit = MAX_V5_INPUT_EVENTS) {
  return [...(events || [])]
    .sort((a, b) => {
      const aGulfKin = a?.is_gulf_impact && a?.is_kinetic ? 1 : 0;
      const bGulfKin = b?.is_gulf_impact && b?.is_kinetic ? 1 : 0;
      if (bGulfKin !== aGulfKin) return bGulfKin - aGulfKin;

      const aGulf = a?.is_gulf_impact || a?.region === "mena" ? 1 : 0;
      const bGulf = b?.is_gulf_impact || b?.region === "mena" ? 1 : 0;

      const aCorr = Number(a?.corroborationCount ?? a?.source_count ?? 1) || 1;
      const bCorr = Number(b?.corroborationCount ?? b?.source_count ?? 1) || 1;
      if (bCorr !== aCorr) return bCorr - aCorr;

      const aTier = tierRank(a?.sourceTier);
      const bTier = tierRank(b?.sourceTier);
      if (bTier !== aTier) return bTier - aTier;

      const aSev = Number(a?.severity) || 2;
      const bSev = Number(b?.severity) || 2;
      if (bSev !== aSev) return bSev - aSev;

      return bGulf - aGulf;
    })
    .slice(0, limit);
}

/**
 * Compact Dossier Injector (v5.0.1):
 * Injects ONLY the top 2 most relevant regional dossiers + a compact <=120-word GCC anchor.
 */
function formatCompactDossiersForV5(selectedDossiers = []) {
  if (!Array.isArray(selectedDossiers) || !selectedDossiers.length) {
    return "DOSSIERS: None matched.";
  }
  const gcc = selectedDossiers.find((d) => d.id === "gcc-power-balance") || null;
  const topRegional = selectedDossiers
    .filter((d) => d.id !== "gcc-power-balance")
    .slice(0, 2);

  const blocks = topRegional.map((d) => {
    const lastShifts = (d.verified_log || [])
      .slice(-2)
      .map((l) => `[${l.date}] ${String(l.shift_ar || l.shift || "").slice(0, 120)}`)
      .join(" ; ");
    const redLine = (d.red_lines || []).slice(0, 2).join(" | ");
    return [
      `[${d.id}|${d.last_updated}] ${truncateWords(d.structural_baseline, 85)}`,
      redLine ? `RedLines: ${truncateWords(redLine, 35)}` : "",
      lastShifts ? `Shifts: ${lastShifts}` : ""
    ]
      .filter(Boolean)
      .join("\n");
  });

  if (gcc) {
    const gccCombined = [
      gcc.structural_baseline,
      (gcc.red_lines || [])[0] || "",
      (gcc.verified_log || []).slice(-1).map((l) => l.shift_ar || l.shift || "").join(" ")
    ]
      .filter(Boolean)
      .join(" ");
    const gccCompact = truncateWords(gccCombined, 115);
    blocks.push(`[gcc-power-balance|${gcc.last_updated}] ${gccCompact}`);
  }

  return `LIVING REGIONAL DOSSIERS (top ${topRegional.length} + compact GCC <=120w):\n${blocks.join("\n")}`;
}

/**
 * Post-Generation Analytical Quality Gate (v5.0.1):
 * Rejects malformed schemas, Latin-heavy titles (>20%), banned slop, or generic unanchored filler
 * so the engine advances to the next strong model instead of publishing subpar analysis.
 */
export function validateAnalyticalQuality(parsed, events = []) {
  const reasons = [];
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reasons: ["invalid_json_object"] };
  }

  const blufAr = String(parsed.bluf?.ar || "").trim();
  const synthAr = String(parsed.overall_synthesis?.ar || "").trim();
  const coreDossiers = Array.isArray(parsed.core_dossiers) ? parsed.core_dossiers : [];

  if (blufAr.length < 24) {
    reasons.push("missing_or_short_bluf_ar");
  }
  if (!coreDossiers.length) {
    reasons.push("missing_core_dossiers");
  }

  // Check banned boilerplate slop across core executive fields
  const execText = [
    blufAr,
    synthAr,
    ...coreDossiers.map((d) => `${d?.title_ar || ""} ${d?.reality_vs_noise_short || ""} ${d?.gulf_impact_short || ""}`)
  ].join(" ");
  const slopCheck = containsBannedSlop(execText);
  if (slopCheck.hasSlop) {
    reasons.push(`banned_slop:${slopCheck.matches[0]}`);
  }

  // 100% Arabic Top-5 titles enforcement (<= 20% Latin characters)
  const translatedTop5 = (Array.isArray(parsed.event_translations) ? parsed.event_translations : [])
    .filter((t) => t && t.drop !== true && t.title_ar)
    .slice(0, 5);
  const titlesToCheck = [
    ...coreDossiers.map((d) => String(d?.title_ar || "").trim()).filter(Boolean),
    ...translatedTop5.map((t) => String(t?.title_ar || "").trim()).filter(Boolean)
  ];
  const latinTitle = titlesToCheck.find((title) => isLatinDominantTitle(title));
  if (latinTitle) {
    reasons.push(`latin_dominant_title:${latinTitle.slice(0, 40)}`);
  }

  // Must cite >= 1 concrete Hard Signal OR specific actor/mechanism (reject generic filler)
  if (!CONCRETE_REALISM_ANCHOR_RE.test(execText)) {
    reasons.push("missing_hard_signal_or_actor_anchor");
  }

  // Verify core dossiers actually have substantive reality_vs_noise_short
  const validDossiersCount = coreDossiers.filter(
    (d) => String(d?.title_ar || "").trim().length >= 6 && String(d?.reality_vs_noise_short || "").trim().length >= 16
  ).length;
  if (coreDossiers.length > 0 && validDossiersCount === 0) {
    reasons.push("empty_core_dossier_content");
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * Builds the compressed v5.0.1 user prompt (<= 7,000 target tokens, 8,000 hard ceiling):
 * - Locked Canonical Metrics (Zero AI Math)
 * - Compact Hard Signals Telemetry (~95 tokens)
 * - Top 2 matched regional dossiers + compact <=120-word GCC summary
 * - Top 22 ranked events in compact pipe-delimited tabular format (no redundant URLs/HTML)
 * - Top 4 Think-Tank titles + Overdue Pending Forecasts + Top 4 Calibration Rules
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
  const rankedEvents = rankHighSignalEvents(events, MAX_V5_INPUT_EVENTS);
  const eventLines = rankedEvents.map((ev, idx) => {
    const id = ev.id || ev.eventId || `evt-${idx + 1}`;
    const sev = `S${Number(ev.severity) || 3}`;
    const tier = ev.sourceTier || "T2";
    const corr = `c${Number(ev.corroborationCount ?? ev.source_count ?? 1) || 1}`;
    const loc = stripHtmlAndNoise(ev.location_display_ar || ev.location_ar || ev.location_en || "دولي").slice(0, 26);
    const flags = `${ev.is_gulf_impact ? "GULF" : ev.region || "glob"}${ev.is_opinion ? "/OP" : ""}`;
    const src = stripHtmlAndNoise(ev.sourceName || ev.sources?.[0]?.source_en || "Src").slice(0, 22);
    const title = stripHtmlAndNoise(ev.title_en || ev.title_ar || ev.title || "").slice(0, 115);
    const snip = stripHtmlAndNoise(ev.snippet || ev.summary_en || "").slice(0, 125);
    return `${id}|${sev}|${tier}|${corr}|${loc}|${flags}|${src}|${title}|${snip}`;
  });

  const compactTT = (thinkTankInsights || [])
    .slice(0, 4)
    .map((tt) => `${stripHtmlAndNoise(tt.center_en || tt.center_ar || "Center").slice(0, 24)}: ${stripHtmlAndNoise(tt.title_en || tt.title_ar || "").slice(0, 95)}`)
    .join("\n");

  const compactOverdue = (overdueForecasts || [])
    .slice(0, 5)
    .map((f) => `${f.forecastId}|${f.horizonHours}h|${stripHtmlAndNoise(f.claim || "").slice(0, 110)}`)
    .join("\n");

  const compactLessons = (calibrationLessons || [])
    .slice(-4)
    .map((l) => stripHtmlAndNoise(l.ruleForFutureRuns || "").slice(0, 115))
    .filter(Boolean);

  const maxDossiers = runMode === EXECUTION_MODES.FLASH_CRISIS || canonicalMetrics?.alert_level === "emergency" ? 4 : 3;
  const cm = canonicalMetrics || {};
  const metricsLine = `verified=${cm.verified_count ?? rankedEvents.length}|crit=${cm.critical_count ?? 0}|high=${cm.high_count ?? 0}|gulf=${cm.gulf_score ?? 65}(7d=${cm.gulf_7d_avg ?? 65},d=${cm.gulf_delta_7d ?? 0})|global=${cm.global_score ?? 65}(7d=${cm.global_7d_avg ?? 65},d=${cm.global_delta_7d ?? 0})|alert=${cm.alert_level ?? "periodic"}`;

  const userPrompt = [
    `CTX: mode=${runMode} | timeKsa="${formatKsaDateTime(nowIso)}" | maxCoreDossiers=${maxDossiers}`,
    `LOCKED METRICS (READ-ONLY, NEVER ALTER): ${metricsLine}`,
    formatHardSignalsForPrompt(hardSignals),
    formatCompactDossiersForV5(selectedDossiers),
    compactLessons.length ? `CALIBRATION RULES:\n- ${compactLessons.join("\n- ")}` : "",
    compactOverdue ? `OVERDUE FORECASTS TO GRADE (id|h|claim):\n${compactOverdue}` : "",
    compactTT ? `THINK-TANKS:\n${compactTT}` : "",
    `EVENTS (${eventLines.length}, fmt: id|sev|tier|corr|loc|scope|src|title|snip):`,
    eventLines.join("\n"),
    `RETURN STRICT JSON ONLY (pure MSA Arabic for *_ar; NO city prefix before titles; complete sentences; cite Hard Signals/actors; reference events by exact event_id):
{"event_translations":[{"id":"evt-1","title_ar":"...","summary_ar":"<=20w","drop":false}],"bluf":{"ar":"2 crisp sentences <=40w citing hard signal + caveat","en":"2 sentences"},"structural_caveat_ar":"حدّ التقييم: 1 sentence","overall_synthesis":{"ar":"3 realist sentences","en":"3 sentences"},"what_changed_since_last_run":{"ar":"1-2 sentences","en":"1-2 sentences","bullets_ar":["...","..."],"bullets_en":["...","..."]},"core_dossiers":[{"event_id":"evt-1","title_ar":"short title","reality_vs_noise_short":"<=22w testing media vs hard signals","gulf_impact_level":"high|medium|low","gulf_impact_short":"specific Gulf channel or empty if low"}],"four_lenses":{"economic":{"risk_level":"critical|high|elevated|moderate","headline_ar":"...","analysis_ar":"2 sentences with numbers","headline_en":"...","analysis_en":"..."},"military_strategic":{"risk_level":"...","headline_ar":"...","analysis_ar":"...","headline_en":"...","analysis_en":"..."},"social":{"risk_level":"...","headline_ar":"...","analysis_ar":"...","headline_en":"...","analysis_en":"..."},"diplomatic_political":{"risk_level":"...","headline_ar":"...","analysis_ar":"...","headline_en":"...","analysis_en":"..."}},"macro_matrix":[{"sector_id":"oil_energy|shipping|gold|markets|gulf","name_ar":"...","name_en":"...","direction":"up|down|volatile|neutral","rationale_ar":"...","rationale_en":"..."}],"connections":[],"signposts_72h":[{"ar":"measurable 72h signpost","en":"..."}],"forecast_grades":[{"forecastId":"fc-...","status":"VERIFIED|PARTIAL|REFUTED","evidence_event_id":"evt-1"}],"open_forecasts":[{"actor":"...","claim":"binary falsifiable 48h call","claim_en":"...","region":"mena","horizonHours":48,"confidence":65,"falsificationCondition":"..."}],"calibration_lessons":[{"forecastId":"fc-...","outcome":"VERIFIED|PARTIAL|REFUTED","biasPattern":"...","ruleForFutureRuns":"..."}],"dossier_updates":[{"dossier_id":"iran-hormuz|yemen-redsea|levant-axis|gcc-power-balance","shift_ar":"corroborated structural shift <=30w","event_id":"evt-1","evidence_type":"corroborated_media|hard_signal"}]}`
  ]
    .filter(Boolean)
    .join("\n\n");

  const systemInstruction = buildDoctrineSystemPrompt().replace(/\n{3,}/g, "\n\n").trim();
  const estimatedTokens = estimatePromptTokens(`${systemInstruction}\n${userPrompt}`);

  return {
    systemInstruction,
    userPrompt,
    estimatedTokens,
    selectedEventCount: rankedEvents.length,
    selectedDossierIds: selectedDossiers
      .filter((d) => d.id !== "gcc-power-balance")
      .slice(0, 2)
      .map((d) => d.id)
      .concat(selectedDossiers.some((d) => d.id === "gcc-power-balance") ? ["gcc-power-balance"] : [])
  };
}

async function callGeminiTier({
  model,
  systemInstruction,
  userPrompt,
  apiKey,
  thinkingLevel = "LOW",
  timeoutMs = V5_GEMINI_TIMEOUT_MS,
  maxOutputTokens = V5_MAX_OUTPUT_TOKENS,
  backoffMs = [4000],
  fetchImpl = fetch
}) {
  assertValidGeminiModel(model);
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  // Max 2 attempts total (1 initial + max 1 short retry on transient 503; 0 retries on fail-fast 429)
  const maxTries = 2;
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
        const failFast = isFailFast429(res.status, errText);
        const rec = {
          tier: "v5_gemini",
          model,
          status: res.status,
          reason: `${failFast ? "[FAIL-FAST 429] " : ""}HTTP ${res.status}: ${errText}`,
          elapsedMs
        };
        attempts.push(rec);
        modelErrors.push(rec);
        console.log(`[Marsad v5.0.1 AI] ${model} (try ${tryIdx + 1}/${maxTries}): ${rec.reason} (${elapsedMs}ms)`);
        if (failFast || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 400) {
          break;
        }
        if ((res.status === 503 || res.status === 500 || res.status === 429) && tryIdx < maxTries - 1) {
          await sleep(backoffWithJitter(backoffMs[0] ?? 4000));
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
        const rec = { tier: "v5_gemini", model, status: 200, reason: "Empty candidate content", elapsedMs };
        attempts.push(rec);
        modelErrors.push(rec);
        break;
      }

      const parsed = parseGeminiJson(rawText);
      attempts.push({ tier: "v5_gemini", model, status: 200, reason: "ok", elapsedMs });
      console.log(`[Marsad v5.0.1 AI] ${model}: OK (${elapsedMs}ms)`);
      return { ok: true, provider: "gemini", modelUsed: model, data: parsed, latencyMs: elapsedMs, attempts, modelErrors };
    } catch (err) {
      const elapsedMs = Date.now() - t0;
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      const rec = {
        tier: "v5_gemini",
        model,
        status: 0,
        reason: isTimeout ? `Timeout after ${timeoutMs}ms` : summarizeErr(err?.message || "Network error"),
        elapsedMs
      };
      attempts.push(rec);
      modelErrors.push(rec);
      console.log(`[Marsad v5.0.1 AI] ${model} (try ${tryIdx + 1}/${maxTries}): ${rec.reason} (${elapsedMs}ms)`);
      if (isTimeout) break;
      if (tryIdx < maxTries - 1) {
        await sleep(backoffWithJitter(backoffMs[0] ?? 4000));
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
  timeoutMs = V5_OPENROUTER_TIMEOUT_MS,
  maxOutputTokens = V5_MAX_OUTPUT_TOKENS,
  backoffMs = [4000],
  fetchImpl = fetch
}) {
  const maxTries = 2;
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
        headers["X-Title"] = "Marsad Intel v5.0.1";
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
        const failFast = isFailFast429(res.status, errText);
        const rec = {
          tier: `v5_${provider}`,
          model,
          status: res.status,
          reason: `${failFast ? "[FAIL-FAST 429] " : ""}HTTP ${res.status}: ${errText}`,
          elapsedMs
        };
        attempts.push(rec);
        modelErrors.push(rec);
        console.log(`[Marsad v5.0.1 AI] ${provider}/${model} (try ${tryIdx + 1}/${maxTries}): ${rec.reason} (${elapsedMs}ms)`);
        if (failFast || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 400) {
          break;
        }
        if ((res.status === 503 || res.status === 500) && tryIdx < maxTries - 1) {
          await sleep(backoffWithJitter(backoffMs[0] ?? 4000));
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
      console.log(`[Marsad v5.0.1 AI] ${provider}/${model}: OK (${elapsedMs}ms)`);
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
      console.log(`[Marsad v5.0.1 AI] ${provider}/${model}: ${rec.reason} (${elapsedMs}ms)`);
      break;
    }
  }

  return { ok: false, provider, modelUsed: null, data: null, latencyMs: 0, attempts, modelErrors };
}

/**
 * Executes the complete v5.0.1 High-IQ Resilience Pipeline:
 * - Compressed <=7,000-token prompt
 * - Sequential high-IQ ladder (Gemini Primary -> Gemini Backups -> OpenRouter 5-Model Frontier Rotation -> Groq)
 * - Fail-fast 429 + 115s/90s timeouts + 5.5m total AI phase budget cap
 * - Post-generation Analytical Quality Gate before accepting any model output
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
  fallbackModels = process.env.GEMINI_FALLBACK_MODELS || "",
  openRouterApiKey = process.env.OPENROUTER_API_KEY || "",
  openRouterModel = process.env.OPENROUTER_MODEL || "",
  openRouterModels = process.env.OPENROUTER_MODELS || "",
  groqApiKey = process.env.GROQ_API_KEY || "",
  groqModel = process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL,
  geminiTimeoutMs = V5_GEMINI_TIMEOUT_MS,
  openRouterTimeoutMs = V5_OPENROUTER_TIMEOUT_MS,
  timeoutMs = null,
  maxTotalBudgetMs = V5_MAX_TOTAL_AI_BUDGET_MS,
  backoffMs = [4000],
  dryRun = false,
  nowMs = Date.now(),
  fetchImpl = fetch
} = {}) {
  const aiPhaseStartMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const effectiveGeminiTimeout = Number(timeoutMs) || geminiTimeoutMs;
  const effectiveOpenRouterTimeout = Number(timeoutMs) || openRouterTimeoutMs;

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

  const { systemInstruction, userPrompt, estimatedTokens, selectedEventCount } = buildUnifiedV5Prompt({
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

  console.log(
    `[Marsad v5.0.1 Prompt] compressed=${estimatedTokens} tokens (target<=${TARGET_V5_INPUT_TOKENS}, ceiling=${MAX_V5_INPUT_TOKENS}) | events=${selectedEventCount}/${events.length}`
  );

  // Build strict High-IQ-Only failover queues (filtering out weak/toy models & openrouter/free)
  const cleanPrimary = isWeakOrDisallowedModel(primaryModel) ? DEFAULT_PRIMARY_MODEL : String(primaryModel).trim();
  const geminiQueue = [
    cleanPrimary,
    ...parseHighIqModelList(fallbackModels, fallbackModel, DEFAULT_GEMINI_FALLBACK_MODELS, {
      exclude: [cleanPrimary]
    })
  ];
  const openRouterQueue = parseHighIqModelList(openRouterModels, openRouterModel, DEFAULT_OPENROUTER_MODELS);

  const allAttempts = [];
  const allModelErrors = [];
  let winner = null;
  let budgetExhausted = false;

  const hasBudgetRemaining = () => Date.now() - aiPhaseStartMs < maxTotalBudgetMs;

  const tryAcceptCandidate = (res, tierTag) => {
    allAttempts.push(...res.attempts);
    allModelErrors.push(...res.modelErrors);
    if (!res.ok || !res.data) return false;

    const quality = validateAnalyticalQuality(res.data, events);
    if (!quality.ok) {
      const qRec = {
        tier: tierTag,
        model: res.modelUsed,
        status: 200,
        reason: `quality_rejected:${quality.reasons.join(",")}`,
        elapsedMs: res.latencyMs
      };
      allAttempts.push(qRec);
      allModelErrors.push(qRec);
      console.log(`[Marsad v5.0.1 Quality Gate] REJECTED ${res.provider}/${res.modelUsed}: ${quality.reasons.join(", ")} -> advancing ladder`);
      return false;
    }

    winner = res;
    return true;
  };

  // TIER 1 & TIER 2: Gemini Frontier Primary + Strong Gemini Backups
  if (apiKey && String(apiKey).trim()) {
    for (const gemModel of geminiQueue) {
      if (!hasBudgetRemaining()) {
        budgetExhausted = true;
        break;
      }
      const res = await callGeminiTier({
        model: gemModel,
        systemInstruction,
        userPrompt,
        apiKey,
        thinkingLevel: "LOW",
        timeoutMs: effectiveGeminiTimeout,
        backoffMs,
        fetchImpl
      });
      if (tryAcceptCandidate(res, "v5_gemini")) break;
    }
  } else {
    allModelErrors.push({ tier: "v5_gemini", model: cleanPrimary, status: 0, reason: "GEMINI_API_KEY not configured" });
  }

  // TIER 3: OpenRouter High-IQ Free Rotation (5-model frontier ladder)
  if (!winner && !budgetExhausted && openRouterApiKey && String(openRouterApiKey).trim()) {
    for (const orModel of openRouterQueue) {
      if (!hasBudgetRemaining()) {
        budgetExhausted = true;
        break;
      }
      const res = await callOpenAiCompatTier({
        provider: "openrouter",
        endpointUrl: OPENROUTER_CHAT_URL,
        model: orModel,
        apiKey: openRouterApiKey,
        systemInstruction,
        userPrompt,
        timeoutMs: effectiveOpenRouterTimeout,
        backoffMs,
        fetchImpl
      });
      if (tryAcceptCandidate(res, "v5_openrouter")) break;
    }
  }

  // TIER 3b: Optional Groq High-IQ Backup (ONLY if secret configured)
  if (!winner && !budgetExhausted && groqApiKey && String(groqApiKey).trim() && !isWeakOrDisallowedModel(groqModel)) {
    if (hasBudgetRemaining()) {
      const res = await callOpenAiCompatTier({
        provider: "groq",
        endpointUrl: GROQ_CHAT_URL,
        model: groqModel,
        apiKey: groqApiKey,
        systemInstruction,
        userPrompt,
        timeoutMs: effectiveOpenRouterTimeout,
        backoffMs,
        fetchImpl
      });
      tryAcceptCandidate(res, "v5_groq");
    } else {
      budgetExhausted = true;
    }
  }

  // TOTAL-FAILURE KILL-SWITCH (Zero Slop Publishing)
  if (!winner || !winner.ok || !winner.data) {
    if (budgetExhausted) {
      allModelErrors.push({
        tier: "v5_budget",
        model: "phase_guard",
        status: 0,
        reason: `AI phase budget cap (${Math.round(maxTotalBudgetMs / 1000)}s) reached`
      });
    }
    return {
      ok: false,
      aiFailed: true,
      aiFailureReason: budgetExhausted ? "ai_phase_budget_exceeded" : "all_high_iq_tiers_failed",
      scoreStatus: "ai_failed",
      aiMode: "ai_failed",
      apiTierMode: "ai_failed",
      metrics: effectiveMetrics,
      canonicalMetrics: effectiveMetrics,
      selectedDossierIds: selectedDossiers.map((d) => d.id),
      estimatedInputTokens: estimatedTokens,
      geminiQueue,
      openRouterQueue,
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
        source_name: linked?.sourceName || ds?.source_name || linked?.sources?.[0]?.source_ar || "",
        source_tier: linked?.sourceTier || ds?.source_tier || "T2",
        source_url: linked?.sourceUrl || linked?.sources?.[0]?.url || ds?.source_url || "",
        published_at: linked?.publishedAtUtc || ds?.published_at || nowIso,
        corroboration_count: Number(linked?.corroborationCount || ds?.corroboration_count || 1)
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
  const forecastGrades = (Array.isArray(ai.forecast_grades) ? ai.forecast_grades : []).map((g) => {
    if (!g || typeof g !== "object") return g;
    const linkedEv = g.evidence_event_id ? evById.get(String(g.evidence_event_id)) : null;
    return {
      ...g,
      evidenceUrl: g.evidenceUrl || linkedEv?.sourceUrl || linkedEv?.sources?.[0]?.url || ""
    };
  });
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
