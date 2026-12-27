import { getLocationById } from "./geo.mjs";
import {
  DEFAULT_PRIMARY_MODEL,
  DEFAULT_FALLBACK_MODEL,
  GEMINI_4_ALLOWLIST,
  assertValidGeminiModel,
  isValidGeminiModel,
  getConfiguredModelChain,
  EXECUTION_MODES,
  createCalibrationLesson,
  computeAgeMinutes,
  computeCanonicalMetrics,
  smartSentenceTrim,
  stripRedundantCityPrefix,
  isLatinDominantTitle
} from "../schema.mjs";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

/**
 * v4.0 Model-Agnostic Free-Tier First Configuration:
 * - Primary: `process.env.GEMINI_PRIMARY_MODEL || 'gemini-4-hydrogen'`
 * - Fallback: `process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.8-flash'`
 * - Overridable via env vars so switching to `gemini-4-neon` later requires zero code changes.
 */
export const DEFAULT_FAST_MODEL = DEFAULT_PRIMARY_MODEL;
export const DEFAULT_DEEP_MODEL = DEFAULT_PRIMARY_MODEL;
export const DEFAULT_AUDIT_MODEL = DEFAULT_PRIMARY_MODEL;

export const FAST_FALLBACK_CHAIN = Object.freeze(getConfiguredModelChain());
export const DEEP_FALLBACK_CHAIN = Object.freeze(getConfiguredModelChain());
export const AUDIT_FALLBACK_CHAIN = Object.freeze(getConfiguredModelChain());

const PAID_ONLY_MODELS = new Set(["gemini-4-neon", "gemini-4-carbon"]);

export const TIER1_CHUNK_SIZE = 20;
export const MEMORY_MAX_CYCLES = 14;
export const DEFAULT_PACE_MS = 2200;
export const DEFAULT_BACKOFF_MS = Object.freeze([3000, 7000, 14000]);
export const MAX_GEMINI_OPERATIONS_PER_RUN = 12;

const MAX_BREAKING_AGE_MINUTES = 48 * 60;
const MAX_THINK_TANK_AGE_MINUTES = 7 * 24 * 60;

const FOREIGN_SCRIPT_RE = /[\u0590-\u05FF\u0400-\u04FF\u0370-\u03FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]+/g;

const ARABIC_SPELLING_FIXES = [
  [/الناطعات/g, "الناقلات"],
  [/ناطعات/g, "ناقلات"],
  [/ناطعة/g, "ناقلة"]
];

const GULF_CORE_LOCATION_IDS = new Set([
  "riyadh",
  "jeddah",
  "dammam",
  "dhahran",
  "jazan",
  "abqaiq",
  "neom",
  "dubai",
  "abu-dhabi",
  "fujairah",
  "doha",
  "kuwait",
  "manama",
  "muscat",
  "tehran",
  "isfahan",
  "bandar-abbas",
  "hormuz",
  "bab-el-mandeb",
  "suez",
  "red-sea",
  "aden",
  "sanaa",
  "baghdad",
  "basra"
]);

const VALID_FORECAST_STATUSES = new Set(["PENDING", "VERIFIED", "PARTIAL", "REFUTED"]);

export function createModelSession({
  paceMs = DEFAULT_PACE_MS,
  backoffMs = DEFAULT_BACKOFF_MS,
  maxOperations = MAX_GEMINI_OPERATIONS_PER_RUN,
  apiTier = process.env.MARSAD_API_TIER || "free",
  primaryModel = process.env.GEMINI_PRIMARY_MODEL || "gemini-4-hydrogen",
  fallbackModel = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash"
} = {}) {
  const normalizedTier = normalizeApiTier(apiTier);
  return {
    blockedModels: new Set(),
    degradedModels: new Set(),
    succeededModels: new Set(),
    noThinkingModels: new Set(),
    winningFastModel: null,
    winningDeepModel: null,
    primaryModel: String(primaryModel || "gemini-4-hydrogen").trim(),
    fallbackModel: String(fallbackModel || "gemini-3.8-flash").trim(),
    apiTier: normalizedTier,
    downgradedToFree: normalizedTier === "free",
    operationsCount: 0,
    lastRequestAt: 0,
    paceMs,
    backoffMs: Array.isArray(backoffMs) ? backoffMs : DEFAULT_BACKOFF_MS,
    maxOperations
  };
}

function normalizeApiTier(rawTier) {
  const clean = String(rawTier || "free").trim().toLowerCase();
  if (clean === "paid" || clean === "free" || clean === "auto") return clean;
  return "free";
}

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffWithJitter(baseMs) {
  if (!baseMs || baseMs <= 0) return 0;
  const jitter = Math.round(Math.random() * Math.min(1500, baseMs * 0.25));
  return baseMs + jitter;
}

export function stripLeadingBracketPrefix(title) {
  if (!title) return "";
  return String(title).replace(/^\s*\[[^\]]{1,40}\]\s*/, "").trim();
}

export function sanitizeArabicText(text, fallbackAr = "") {
  if (!text || typeof text !== "string") return fallbackAr || "";
  let cleaned = stripLeadingBracketPrefix(text)
    .replace(FOREIGN_SCRIPT_RE, "")
    .replace(/\s+/g, " ")
    .trim();

  for (const [pattern, replacement] of ARABIC_SPELLING_FIXES) {
    cleaned = cleaned.replace(pattern, replacement);
  }

  const arabicChars = (cleaned.match(/[\u0600-\u06FF]/g) || []).length;
  const latinChars = (cleaned.match(/[A-Za-z]/g) || []).length;
  const totalLetters = arabicChars + latinChars;

  if (totalLetters >= 20 && (latinChars / totalLetters > 0.55 || arabicChars < 6)) {
    if (fallbackAr && (fallbackAr.match(/[\u0600-\u06FF]/g) || []).length >= 6) {
      return fallbackAr;
    }
  }

  return cleaned || fallbackAr || "";
}

export function buildModelChain(preferred, defaults = getConfiguredModelChain(), winningModel = null) {
  const seen = new Set();
  const chain = [];
  for (const m of [winningModel, preferred, ...defaults]) {
    const clean = String(m || "").trim();
    if (clean && isValidGeminiModel(clean) && !seen.has(clean)) {
      seen.add(clean);
      chain.push(clean);
    }
  }
  if (!chain.length) {
    for (const m of getConfiguredModelChain()) {
      if (!seen.has(m)) {
        seen.add(m);
        chain.push(m);
      }
    }
  }
  return chain;
}

export function parseGeminiJson(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("Empty Gemini response text");
  }
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const objStart = candidate.indexOf("{");
    const arrStart = candidate.indexOf("[");
    let start = -1;
    let end = -1;
    if (objStart !== -1 && (arrStart === -1 || objStart < arrStart)) {
      start = objStart;
      end = candidate.lastIndexOf("}");
    } else if (arrStart !== -1) {
      start = arrStart;
      end = candidate.lastIndexOf("]");
    }
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("Unable to parse JSON from Gemini response");
  }
}

function summarizeErrorBody(rawBody) {
  if (!rawBody) return "";
  try {
    const j = JSON.parse(rawBody);
    const msg = j?.error?.message || j?.message;
    if (msg) return String(msg).slice(0, 160);
  } catch {}
  return String(rawBody).replace(/\s+/g, " ").trim().slice(0, 160);
}

function isFreeTierRestrictionError(status, errSnippet) {
  if (status === 400 || status === 401 || status === 403 || status === 404) return true;
  if (
    status === 429 &&
    /(plan and billing|billing details|free tier|quota.*0|limit:\s*0|limit\s+0|not enabled|pay-as-you-go|tier|resource_exhausted|quota exceeded)/i.test(
      errSnippet || ""
    )
  ) {
    return true;
  }
  return false;
}

function isHardQuotaOrAuthBlock(status, errSnippet) {
  if (status === 401 || status === 403 || status === 404) return true;
  if (status === 429 && /(plan and billing|billing details|quota.*0|limit:\s*0|free tier)/i.test(errSnippet || "")) {
    return true;
  }
  return false;
}

function isThinkingConfigUnsupportedError(status, errSnippet) {
  if (status !== 400) return false;
  if (!errSnippet) return true;
  return /(thinking|xhigh|thinking_level|thinkinglevel|thinkingconfig|level|budget|invalid|unsupported|unknown name)/i.test(errSnippet);
}

export async function callGeminiWithFallback({
  models,
  prompt,
  systemInstruction = "",
  tier = "general",
  apiKey = process.env.GEMINI_API_KEY,
  temperature = 0.2,
  maxOutputTokens = 8192,
  thinkingLevel = "MEDIUM",
  modelThinkingLevels = null,
  responseSchema = null,
  timeoutMs = 75000,
  session = null,
  paceMs = undefined,
  backoffMs = undefined,
  fetchImpl = fetch
}) {
  if (!Array.isArray(models) || !models.length) {
    throw new Error("callGeminiWithFallback requires a non-empty models array");
  }
  // Reject invalid or retired models (e.g., gemini-4-argon) up front
  const validatedModels = models.map((m) => assertValidGeminiModel(m));

  const activeSession = session || createModelSession({
    paceMs: paceMs ?? DEFAULT_PACE_MS,
    backoffMs: backoffMs ?? DEFAULT_BACKOFF_MS
  });
  const effectivePaceMs = paceMs ?? activeSession.paceMs ?? DEFAULT_PACE_MS;
  const effectiveBackoffMs = backoffMs ?? activeSession.backoffMs ?? DEFAULT_BACKOFF_MS;

  const attempts = [];
  const modelErrors = [];

  if (!apiKey || !String(apiKey).trim()) {
    const err = { tier, model: validatedModels[0], status: 0, reason: "GEMINI_API_KEY not configured" };
    return {
      ok: false,
      modelUsed: null,
      mode: "ai_failed",
      thinkingLevelUsed: null,
      downgradedToFree: activeSession.downgradedToFree,
      data: null,
      attempts: [err],
      modelErrors: [err]
    };
  }

  // Inter-call pacing between sequential Gemini API operations
  if (activeSession.lastRequestAt > 0 && effectivePaceMs > 0) {
    const elapsed = Date.now() - activeSession.lastRequestAt;
    if (elapsed < effectivePaceMs) {
      await sleep(effectivePaceMs - elapsed);
    }
  }
  activeSession.operationsCount += 1;

  // Try healthy models first; demote degraded models to the tail of this pass queue
  const eligible = validatedModels.filter((m) => !activeSession.blockedModels.has(m));
  const orderedModels = [
    ...eligible.filter((m) => !activeSession.degradedModels?.has(m)),
    ...eligible.filter((m) => activeSession.degradedModels?.has(m))
  ];

  for (let mIdx = 0; mIdx < orderedModels.length; mIdx++) {
    const model = assertValidGeminiModel(orderedModels[mIdx]);
    const hasHealthyAlternatives = mIdx < orderedModels.length - 1;
    const isPaidModel = PAID_ONLY_MODELS.has(model);

    let currentThinkingLevel = String(
      (modelThinkingLevels && modelThinkingLevels[model]) || thinkingLevel || "MEDIUM"
    ).toUpperCase();
    let useThinkingConfig = !activeSession.noThinkingModels?.has(model);
    let thinkingDowngraded = false;

    const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const buildBody = (lvl, includeThinking) => {
      const generationConfig = {
        temperature,
        maxOutputTokens,
        responseMimeType: "application/json"
      };
      if (responseSchema && typeof responseSchema === "object") {
        generationConfig.responseSchema = responseSchema;
      }
      if (includeThinking && lvl) {
        generationConfig.thinkingConfig = { thinkingLevel: lvl };
      }
      const payload = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig
      };
      if (systemInstruction) {
        payload.systemInstruction = { parts: [{ text: systemInstruction }] };
      }
      return payload;
    };

    // Exact 3 attempts (1 initial + up to 2 retries with exponential backoff + jitter) on 429/503/timeouts
    const retriesForModel = Math.min(2, effectiveBackoffMs.length || 2);
    const maxTries = 1 + retriesForModel;

    for (let tryIdx = 0; tryIdx < maxTries; tryIdx++) {
      assertValidGeminiModel(model);
      const reqStart = Date.now();
      activeSession.lastRequestAt = reqStart;
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildBody(currentThinkingLevel, useThinkingConfig)),
          signal: AbortSignal.timeout(timeoutMs)
        });
        const elapsedMs = Date.now() - reqStart;

        if (!res.ok) {
          const status = res.status;
          let errSnippet = "";
          try {
            errSnippet = summarizeErrorBody(await res.text());
          } catch {}

          // Gracefully downgrade thinkingConfig on HTTP 400 (e.g. XHIGH -> HIGH, or disable thinkingConfig for models without it)
          if (useThinkingConfig && isThinkingConfigUnsupportedError(status, errSnippet)) {
            if (!thinkingDowngraded && currentThinkingLevel === "XHIGH") {
              thinkingDowngraded = true;
              currentThinkingLevel = "HIGH";
              attempts.push({ tier, model, status, reason: "HTTP 400 on XHIGH; retrying with HIGH" });
              tryIdx -= 1;
              continue;
            }
            useThinkingConfig = false;
            activeSession.noThinkingModels?.add(model);
            attempts.push({ tier, model, status, reason: "HTTP 400 on thinkingConfig; retrying without thinkingConfig" });
            tryIdx -= 1;
            continue;
          }

          const record = {
            tier,
            model,
            status,
            reason: `HTTP ${status}${errSnippet ? `: ${errSnippet}` : ""}`
          };
          attempts.push(record);
          modelErrors.push(record);
          console.log(`[Marsad Gemini] ${tier} -> ${model} [${useThinkingConfig ? currentThinkingLevel : "STD"}] (try ${tryIdx + 1}/${maxTries}): ${record.reason} (${elapsedMs}ms)`);

          const previouslySucceeded = activeSession.succeededModels?.has(model);

          // Paid model rejected by Free API tier -> block paid model and failover cleanly
          if (isPaidModel && !previouslySucceeded && isFreeTierRestrictionError(status, errSnippet)) {
            activeSession.blockedModels.add(model);
            activeSession.downgradedToFree = true;
            break;
          }

          if (status === 401 || status === 403 || status === 404 || (!previouslySucceeded && isHardQuotaOrAuthBlock(status, errSnippet))) {
            activeSession.blockedModels.add(model);
            break;
          }

          if (status === 400) {
            break;
          }

          // Transient 429 / 500 / 503 -> exponential backoff + jitter (up to 3 total attempts)
          if ((status === 429 || status === 503 || status === 500) && tryIdx < retriesForModel) {
            await sleep(backoffWithJitter(effectiveBackoffMs[tryIdx] ?? 3000));
            continue;
          }

          if (status === 503 || status === 429) {
            activeSession.degradedModels?.add(model);
          }
          break;
        }

        const payload = await res.json();
        const rawText = payload?.candidates?.[0]?.content?.parts
          ?.filter((p) => !p?.thought)
          .map((p) => p?.text || "")
          .join("")
          .trim();

        if (!rawText) {
          const record = { tier, model, status: res.status, reason: "Empty candidate content" };
          attempts.push(record);
          modelErrors.push(record);
          console.log(`[Marsad Gemini] ${tier} -> ${model}: Empty candidate content (${elapsedMs}ms)`);
          break;
        }

        const parsed = parseGeminiJson(rawText);
        activeSession.succeededModels?.add(model);
        activeSession.degradedModels?.delete(model);
        attempts.push({ tier, model, status: res.status, thinkingLevel: useThinkingConfig ? currentThinkingLevel : "NONE", reason: "ok" });
        console.log(`[Marsad Gemini] ${tier} -> ${model} [${useThinkingConfig ? currentThinkingLevel : "STD"}]: OK (${elapsedMs}ms)`);
        return {
          ok: true,
          modelUsed: model,
          mode: "gemini_live",
          thinkingLevelUsed: useThinkingConfig ? currentThinkingLevel : "NONE",
          downgradedToFree: activeSession.downgradedToFree,
          data: parsed,
          attempts,
          modelErrors
        };
      } catch (err) {
        const elapsedMs = Date.now() - reqStart;
        const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
        const record = {
          tier,
          model,
          status: 0,
          reason: isTimeout ? `Timeout after ${timeoutMs}ms` : (err?.message || "Network error").slice(0, 160)
        };
        attempts.push(record);
        modelErrors.push(record);
        console.log(`[Marsad Gemini] ${tier} -> ${model} (try ${tryIdx + 1}/${maxTries}): ${record.reason} (${elapsedMs}ms)`);
        // On timeout: fail over immediately if another model is available; otherwise retry at most once
        const shouldRetryTimeout = isTimeout && !hasHealthyAlternatives && tryIdx === 0 && retriesForModel > 0;
        const shouldRetryNetwork = !isTimeout && tryIdx < retriesForModel;
        if (shouldRetryTimeout || shouldRetryNetwork) {
          await sleep(backoffWithJitter(effectiveBackoffMs[tryIdx] ?? 3000));
          continue;
        }
        if (isTimeout) {
          activeSession.degradedModels?.add(model);
        }
        break;
      }
    }
  }

  return {
    ok: false,
    modelUsed: null,
    mode: "ai_failed",
    thinkingLevelUsed: null,
    downgradedToFree: activeSession.downgradedToFree,
    data: null,
    attempts,
    modelErrors
  };
}

export function shouldRunDeepBrief({
  forceDeep = false,
  forceReports = false,
  events = [],
  previousDeepAt = null,
  now = new Date()
} = {}) {
  if (forceDeep || forceReports) {
    return { run: true, reason: forceDeep ? "force_deep_brief" : "force_reports" };
  }
  if (events.some((e) => Number(e.severity) >= 5)) {
    return { run: true, reason: "severity_5_shock" };
  }
  if (!previousDeepAt) {
    return { run: true, reason: "initial_brief" };
  }
  const prevMs = new Date(previousDeepAt).getTime();
  if (!Number.isFinite(prevMs) || now.getTime() - prevMs >= 6 * 3600 * 1000) {
    return { run: true, reason: "six_hour_cadence" };
  }
  if (now.getUTCHours() % 6 === 0 && now.getTime() - prevMs >= 50 * 60 * 1000) {
    return { run: true, reason: "six_hour_schedule" };
  }
  return { run: false, reason: "cached_brief_fresh" };
}

const CATEGORY_LABELS = {
  geopolitics: { ar: "جيوسياسة وأمن", en: "Geopolitics & Security" },
  markets: { ar: "أسواق واقتصاد", en: "Markets & Economy" },
  energy: { ar: "طاقة وشحن بحري", en: "Energy & Shipping" },
  tech: { ar: "تقنية واستراتيجية", en: "Tech & Strategic" }
};

const BIAS_LABELS = {
  arabic_mena: { ar: "تغطية عربية وإقليمية", en: "Arabic / MENA Desk" },
  western: { ar: "تغطية غربية دولية", en: "Western International Desk" },
  markets_energy: { ar: "أسواق الطاقة والمال", en: "Markets & Energy Desk" },
  asian_global: { ar: "تغطية آسيوية وعالمية", en: "Asian / Global Desk" }
};

function bestSourceTier(sources = [], fallback = "T2") {
  const rank = { T1: 1, T2: 2, T3: 3 };
  let best = fallback;
  let bestRank = rank[best] || 2;
  for (const s of sources) {
    const t = String(s?.sourceTier || s?.source_tier || "").toUpperCase();
    if (rank[t] && rank[t] < bestRank) {
      best = t;
      bestRank = rank[t];
    }
  }
  return best;
}

function buildImpactTags(event) {
  const tags = [];
  if (event.category === "energy" || event.is_chokepoint) {
    tags.push({ ar: "النفط والطاقة", en: "Oil & Energy" });
    tags.push({ ar: "الشحن البحري", en: "Global Shipping" });
  }
  if (event.category === "markets") {
    tags.push({ ar: "الأسواق العالمية", en: "Global Markets" });
    tags.push({ ar: "السياسة النقدية", en: "Monetary Policy" });
  }
  if (event.region === "mena") {
    tags.push({ ar: "الخليج والشرق الأوسط", en: "Gulf & MENA" });
  }
  if (event.category === "tech") {
    tags.push({ ar: "أشباه الموصلات والذكاء الاصطناعي", en: "AI & Chips" });
  }
  if (event.category === "geopolitics" && tags.length < 2) {
    tags.push({ ar: "المخاطر الجيوسياسية", en: "Geopolitical Risk" });
  }
  return tags.slice(0, 3);
}

export function buildMicroLenses(ev) {
  if ((Number(ev.severity) || 1) < 4) return null;
  const locAr = ev.location_ar || "المنطقة";
  const locEn = ev.location_en || "the region";
  const isEnergy = ev.category === "energy" || ev.is_chokepoint;
  const isMena = ev.region === "mena";

  return {
    economic: {
      ar: isEnergy
        ? `ضغط مباشر على علاوة مخاطر الطاقة وتكاليف الشحن المرتبطة بـ${locAr}.`
        : `تأثير محتمل على تسعير المخاطر وتدفقات رؤوس الأموال المرتبطة بـ${locAr}.`,
      en: isEnergy
        ? `Direct upward sensitivity on energy risk premiums and freight tied to ${locEn}.`
        : `Spillover risk to regional asset pricing and capital flows around ${locEn}.`
    },
    military_strategic: {
      ar: ev.severity >= 5
        ? `مؤشر تصعيد عالي الخطورة يختبر معادلات الردع وأمن الممرات الحيوية قرب ${locAr}.`
        : `تحرك استراتيجي يرفع مستوى الجاهزية والمراقبة الميدانية في محيط ${locAr}.`,
      en: ev.severity >= 5
        ? `High-intensity escalation testing deterrence and critical corridor security near ${locEn}.`
        : `Strategic development raising force posture vigilance around ${locEn}.`
    },
    social: {
      ar: isMena
        ? `انعكاسات محتملة على معنويات الشارع وتكاليف المعيشة والأمن المدني في ${locAr}.`
        : `أثر تدريجي على الاستقرار المجتمعي وتوقعات التضخم والمعيشة محلياً.`,
      en: isMena
        ? `Potential impact on public sentiment, civilian safety, and living costs in ${locEn}.`
        : `Secondary pressure on public sentiment, stability, and cost-of-living expectations.`
    },
    diplomatic_political: {
      ar: `يدفع نحو تحركات دبلوماسية عاجلة ومشاورات إقليمية ودولية لاحتواء التداعيات.`,
      en: `Catalyzes urgent diplomatic consultations, mediation tracks, and alliance signaling.`
    }
  };
}

export function buildHeuristicFraming(cluster) {
  const sources = cluster.sources || [];
  const biases = [...new Set(sources.map((s) => s.region_bias))];
  const perspectives = sources.slice(0, 4).map((s) => ({
    region_bias: s.region_bias,
    source_ar: s.source_ar,
    source_en: s.source_en,
    sourceTier: s.sourceTier || s.source_tier || "T2",
    angle_ar: `${BIAS_LABELS[s.region_bias]?.ar || "تغطية إخبارية"}: ${s.title}`,
    angle_en: `${BIAS_LABELS[s.region_bias]?.en || "News Desk"}: ${s.title}`,
    url: s.url
  }));

  let consensus_ar;
  let consensus_en;
  if (biases.length >= 2) {
    const biasArList = biases.map((b) => BIAS_LABELS[b]?.ar || b).join(" و");
    const biasEnList = biases.map((b) => BIAS_LABELS[b]?.en || b).join(" & ");
    consensus_ar = `ترصد ${sources.length} مصادر متقاطعة (${biasArList}) هذا التطور بزوايا متكاملة بين الأبعاد الميدانية وتداعيات الأسواق.`;
    consensus_en = `Cross-verified across ${sources.length} outlets (${biasEnList}), highlighting both operational developments and market spillover.`;
  } else {
    const primary = sources[0];
    consensus_ar = `تغطية أولية عبر ${primary?.source_ar || "مصدر دولي"} ضمن نطاق ${BIAS_LABELS[primary?.region_bias]?.ar || "الرصد العالمي"}.`;
    consensus_en = `Initial reporting via ${primary?.source_en || "international desk"} under ${BIAS_LABELS[primary?.region_bias]?.en || "Global Monitor"}.`;
  }

  return {
    consensus_ar,
    consensus_en,
    perspectives
  };
}

export function buildHeuristicTriageEvent(cluster) {
  const lead = cluster.lead || {};
  const sources = Array.isArray(cluster.sources) ? cluster.sources : [];
  const arSource = sources.find((s) => s.lang === "ar");
  const enSource = sources.find((s) => s.lang === "en");
  const catLabel = CATEGORY_LABELS[lead.category] || CATEGORY_LABELS.geopolitics;

  const title_ar = arSource
    ? stripLeadingBracketPrefix(arSource.title)
    : `${lead.location_ar || "دولي"}: ${stripLeadingBracketPrefix(lead.title)}`;
  const title_en = enSource
    ? stripLeadingBracketPrefix(enSource.title)
    : `${lead.location_en || "Global"}: ${stripLeadingBracketPrefix(lead.title)}`;

  const summary_ar = arSource
    ? (arSource.snippet || `تطور في ${lead.location_ar} ضمن ملف ${catLabel.ar}، نقلاً عن ${arSource.source_ar}.`)
    : `تطور مرصود في ${lead.location_ar} (${catLabel.ar}) وفق ${lead.source_ar}: ${lead.snippet || lead.title}`.slice(0, 220);

  const summary_en = enSource
    ? (enSource.snippet || `Development tracked in ${lead.location_en} (${catLabel.en}) reported by ${enSource.source_en}.`)
    : `Tracked in ${lead.location_en} (${catLabel.en}) via ${lead.source_en}: ${lead.snippet || lead.title}`.slice(0, 220);

  const corroboratedSources = Array.isArray(cluster.corroboratedSources) && cluster.corroboratedSources.length
    ? cluster.corroboratedSources
    : [...new Set(sources.map((s) => s.source_en || s.source_ar).filter(Boolean))];
  const corroborationCount = Math.max(
    1,
    Number(cluster.corroborationCount ?? cluster.source_count ?? corroboratedSources.length ?? 1)
  );
  const sourceTier = cluster.sourceTier || lead.sourceTier || bestSourceTier(sources, "T2");
  const primarySrc = sources[0] || lead;
  const sourceUrl = String(cluster.sourceUrl || lead.url || primarySrc?.url || "").trim();
  const sourceName = String(
    cluster.sourceName || primarySrc?.source_ar || primarySrc?.source_en || lead.source_ar || lead.source_en || "مصدر دولي"
  ).trim();
  const publishedAtUtc = cluster.publishedAtUtc || cluster.published_at || lead.publishedAtUtc || lead.published_at;

  const ev = {
    id: cluster.cluster_id,
    eventId: cluster.eventId || cluster.cluster_id,
    fingerprint: cluster.fingerprint || undefined,
    title_ar,
    title_en,
    summary_ar,
    summary_en,
    category: lead.category || "geopolitics",
    severity: lead.severity || 2,
    region: lead.region || "global",
    location_id: lead.location_id || "global",
    location_ar: lead.location_ar || "دولي",
    location_en: lead.location_en || "Global",
    lat: lead.lat ?? 0,
    lng: lead.lng ?? 0,
    is_chokepoint: Boolean(lead.is_chokepoint),
    chokepoint_id: lead.chokepoint_id || null,
    published_at: publishedAtUtc,
    publishedAtUtc,
    publishedAtKsa: cluster.publishedAtKsa || lead.publishedAtKsa || undefined,
    publishedTimeKsaShort: cluster.publishedTimeKsaShort || lead.publishedTimeKsaShort || undefined,
    ingestedAtKsa: cluster.ingestedAtKsa || lead.ingestedAtKsa || undefined,
    ageMinutes: cluster.ageMinutes ?? lead.ageMinutes,
    freshness: cluster.freshness || lead.freshness || undefined,
    sourceTier,
    sourceName,
    sourceUrl,
    urlVerified: Boolean(sourceUrl),
    source_count: corroborationCount,
    corroborationCount,
    corroboratedSources,
    isNewSinceLastRun: cluster.isNewSinceLastRun !== undefined ? Boolean(cluster.isNewSinceLastRun) : true,
    deltaStatus: cluster.deltaStatus || (cluster.isNewSinceLastRun === false ? "updateToExisting" : "new"),
    perspectives: cluster.perspectives || [],
    impact_tags: buildImpactTags(lead),
    framing: buildHeuristicFraming(cluster),
    ai_enriched: false,
    sources: sources.map((s) => ({
      source_id: s.source_id,
      source_ar: s.source_ar,
      source_en: s.source_en,
      sourceTier: s.sourceTier || s.source_tier || sourceTier,
      region_bias: s.region_bias,
      lang: s.lang,
      title: s.title,
      snippet: s.snippet,
      url: s.url,
      published_at: s.published_at || s.publishedAtUtc
    }))
  };
  ev.lenses_micro = buildMicroLenses(ev);
  return ev;
}

function buildFastTriagePrompt(batch, nowMs = Date.now()) {
  const compactInput = batch.map((c) => {
    const pub = c.publishedAtUtc || c.published_at || c.lead?.published_at;
    const ageMin = c.ageMinutes ?? computeAgeMinutes(pub, nowMs);
    return {
      id: c.cluster_id,
      location_id: c.lead.location_id,
      location_en: c.lead.location_en,
      lat: c.lead.lat,
      lng: c.lead.lng,
      region: c.lead.region,
      default_category: c.lead.category,
      default_severity: c.lead.severity,
      source_tier: c.sourceTier || c.lead?.sourceTier || bestSourceTier(c.sources, "T2"),
      corroboration_count: c.corroborationCount ?? c.source_count ?? (c.sources?.length || 1),
      age_hours: ageMin !== null && ageMin !== undefined ? Number((ageMin / 60).toFixed(1)) : null,
      context_linked: Boolean(c.contextLinked),
      sources: (c.sources || []).slice(0, 4).map((s) => ({
        name: s.source_en,
        tier: s.sourceTier || s.source_tier || "T2",
        bias: s.region_bias,
        lang: s.lang,
        title: s.title,
        snippet: s.snippet
      }))
    };
  });

  return `You are a senior bilingual (Arabic & English) geopolitical and global markets intelligence analyst for Marsad Intel (مرصد) v3.0 — Pass 1 (Extraction, Clustering & Source Audit).
Process EVERY single cluster below (${batch.length} items) and return STRICT JSON matching this exact schema:
{
  "items": [
    {
      "id": "evt-1",
      "drop": false,
      "title_ar": "Fluent Modern Standard Arabic headline ONLY (NO English sentences, NO Hebrew/foreign characters, NO [Location] brackets)",
      "title_en": "Fluent English intelligence headline (NO [Location] brackets)",
      "summary_ar": "1-2 sentence factual Arabic summary (<= 180 chars, pure Arabic)",
      "summary_en": "1-2 sentence factual English summary (<= 180 chars)",
      "category": "geopolitics | markets | energy | tech",
      "severity": 1,
      "location_id": "riyadh",
      "lat": 24.7136,
      "lng": 46.6753,
      "framing_consensus_ar": "1-sentence pure Arabic synthesis comparing regional perspectives",
      "framing_consensus_en": "1-sentence English synthesis comparing regional perspectives"
    }
  ]
}
Strict Rules:
- Return an item for EVERY SINGLE input id (${batch.length} items). Never skip tail items.
- Every *_ar field MUST be 100% fluent Modern Standard Arabic (use "ناقلات" for tankers). NEVER mix English sentences or Hebrew/Cyrillic/CJK characters into *_ar fields.
- Keep summaries crisp (<= 160 chars) and strictly grounded in the provided sources — NEVER invent facts, figures, or casualties not stated in sources.
- Set "drop": true for sports, entertainment, local traffic/crime, celebrity news, minor university HR personnel stories, OR stale items (age_hours > 48 unless context_linked is true).
- Corporate earnings/profits (e.g. Trafigura profits) MUST be capped at severity 3-4 and located at company HQ/market hub (geneva, london, or hormuz — NEVER tehran S5).
- US tech mergers (Tesla/SpaceX/xAI/OpenAI) MUST be located in san-francisco or washington (NEVER beijing).
- Calibrate severity strictly against source_tier and corroboration_count: 5=Confirmed active military strike/chokepoint disruption/sovereign or central-bank shock, 4=Major geopolitical/energy/market move, 3=Significant regional/sector signal, 2=Routine update, 1=Low impact. Uncorroborated single-source T3 items should rarely exceed severity 3.

Clusters:
${JSON.stringify(compactInput)}`;
}

/**
 * Pass 1 Fast Triage & Extraction (Gen-4):
 * Processes up to 60 clusters in chunks of 20 using Gen-4 allowlisted models only
 * (`gemini-helium` MEDIUM -> `gemini-4-hydrogen` MEDIUM), preserving corroboration & provenance.
 */
export async function runFastTriage(clusters, {
  apiKey = process.env.GEMINI_API_KEY,
  fastModel = process.env.GEMINI_FAST_MODEL || DEFAULT_FAST_MODEL,
  modelsOverride = null,
  thinkingLevel = "MEDIUM",
  modelThinkingLevels = null,
  chunkSize = TIER1_CHUNK_SIZE,
  session = null,
  paceMs = undefined,
  backoffMs = undefined,
  nowMs = Date.now(),
  fetchImpl = fetch
} = {}) {
  const capped = (clusters || []).slice(0, 60);
  const baseline = capped.map(buildHeuristicTriageEvent);
  const activeSession = session || createModelSession({
    paceMs: paceMs ?? DEFAULT_PACE_MS,
    backoffMs: backoffMs ?? DEFAULT_BACKOFF_MS
  });

  const baseChain = Array.isArray(modelsOverride) && modelsOverride.length
    ? modelsOverride.map((m) => assertValidGeminiModel(m))
    : buildModelChain(fastModel, FAST_FALLBACK_CHAIN, activeSession.winningFastModel);

  if (!apiKey || !capped.length) {
    return {
      events: baseline,
      activeFastModel: null,
      aiMode: "ai_failed",
      aiEnrichedCount: 0,
      aiDroppedCount: 0,
      chunksProcessed: 0,
      attempts: [{ tier: "pass1_extract", model: baseChain[0], status: 0, reason: "GEMINI_API_KEY not configured" }],
      modelErrors: [{ tier: "pass1_extract", model: baseChain[0], status: 0, reason: "GEMINI_API_KEY not configured" }]
    };
  }

  const enrichedById = new Map();
  let resolvedModel = "heuristic";
  let anyLiveSuccess = false;
  let chunksProcessed = 0;
  const allAttempts = [];
  const allModelErrors = [];

  const totalChunks = Math.ceil(capped.length / chunkSize);
  for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
    const batch = capped.slice(chunkIdx * chunkSize, (chunkIdx + 1) * chunkSize);
    const models = Array.isArray(modelsOverride) && modelsOverride.length
      ? buildModelChain(activeSession.winningFastModel, modelsOverride)
      : buildModelChain(fastModel, FAST_FALLBACK_CHAIN, activeSession.winningFastModel);

    const result = await callGeminiWithFallback({
      models,
      tier: `pass1_chunk_${chunkIdx + 1}`,
      prompt: buildFastTriagePrompt(batch, nowMs),
      apiKey,
      session: activeSession,
      paceMs,
      backoffMs,
      fetchImpl,
      temperature: 0.15,
      maxOutputTokens: 16384,
      thinkingLevel,
      modelThinkingLevels,
      timeoutMs: 55000
    });
    allAttempts.push(...result.attempts);
    allModelErrors.push(...result.modelErrors);

    if (result.ok && Array.isArray(result.data?.items)) {
      anyLiveSuccess = true;
      resolvedModel = result.modelUsed;
      activeSession.winningFastModel = result.modelUsed;
      chunksProcessed += 1;
      for (const item of result.data.items) {
        if (item?.id) enrichedById.set(item.id, item);
      }
    } else if (chunkIdx === 0 && models.every((m) => activeSession.blockedModels.has(m))) {
      break;
    }
  }

  // Single recovery pass if any cluster IDs were omitted and we remain within operation & time budget
  if (anyLiveSuccess) {
    const missingClusters = capped.filter((c) => !enrichedById.has(c.cluster_id));
    if (missingClusters.length > 0 && activeSession.operationsCount < activeSession.maxOperations) {
      const models = Array.isArray(modelsOverride) && modelsOverride.length
        ? buildModelChain(activeSession.winningFastModel, modelsOverride)
        : buildModelChain(fastModel, FAST_FALLBACK_CHAIN, activeSession.winningFastModel);
      const retryRes = await callGeminiWithFallback({
        models,
        tier: "pass1_retry",
        prompt: buildFastTriagePrompt(missingClusters.slice(0, chunkSize), nowMs),
        apiKey,
        session: activeSession,
        paceMs,
        backoffMs,
        fetchImpl,
        temperature: 0.15,
        maxOutputTokens: 16384,
        thinkingLevel,
        modelThinkingLevels,
        timeoutMs: 55000
      });
      allAttempts.push(...retryRes.attempts);
      allModelErrors.push(...retryRes.modelErrors);
      if (retryRes.ok && Array.isArray(retryRes.data?.items)) {
        chunksProcessed += 1;
        for (const item of retryRes.data.items) {
          if (item?.id) enrichedById.set(item.id, item);
        }
      }
    }
  }

  const validCats = new Set(["geopolitics", "markets", "energy", "tech"]);
  let aiEnrichedCount = 0;
  let aiDroppedCount = 0;
  const merged = [];

  for (const ev of baseline) {
    const ai = enrichedById.get(ev.id);
    if (!ai) {
      merged.push(ev);
      continue;
    }
    if (ai.drop === true) {
      aiDroppedCount += 1;
      continue;
    }
    aiEnrichedCount += 1;

    const sev = Number(ai.severity);
    let calibratedSev = Number.isInteger(sev) && sev >= 1 && sev <= 5 ? sev : ev.severity;

    const combinedEn = `${ai.title_en || ev.title_en} ${ai.summary_en || ev.summary_en}`.toLowerCase();
    if (/(trafigura|record profit|quarterly earnings|profits jump|profits surge)/i.test(combinedEn)) {
      calibratedSev = Math.min(calibratedSev, 4);
    }
    if (/(harvard|no longer at university|university staffer|campus manager)/i.test(combinedEn)) {
      calibratedSev = Math.min(calibratedSev, 2);
    }

    let targetLocId = ai.location_id ? String(ai.location_id).trim() : ev.location_id;
    if (/trafigura/i.test(combinedEn) && targetLocId === "tehran") {
      targetLocId = /hormuz/i.test(combinedEn) ? "hormuz" : "geneva";
    }
    if (/(tesla|spacex|xai)/i.test(combinedEn) && targetLocId === "beijing") {
      targetLocId = "san-francisco";
    }

    const verifiedLoc = targetLocId ? getLocationById(targetLocId) : null;
    const rawLat = Number(ai.lat);
    const rawLng = Number(ai.lng);

    const locId = verifiedLoc ? verifiedLoc.id : ev.location_id;
    const locAr = verifiedLoc ? verifiedLoc.name_ar : ev.location_ar;
    const locEn = verifiedLoc ? verifiedLoc.name_en : ev.location_en;
    const region = verifiedLoc ? verifiedLoc.region : ev.region;
    const isChokepoint = verifiedLoc ? Boolean(verifiedLoc.is_chokepoint) : ev.is_chokepoint;
    const chokepointId = verifiedLoc ? (verifiedLoc.is_chokepoint ? verifiedLoc.id : null) : ev.chokepoint_id;
    const lat = verifiedLoc
      ? verifiedLoc.lat
      : (Number.isFinite(rawLat) && rawLat >= -85 && rawLat <= 85 ? Number(rawLat.toFixed(4)) : ev.lat);
    const lng = verifiedLoc
      ? verifiedLoc.lng
      : (Number.isFinite(rawLng) && rawLng >= -180 && rawLng <= 180 ? Number(rawLng.toFixed(4)) : ev.lng);

    let lensesMicro = null;
    if (calibratedSev >= 4) {
      const lm = ai.lenses_micro || {};
      const fb = buildMicroLenses({ ...ev, severity: calibratedSev, location_ar: locAr, location_en: locEn });
      lensesMicro = {
        economic: {
          ar: sanitizeArabicText(lm.economic_ar, fb.economic.ar),
          en: lm.economic_en ? String(lm.economic_en).trim() : fb.economic.en
        },
        military_strategic: {
          ar: sanitizeArabicText(lm.military_ar, fb.military_strategic.ar),
          en: lm.military_en ? String(lm.military_en).trim() : fb.military_strategic.en
        },
        social: {
          ar: sanitizeArabicText(lm.social_ar, fb.social.ar),
          en: lm.social_en ? String(lm.social_en).trim() : fb.social.en
        },
        diplomatic_political: {
          ar: sanitizeArabicText(lm.diplomatic_ar, fb.diplomatic_political.ar),
          en: lm.diplomatic_en ? String(lm.diplomatic_en).trim() : fb.diplomatic_political.en
        }
      };
    }

    const titleAr = stripRedundantCityPrefix(sanitizeArabicText(ai.title_ar, ev.title_ar), locAr, locEn);
    const titleEn = stripRedundantCityPrefix(
      ai.title_en ? stripLeadingBracketPrefix(ai.title_en) : ev.title_en,
      locAr,
      locEn
    );
    const summaryAr = sanitizeArabicText(ai.summary_ar, ev.summary_ar);
    const summaryEn = ai.summary_en ? String(ai.summary_en).trim() : ev.summary_en;

    merged.push({
      ...ev,
      title: titleAr || titleEn,
      summary: summaryAr || summaryEn,
      title_ar: titleAr,
      title_en: titleEn,
      summary_ar: summaryAr,
      summary_en: summaryEn,
      category: validCats.has(ai.category) ? ai.category : ev.category,
      severity: calibratedSev,
      location_id: locId,
      location_ar: locAr,
      location_en: locEn,
      region,
      lat,
      lng,
      is_chokepoint: isChokepoint,
      chokepoint_id: chokepointId,
      corroborationCount: ev.corroborationCount,
      corroboratedSources: ev.corroboratedSources,
      source_count: ev.corroborationCount,
      ai_enriched: true,
      lenses_micro: lensesMicro,
      framing: {
        ...ev.framing,
        consensus_ar: sanitizeArabicText(ai.framing_consensus_ar, ev.framing.consensus_ar),
        consensus_en: ai.framing_consensus_en ? String(ai.framing_consensus_en).trim() : ev.framing.consensus_en
      }
    });
  }

  return {
    events: merged,
    activeFastModel: anyLiveSuccess ? resolvedModel : null,
    aiMode: anyLiveSuccess ? "gemini_live" : "ai_failed",
    aiEnrichedCount,
    aiDroppedCount,
    chunksProcessed,
    attempts: allAttempts,
    modelErrors: allModelErrors
  };
}

export async function runThinkTankSynthesis(thinkTankInsights, {
  apiKey = process.env.GEMINI_API_KEY,
  fastModel = process.env.GEMINI_FAST_MODEL || DEFAULT_FAST_MODEL,
  modelsOverride = null,
  thinkingLevel = "MEDIUM",
  modelThinkingLevels = null,
  session = null,
  paceMs = undefined,
  backoffMs = undefined,
  fetchImpl = fetch
} = {}) {
  if (!apiKey || !thinkTankInsights?.length) {
    return {
      insights: thinkTankInsights || [],
      enrichedCount: 0,
      modelUsed: "heuristic",
      attempts: [],
      modelErrors: []
    };
  }

  const activeSession = session || createModelSession({
    paceMs: paceMs ?? DEFAULT_PACE_MS,
    backoffMs: backoffMs ?? DEFAULT_BACKOFF_MS
  });
  const models = Array.isArray(modelsOverride) && modelsOverride.length
    ? buildModelChain(activeSession.winningFastModel, modelsOverride)
    : buildModelChain(fastModel, FAST_FALLBACK_CHAIN, activeSession.winningFastModel);

  const input = thinkTankInsights.map((tt) => ({
    id: tt.id,
    center: tt.center_en,
    sourceTier: tt.sourceTier || "T1",
    lang: tt.lang,
    title: tt.title_en,
    snippet: tt.snippet
  }));

  const prompt = `You are a bilingual strategic research editor for Marsad Intel (مرصد) v3.0.
Translate and synthesize EVERY think-tank analysis below (${input.length} items) into STRICT JSON:
{
  "items": [
    {
      "id": "tt-1",
      "title_ar": "Clean fluent Arabic title of the research paper (NO center prefix, NO English sentences)",
      "takeaway_ar": "1-2 sentence sharp Arabic strategic takeaway (<= 200 chars, pure Arabic)",
      "takeaway_en": "1-2 sentence sharp English strategic takeaway (<= 200 chars)"
    }
  ]
}
Rules:
- Return an entry for EVERY SINGLE input id (${input.length} items).
- Keep all *_ar fields in pure Modern Standard Arabic with zero stray foreign scripts.
- Ground every takeaway strictly in the provided title and snippet.

Papers:
${JSON.stringify(input)}`;

  const res = await callGeminiWithFallback({
    models,
    tier: "pass1_think_tanks",
    prompt,
    apiKey,
    session: activeSession,
    paceMs,
    backoffMs,
    fetchImpl,
    temperature: 0.15,
    maxOutputTokens: 8192,
    thinkingLevel,
    modelThinkingLevels
  });

  if (!res.ok || !Array.isArray(res.data?.items)) {
    return {
      insights: thinkTankInsights,
      enrichedCount: 0,
      modelUsed: "heuristic",
      attempts: res.attempts || [],
      modelErrors: res.modelErrors || []
    };
  }

  activeSession.winningFastModel = res.modelUsed;
  const byId = new Map(res.data.items.filter((x) => x?.id).map((x) => [x.id, x]));
  let enrichedCount = 0;

  const insights = thinkTankInsights.map((tt) => {
    const ai = byId.get(tt.id);
    if (!ai) return tt;
    enrichedCount += 1;
    return {
      ...tt,
      title_ar: sanitizeArabicText(ai.title_ar, tt.title_ar),
      takeaway_ar: sanitizeArabicText(ai.takeaway_ar, tt.takeaway_ar),
      takeaway_en: ai.takeaway_en ? String(ai.takeaway_en).trim() : tt.takeaway_en,
      ai_enriched: true
    };
  });

  return {
    insights,
    enrichedCount,
    modelUsed: res.modelUsed,
    attempts: res.attempts || [],
    modelErrors: res.modelErrors || []
  };
}

function coordDistance(a, b) {
  const dLat = (Number(a.lat) || 0) - (Number(b.lat) || 0);
  const dLng = (Number(a.lng) || 0) - (Number(b.lng) || 0);
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

const UNRELATED_THEATER_PAIRS = [
  ["kabul", "pyongyang"],
  ["islamabad", "pyongyang"],
  ["lagos", "pyongyang"],
  ["lagos", "kyiv"],
  ["sydney", "kabul"],
  ["boston", "pyongyang"]
];

function isUnrelatedTheaterPair(locA, locB) {
  const a = String(locA || "").toLowerCase();
  const b = String(locB || "").toLowerCase();
  return UNRELATED_THEATER_PAIRS.some(
    ([x, y]) => (a === x && b === y) || (a === y && b === x)
  );
}

function tensionLevelFromIndex(index) {
  if (index >= 80) {
    return { level_ar: "حرج — استنفار عالٍ", level_en: "Critical Alert" };
  }
  if (index >= 65) {
    return { level_ar: "مرتفع — تصعيد نشط", level_en: "Elevated Tension" };
  }
  if (index >= 45) {
    return { level_ar: "حذر — تقلب متزايد", level_en: "Guarded / Volatile" };
  }
  return { level_ar: "معتدل", level_en: "Moderate" };
}

export function computeTensionIndex(events) {
  if (!events?.length) return { index: 25, level_ar: "هادئ نسبياً", level_en: "Low / Stable" };
  const sev5 = events.filter((e) => e.severity >= 5).length;
  const sev4 = events.filter((e) => e.severity === 4).length;
  const sev3 = events.filter((e) => e.severity === 3).length;
  const menaHigh = events.filter((e) => e.region === "mena" && e.severity >= 4).length;
  const chokepointHigh = events.filter((e) => e.is_chokepoint && e.severity >= 4).length;

  const raw =
    28 +
    Math.min(30, sev5 * 7) +
    Math.min(20, sev4 * 1.4) +
    Math.min(8, sev3 * 0.25) +
    Math.min(8, menaHigh * 2) +
    Math.min(6, chokepointHigh * 3);
  const index = Math.max(10, Math.min(98, Math.round(raw)));

  return { index, ...tensionLevelFromIndex(index) };
}

export function computeGulfTension(events) {
  if (!events?.length) return { index: 25, level_ar: "هادئ نسبياً", level_en: "Low / Stable" };

  const isGulfCore = (e) => GULF_CORE_LOCATION_IDS.has(String(e?.location_id || "").toLowerCase());
  const isMenaChokepoint = (e) =>
    Boolean(e?.is_chokepoint) &&
    (e?.region === "mena" || /^(hormuz|bab-el-mandeb|suez|red-sea)$/i.test(String(e?.location_id || "")));

  const gulfCore = events.filter(isGulfCore);
  const menaEvents = events.filter((e) => e.region === "mena" || isGulfCore(e));
  const energyHigh = events.filter((e) => e.category === "energy" && e.severity >= 4).length;

  if (!menaEvents.length) {
    const calm = Math.max(18, Math.min(48, Math.round(24 + energyHigh * 4)));
    return { index: calm, ...tensionLevelFromIndex(calm) };
  }

  const sev5 = menaEvents.filter((e) => e.severity >= 5).length;
  const sev4 = menaEvents.filter((e) => e.severity === 4).length;
  const sev3 = menaEvents.filter((e) => e.severity === 3).length;
  const chokepointHigh = menaEvents.filter((e) => isMenaChokepoint(e) && e.severity >= 4).length;
  const coreHigh = gulfCore.filter((e) => e.severity >= 4).length;

  const raw =
    24 +
    Math.min(34, sev5 * 10) +
    Math.min(20, sev4 * 3.5) +
    Math.min(6, sev3 * 0.8) +
    Math.min(10, chokepointHigh * 5) +
    Math.min(6, coreHigh * 1.5) +
    Math.min(4, energyHigh * 1);

  const index = Math.max(10, Math.min(98, Math.round(raw)));
  return { index, ...tensionLevelFromIndex(index) };
}

function getPriorTensionSnapshot(cumulativeMemory, previousMemory) {
  const runs = Array.isArray(cumulativeMemory?.lastFiveRuns) && cumulativeMemory.lastFiveRuns.length
    ? cumulativeMemory.lastFiveRuns
    : Array.isArray(cumulativeMemory?.runs) && cumulativeMemory.runs.length
      ? cumulativeMemory.runs.slice(-5)
      : [];
  const lastRun = runs.length ? runs[runs.length - 1] : null;
  if (lastRun) {
    return {
      timestamp: lastRun.timestampUtc || lastRun.timestampKsa || "",
      globalTension: Number.isFinite(Number(lastRun.globalTension)) ? Number(lastRun.globalTension) : null,
      gulfTension: Number.isFinite(Number(lastRun.gulfTension)) ? Number(lastRun.gulfTension) : null,
      watchpoints: [],
      executiveSummaryAr: lastRun.executiveSummaryAr || ""
    };
  }
  const prevCycle = previousMemory?.cycles?.length
    ? previousMemory.cycles[previousMemory.cycles.length - 1]
    : null;
  if (prevCycle) {
    return {
      timestamp: prevCycle.timestamp || "",
      globalTension: Number.isFinite(Number(prevCycle.tension_index)) ? Number(prevCycle.tension_index) : null,
      gulfTension: Number.isFinite(Number(prevCycle.gulf_tension)) ? Number(prevCycle.gulf_tension) : null,
      watchpoints: prevCycle.watchpoints || [],
      executiveSummaryAr: ""
    };
  }
  return null;
}

export function buildHeuristicDeepBrief(
  events,
  thinkTankInsights = [],
  previousMemory = null,
  cumulativeMemory = null
) {
  const sorted = [...(events || [])].sort(
    (a, b) =>
      (b.severity - a.severity) ||
      ((b.corroborationCount || b.source_count || 1) - (a.corroborationCount || a.source_count || 1))
  );
  const highSev = sorted.filter((e) => e.severity >= 4);
  const sev5 = sorted.filter((e) => e.severity >= 5);
  const menaEvents = sorted.filter((e) => e.region === "mena");
  const energyEvents = sorted.filter((e) => e.category === "energy");
  const marketEvents = sorted.filter((e) => e.category === "markets");
  const techEvents = sorted.filter((e) => e.category === "tech");
  const geoEvents = sorted.filter((e) => e.category === "geopolitics");
  const newEvents = sorted.filter((e) => e.isNewSinceLastRun !== false);

  const tension = computeTensionIndex(sorted);
  const gulfTension = computeGulfTension(sorted);
  const prior = getPriorTensionSnapshot(cumulativeMemory, previousMemory);

  const tension_delta = prior && Number.isFinite(prior.globalTension)
    ? tension.index - prior.globalTension
    : 0;
  const gulf_tension_delta = prior && Number.isFinite(prior.gulfTension)
    ? gulfTension.index - prior.gulfTension
    : 0;

  const lead1 = sorted[0];
  const leadEnergy = energyEvents[0];
  const leadMarket = marketEvents.find((e) => e.region !== "mena") || marketEvents[0];
  const ttCount = (thinkTankInsights || []).length;

  const what_changed_since_last_run = {
    ar: prior
      ? `تحرك مؤشر التوتر العالمي بمقدار ${tension_delta >= 0 ? `+${tension_delta}` : tension_delta} نقطة إلى ${tension.index}/100 وتوتر الخليج إلى ${gulfTension.index}/100 مع رصد ${newEvents.length} تطوراً جديداً.`
      : `تأسيس القراءة التراكمية الأولى عند توتر عالمي ${tension.index}/100 وتوتر خليجي ${gulfTension.index}/100 عبر ${sorted.length} أحداث موثقة.`,
    en: prior
      ? `Global tension shifted ${tension_delta >= 0 ? `+${tension_delta}` : tension_delta} pts to ${tension.index}/100 (Gulf: ${gulfTension.index}/100) across ${newEvents.length} new verified developments.`
      : `Initial cumulative baseline locked at Global ${tension.index}/100 and Gulf ${gulfTension.index}/100 across ${sorted.length} verified events.`,
    bullets_ar: [
      lead1
        ? `أبرز بؤرة مستجدة: ${lead1.location_ar} — ${lead1.title_ar}`
        : "استمرار الرصد الميداني عبر المسارح الجيوسياسية الرئيسية.",
      leadEnergy
        ? `حساسية الطاقة والممرات: ${leadEnergy.location_ar} — ${leadEnergy.title_ar}`
        : `تقييم مؤشر الخليج عند ${gulfTension.index}/100 (${gulfTension.level_ar}).`,
      `إجمالي الأحداث الموثقة ${sorted.length} (${sev5.length} حرجة S5 و${newEvents.length} جديدة مقارنة بالجلسة السابقة).`
    ],
    bullets_en: [
      lead1
        ? `Lead flashpoint: ${lead1.location_en} — ${lead1.title_en}`
        : "Continuous monitoring across core geopolitical theaters.",
      leadEnergy
        ? `Energy & corridor focus: ${leadEnergy.location_en} — ${leadEnergy.title_en}`
        : `Gulf tension calibrated at ${gulfTension.index}/100 (${gulfTension.level_en}).`,
      `Total verified signals: ${sorted.length} (${sev5.length} Severity-5 and ${newEvents.length} new since last run).`
    ]
  };

  const overall_synthesis = {
    ar: `يرصد مرصد حالياً ${sorted.length} تطوراً استراتيجياً موثقاً (${sev5.length} بؤر حرجة و${highSev.length} أحداث عالية الخطورة) مع تسجيل التوتر العالمي عند ${tension.index}/100 (${tension.level_ar}) وتوتر الخليج عند ${gulfTension.index}/100. يتصدر المشهد ${lead1 ? `تطور ${lead1.location_ar} (${lead1.title_ar})` : "حراك جيوسياسي متعدد المسارح"} بالتوازي مع تفاعل أسواق الطاقة${leadEnergy ? ` حول ${leadEnergy.location_ar}` : ""} والأسواق العالمية${leadMarket ? ` في ${leadMarket.location_ar}` : ""}، وبإسناد تحليلي من ${ttCount} قراءات بحثية حديثة.`,
    en: `Marsad Intel is tracking ${sorted.length} verified developments (${sev5.length} critical shocks and ${highSev.length} high-severity alerts), placing Global Tension at ${tension.index}/100 (${tension.level_en}) and Gulf Tension at ${gulfTension.index}/100 (${gulfTension.level_en}). The cycle is anchored by ${lead1 ? `${lead1.location_en} (${lead1.title_en})` : "multi-theater geopolitical friction"}, intersecting with energy corridor sensitivity${leadEnergy ? ` around ${leadEnergy.location_en}` : ""}, global market repricing${leadMarket ? ` in ${leadMarket.location_en}` : ""}, and ${ttCount} recent think-tank assessments.`
  };

  const formatSignalAr = (e) => (e.title_ar.startsWith(e.location_ar) ? e.title_ar : `${e.location_ar}: ${e.title_ar}`);
  const formatSignalEn = (e) => (e.title_en.startsWith(e.location_en) ? e.title_en : `${e.location_en}: ${e.title_en}`);

  const four_lenses = {
    economic: {
      title_ar: "الزاوية الاقتصادية",
      title_en: "Economic Lens",
      risk_level: energyEvents.some((e) => e.severity >= 4) || marketEvents.some((e) => e.severity >= 4) ? "high" : "elevated",
      headline_ar: leadEnergy
        ? `تسعير علاوة الطاقة والشحن يتصدر معادلة الأسواق قرب ${leadEnergy.location_ar}`
        : "الأسواق العالمية توازن بين مخاطر التضخم والسياسة النقدية",
      headline_en: leadEnergy
        ? `Energy and freight risk premiums lead macro pricing near ${leadEnergy.location_en}`
        : "Global markets balance inflation risk against monetary policy paths",
      analysis_ar: `تسجل غرفة العمليات ${energyEvents.length} إشارات طاقة وشحن و${marketEvents.length} تطورات مالية. تستمر حساسية أسعار النفط الخام وتأمين الناقلات تجاه التوترات الإقليمية، مع انعكاس مباشر على الموازنات الخليجية وتكاليف التجارة الدولية وتوقعات الفائدة.`,
      analysis_en: `Tracking ${energyEvents.length} energy/shipping signals and ${marketEvents.length} market catalysts. Crude benchmarks and maritime war-risk insurance remain highly sensitive to regional escalation, feeding directly into Gulf fiscal cushions, trade costs, and central-bank inflation paths.`,
      signals_ar: [
        leadEnergy ? formatSignalAr(leadEnergy) : "متابعة توازنات النفط والغاز المسال عالمياً",
        leadMarket ? formatSignalAr(leadMarket) : "ترقب مسار الفائدة والأسهم العالمية"
      ],
      signals_en: [
        leadEnergy ? formatSignalEn(leadEnergy) : "Monitoring global crude and LNG supply balances",
        leadMarket ? formatSignalEn(leadMarket) : "Tracking central-bank rate trajectories and equities"
      ]
    },
    military_strategic: {
      title_ar: "الزاوية العسكرية والاستراتيجية",
      title_en: "Military & Strategic Lens",
      risk_level: sev5.length >= 2 ? "critical" : highSev.length >= 4 ? "high" : "elevated",
      headline_ar: lead1
        ? `تصعيد ميداني واختبار لمعادلات الردع في ${lead1.location_ar} والممرات الحيوية`
        : "مراقبة متواصلة لمسارح الردع والممرات البحرية الاستراتيجية",
      headline_en: lead1
        ? `Escalation dynamics and deterrence tested around ${lead1.location_en} and key corridors`
        : "Continuous monitoring of deterrence postures and maritime chokepoints",
      analysis_ar: `تبرز ${sev5.length} نقاط ساخنة من الدرجة الخامسة ضمن ${geoEvents.length} ملفات أمنية وجيوسياسية. يتركز الثقل العسكري على أمن البنية التحتية الحيوية والممرات البحرية (هرمز وباب المندب والسويس وتايوان)، مع تحولات في الانتشار الدفاعي والردع غير المتماثل.`,
      analysis_en: `${sev5.length} Severity-5 flashpoints stand out across ${geoEvents.length} security developments. Operational focus centers on critical infrastructure defense and maritime chokepoint security (Hormuz, Bab el-Mandeb, Suez, Taiwan Strait), testing asymmetric deterrence thresholds.`,
      signals_ar: sorted.slice(0, 2).map(formatSignalAr),
      signals_en: sorted.slice(0, 2).map(formatSignalEn)
    },
    social: {
      title_ar: "الزاوية الاجتماعية والإنسانية",
      title_en: "Social & Humanitarian Lens",
      risk_level: menaEvents.filter((e) => e.severity >= 4).length >= 3 ? "high" : "elevated",
      headline_ar: "تنامي الضغوط المعيشية والإنسانية وتأثر الرأي العام بتكاليف الطاقة والأمن",
      headline_en: "Rising cost-of-living, humanitarian pressure, and public sentiment sensitivity",
      analysis_ar: `تنعكس التوترات الميدانية واضطرابات سلاسل الإمداد على الأمن المدني وتكاليف المعيشة في بؤر النزاع ومحيطها، مع حساسية مرتفعة في الرأي العام تجاه التضخم الغذائي والطاقة وضغوط النزوح والخدمات الأساسية.`,
      analysis_en: `Escalation and supply-chain friction translate into civilian safety concerns, displacement pressures in conflict zones, and heightened public sensitivity to food, fuel, and utility inflation across importing economies.`,
      signals_ar: [
        menaEvents[0] ? `متابعة الأثر المدني والمعيشي حول ${menaEvents[0].location_ar}` : "رصد مؤشرات الاستقرار الاجتماعي وتكاليف المعيشة",
        "حساسية سلاسل الغذاء والطاقة أمام تقلبات الشحن والتأمين"
      ],
      signals_en: [
        menaEvents[0] ? `Monitoring civilian & living-cost spillover near ${menaEvents[0].location_en}` : "Tracking domestic stability and living-cost indicators",
        "Food and fuel affordability exposed to freight and energy volatility"
      ]
    },
    diplomatic_political: {
      title_ar: "الزاوية الدبلوماسية والسياسية",
      title_en: "Diplomatic & Political Lens",
      risk_level: highSev.length >= 3 ? "high" : "elevated",
      headline_ar: "سباق بين قنوات الوساطة الإقليمية وإعادة تموضع التحالفات والعقوبات",
      headline_en: "Race between regional mediation channels, alliance realignments, and sanctions",
      analysis_ar: `تتكثف المشاورات بين العواصم الخليجية والغربية والآسيوية لاحتواء التصعيد ومنع اتساع المواجهة، في وقت تشير فيه تحليلات مراكز الأبحاث (${ttCount} تقارير) إلى تقاطع ملفات العقوبات والتجارة والتوازنات السياسية الداخلية في القرار الاستراتيجي.`,
      analysis_en: `Intensive consultations across Gulf, Western, and Asian capitals aim to contain horizontal escalation. Think-tank assessments (${ttCount} pieces tracked) highlight the intersection of sanctions leverage, trade diplomacy, and domestic political constraints.`,
      signals_ar: [
        thinkTankInsights[0] ? `رؤية ${thinkTankInsights[0].center_ar}: ${thinkTankInsights[0].title_ar}` : "تكثيف قنوات الوساطة الإقليمية والدولية",
        "تقاطع سياسات العقوبات والرسوم الجمركية مع التوازنات الدولية"
      ],
      signals_en: [
        thinkTankInsights[0] ? `${thinkTankInsights[0].center_en}: ${thinkTankInsights[0].title_en}` : "Active regional and international mediation tracks",
        "Sanctions and trade policy shaping strategic alliance cohesion"
      ]
    }
  };

  const prevWatchpoints = prior?.watchpoints || [];
  const calibration_review = prior
    ? {
        summary_ar: `مقارنة بالدورة السابقة، تحرك التوتر العالمي بمقدار ${tension_delta >= 0 ? `+${tension_delta}` : tension_delta} نقطة إلى ${tension.index}/100 والخليجي إلى ${gulfTension.index}/100، مع تحديث نقاط المراقبة ومراجعة التوقعات المفتوحة.`,
        summary_en: `Compared with the prior cycle, Global Tension moved ${tension_delta >= 0 ? `+${tension_delta}` : tension_delta} pts to ${tension.index}/100 and Gulf Tension to ${gulfTension.index}/100, with active watchpoints and open forecasts recalibrated.`,
        confirmed: prevWatchpoints.slice(0, 2).map((w) => ({
          ar: `تأكد استمرار مسار المراقبة: ${w.ar}`,
          en: `Confirmed active watchpoint: ${w.en}`
        })),
        shifted: [
          {
            ar: lead1 ? `تحول الثقل الفوري نحو ${lead1.location_ar} مع تسجيل ${lead1.corroborationCount || lead1.source_count || 1} مصادر متقاطعة.` : "تبدل نسبي في أولويات التصعيد الإقليمي.",
            en: lead1 ? `Immediate focus shifted toward ${lead1.location_en} with ${lead1.corroborationCount || lead1.source_count || 1} corroborating sources.` : "Relative rotation in regional escalation priority."
          }
        ],
        invalidated: [],
        watchpoints: sorted.slice(0, 3).map((e) => ({
          ar: `مراقبة تطورات ${e.location_ar} (${e.category === "energy" ? "طاقة وشحن" : "أمن وجيوسياسة"}) خلال الـ24 ساعة القادمة.`,
          en: `Monitor ${e.location_en} (${e.category}) trajectory over the next 24 hours.`
        })),
        open_hypotheses: [
          {
            ar: "بقاء علاوة المخاطر في أسواق الطاقة والشحن البحري مرتفعة ما لم تتراجع وتيرة الهجمات الإقليمية.",
            en: "Energy and maritime risk premiums remain elevated unless regional strike cadence subsides.",
            confidence: 76
          },
          {
            ar: "تكثيف المسارات الدبلوماسية الخليجية والدولية لاحتواء توسع رقعة التصعيد.",
            en: "Gulf and international diplomatic channels intensify to prevent horizontal escalation.",
            confidence: 71
          }
        ]
      }
    : {
        summary_ar: `دورة التأسيس للذاكرة التراكمية (التوتر العالمي: ${tension.index}/100، الخليجي: ${gulfTension.index}/100). تم تثبيت المسارات النشطة والتوقعات الاستراتيجية للمعايرة الآلية في التحديثات القادمة.`,
        summary_en: `Initial calibration baseline established (Global: ${tension.index}/100, Gulf: ${gulfTension.index}/100). Active storylines and strategic forecasts locked into rolling memory for next-cycle verification.`,
        confirmed: [],
        shifted: [],
        invalidated: [],
        watchpoints: sorted.slice(0, 3).map((e) => ({
          ar: `نقطة مراقبة: تطورات ${e.location_ar} وتداعياتها على الأسواق والممرات.`,
          en: `Watchpoint: ${e.location_en} developments and market/corridor spillover.`
        })),
        open_hypotheses: [
          {
            ar: "استمرار ارتباط تسعير النفط والشحن بمستوى التوتر في هرمز وباب المندب.",
            en: "Crude and shipping freight remain tightly coupled to Hormuz and Bab el-Mandeb tension levels.",
            confidence: 78
          },
          {
            ar: "تصاعد التنافس التكنولوجي والتجاري بين واشنطن وبكين ينعكس على سلاسل أشباه الموصلات.",
            en: "US-China strategic tech and trade friction continues to reshape semiconductor supply chains.",
            confidence: 72
          }
        ]
      };

  const openForecastsPrior = Array.isArray(cumulativeMemory?.openForecasts)
    ? cumulativeMemory.openForecasts.filter((f) => f && f.forecastId && String(f.status || "PENDING").toUpperCase() === "PENDING")
    : [];

  const forecast_grades = openForecastsPrior.slice(0, 8).map((f) => ({
    forecastId: f.forecastId,
    status: "PENDING",
    evidenceUrl: "",
    note_ar: "لا يزال التوقع قيد المتابعة الميدانية بانتظار تأكيد إضافي.",
    note_en: "Forecast remains open pending further corroborating signals.",
    urlVerified: false
  }));

  const open_forecasts = [
    {
      claim: leadEnergy
        ? `استمرار تقلبات علاوة الشحن وأسعار الطاقة قرب ${leadEnergy.location_ar} خلال الـ48 ساعة القادمة.`
        : "استمرار تقلبات علاوة المخاطر في أسواق النفط والممرات البحرية خلال الـ48 ساعة القادمة.",
      claim_en: leadEnergy
        ? `Energy and freight risk premiums around ${leadEnergy.location_en} remain elevated over the next 48 hours.`
        : "Oil and maritime chokepoint risk premiums remain elevated over the next 48 hours.",
      region: leadEnergy?.region || "mena",
      horizonHours: 48,
      confidence: 74
    },
    {
      claim: menaEvents[0]
        ? `تصاعد التحركات الدبلوماسية والأمنية المرتبطة بتطورات ${menaEvents[0].location_ar} خلال الـ72 ساعة القادمة.`
        : "استمرار المساعي الدبلوماسية الخليجية والدولية لاحتواء التصعيد الإقليمي خلال الـ72 ساعة القادمة.",
      claim_en: menaEvents[0]
        ? `Diplomatic and security activity tied to ${menaEvents[0].location_en} intensifies over the next 72 hours.`
        : "Gulf and international diplomatic efforts continue to contain regional escalation over the next 72 hours.",
      region: "mena",
      horizonHours: 72,
      confidence: 70
    },
    {
      claim: leadMarket
        ? `استمرار تسعير الأسواق في ${leadMarket.location_ar} لعلاوة المخاطر الجيوسياسية والتضخم خلال الـ48 ساعة القادمة.`
        : "تذبذب الأسواق العالمية بين مخاطر التضخم وتحوطات الملاذات الآمنة خلال الـ48 ساعة القادمة.",
      claim_en: leadMarket
        ? `Markets in ${leadMarket.location_en} continue pricing geopolitical risk premiums over the next 48 hours.`
        : "Global equities and safe-haven assets remain sensitive to geopolitical shocks over the next 48 hours.",
      region: leadMarket?.region || "global",
      horizonHours: 48,
      confidence: 68
    }
  ];

  const bullets = [];
  if (highSev[0]) {
    bullets.push({
      tag_ar: "الأولوية القصوى",
      tag_en: "Top Priority",
      severity: highSev[0].severity,
      ar: `أعلى بؤرة تصعيد حالياً في ${highSev[0].location_ar}: ${highSev[0].title_ar}`,
      en: `Highest-priority flashpoint in ${highSev[0].location_en}: ${highSev[0].title_en}`
    });
  }
  if (menaEvents[0]) {
    bullets.push({
      tag_ar: "الخليج والشرق الأوسط",
      tag_en: "Gulf & MENA",
      severity: menaEvents[0].severity,
      ar: `رصد ${menaEvents.length} حدثاً نشطاً في الشرق الأوسط والخليج، أبرزها في ${menaEvents[0].location_ar}: ${menaEvents[0].title_ar}`,
      en: `${menaEvents.length} active MENA/Gulf signals tracked; lead development in ${menaEvents[0].location_en}: ${menaEvents[0].title_en}`
    });
  }
  if (energyEvents[0]) {
    bullets.push({
      tag_ar: "الطاقة والممرات البحرية",
      tag_en: "Energy & Maritime",
      severity: energyEvents[0].severity,
      ar: `قطاع الطاقة والشحن (${energyEvents.length} إشارات) يتفاعل مع تطورات ${energyEvents[0].location_ar}: ${energyEvents[0].title_ar}`,
      en: `Energy & shipping desk (${energyEvents.length} signals) reacting to ${energyEvents[0].location_en}: ${energyEvents[0].title_en}`
    });
  }
  if (leadMarket) {
    bullets.push({
      tag_ar: "الأسواق العالمية",
      tag_en: "Global Markets",
      severity: leadMarket.severity,
      ar: `الأسواق والمؤشرات المالية (${marketEvents.length} تقارير) تركز على ${leadMarket.location_ar}: ${leadMarket.title_ar}`,
      en: `Global markets (${marketEvents.length} reports) pricing developments in ${leadMarket.location_en}: ${leadMarket.title_en}`
    });
  }
  const fifth = techEvents[0] || geoEvents[1] || sorted[4] || sorted[0];
  if (fifth) {
    bullets.push({
      tag_ar: fifth.category === "tech" ? "التقنية الاستراتيجية" : "التوازن الدولي",
      tag_en: fifth.category === "tech" ? "Strategic Tech" : "Global Balance",
      severity: fifth.severity,
      ar: `تقاطع التطورات الدولية (${sorted.length} حدثاً موثقاً) يبرز تحركاً في ${fifth.location_ar}: ${fifth.title_ar}`,
      en: `Across ${sorted.length} curated high-signal clusters, secondary watchpoint in ${fifth.location_en}: ${fifth.title_en}`
    });
  }
  while (bullets.length < 5 && sorted[bullets.length]) {
    const ev = sorted[bullets.length];
    bullets.push({
      tag_ar: "رصد مباشر",
      tag_en: "Live Signal",
      severity: ev.severity,
      ar: `متابعة في ${ev.location_ar}: ${ev.title_ar}`,
      en: `Monitoring ${ev.location_en}: ${ev.title_en}`
    });
  }

  // v3.5.1: Never fabricate template causal arcs (e.g. Sanaa <-> Belgrade); causal arcs come strictly from verified AI Pass 2/3.
  const connections = [];

  const highEnergy = energyEvents.some((e) => e.severity >= 4);
  const chokepointAlert = (events || []).some((e) => e.is_chokepoint && e.severity >= 3);
  const highGeo = geoEvents.filter((e) => e.severity >= 4).length;
  const highMena = menaEvents.some((e) => e.severity >= 4);

  const macro_matrix = [
    {
      sector_id: "oil_energy",
      name_ar: "النفط والطاقة",
      name_en: "Oil & Energy",
      direction: highEnergy || chokepointAlert ? "up" : energyEvents.length >= 4 ? "volatile" : "neutral",
      rationale_ar: highEnergy || chokepointAlert
        ? "علاوة مخاطر جيوسياسية تدعم أسعار الخام مع ترقب إمدادات الممرات الحيوية."
        : "توازن حذر في أسواق الطاقة مع متابعة إشارات العرض والطلب ومخرجات أوبك+.",
      rationale_en: highEnergy || chokepointAlert
        ? "Geopolitical risk premium supporting crude benchmarks amid chokepoint sensitivity."
        : "Cautious energy balance tracking supply-demand cues and OPEC+ signals."
    },
    {
      sector_id: "global_shipping",
      name_ar: "الشحن البحري",
      name_en: "Global Shipping",
      direction: chokepointAlert ? "volatile" : energyEvents.length >= 3 ? "up" : "neutral",
      rationale_ar: chokepointAlert
        ? "تقلبات في تكاليف التأمين ومسارات الشحن قرب الممرات الاستراتيجية."
        : "استقرار نسبي في المسارات البحرية مع متابعة حركة الناقلات والتجارة العالمية.",
      rationale_en: chokepointAlert
        ? "Elevated war-risk insurance and rerouting sensitivity near strategic chokepoints."
        : "Steady maritime transit with active monitoring of tanker flows and freight rates."
    },
    {
      sector_id: "gold",
      name_ar: "الذهب",
      name_en: "Gold",
      direction: highGeo >= 2 ? "up" : highGeo >= 1 ? "volatile" : "neutral",
      rationale_ar: highGeo >= 2
        ? "إقبال تحوطي على الملاذات الآمنة مدفوع بتصاعد البؤر الجيوسياسية."
        : "تداول متماسك للذهب بين تحوطات المخاطر وتوقعات العوائد الحقيقية.",
      rationale_en: highGeo >= 2
        ? "Safe-haven demand bid higher by elevated multi-theater geopolitical alerts."
        : "Range-bound bullion balancing geopolitical hedging against real-yield expectations."
    },
    {
      sector_id: "global_markets",
      name_ar: "الأسواق العالمية",
      name_en: "Global Markets",
      direction: highGeo >= 2 || marketEvents.some((e) => e.severity >= 4) ? "volatile" : "neutral",
      rationale_ar: marketEvents.length > 0
        ? "تباين شهية المخاطرة عالمياً مع تقييم بيانات التضخم والسياسات التجارية."
        : "تداولات متوازنة في البورصات الرئيسية بانتظار محفزات اقتصادية جديدة.",
      rationale_en: marketEvents.length > 0
        ? "Mixed global risk appetite weighing inflation cues, rates, and trade headlines."
        : "Balanced equity positioning awaiting fresh macroeconomic catalysts."
    },
    {
      sector_id: "mena_gulf",
      name_ar: "الخليج والمنطقة",
      name_en: "MENA / Gulf",
      direction: highMena ? "volatile" : menaEvents.length >= 3 ? "up" : "neutral",
      rationale_ar: highMena
        ? "يقظة إقليمية عالية مع توازن بين عوائد الطاقة ومخاطر التصعيد المحيطة."
        : "زخم استثماري وطاقوي خليجي مستقر مع متابعة التطورات الإقليمية المحيطة.",
      rationale_en: highMena
        ? "Heightened regional vigilance balancing energy windfalls against peripheral escalation."
        : "Resilient Gulf capital and energy momentum amid ongoing regional monitoring."
    }
  ];

  return {
    global_tension: tension.index,
    gulf_tension: gulfTension.index,
    tension_index: tension.index,
    tension_delta,
    gulf_tension_delta,
    tension_level_ar: tension.level_ar,
    tension_level_en: tension.level_en,
    gulf_tension_level_ar: gulfTension.level_ar,
    gulf_tension_level_en: gulfTension.level_en,
    what_changed_since_last_run,
    overall_synthesis,
    four_lenses,
    calibration_review,
    executive_brief: bullets.slice(0, 5),
    connections: connections.slice(0, 6),
    macro_matrix,
    forecast_grades,
    open_forecasts
  };
}

export const MAX_OPEN_FORECASTS = 8;
export const MAX_SCHEDULED_DELTA = 6;
export const MAX_FLASH_DELTA_UP = 12;
export const MIN_ANCHORED_TENSION = 15;
export const MAX_ANCHORED_TENSION = 98;

/**
 * v3.5 Anchored Anti-Whipsaw Tension Calculator:
 * - SCHEDULED_BRIEF: delta clamped strictly to [-6, +6]
 * - FLASH_CRISIS: delta clamped to [-6, +12]
 * - Final score clamped to [15, 98]
 */
export function computeAnchoredTension({
  prevScore = 55,
  proposedDelta = 0,
  runMode = EXECUTION_MODES.SCHEDULED_BRIEF
} = {}) {
  const base = Number.isFinite(Number(prevScore))
    ? Math.max(MIN_ANCHORED_TENSION, Math.min(MAX_ANCHORED_TENSION, Math.round(Number(prevScore))))
    : 55;
  const maxUp = runMode === EXECUTION_MODES.FLASH_CRISIS ? MAX_FLASH_DELTA_UP : MAX_SCHEDULED_DELTA;
  const maxDown = -MAX_SCHEDULED_DELTA;
  const rawDelta = Number.isFinite(Number(proposedDelta)) ? Math.round(Number(proposedDelta)) : 0;
  const clampedDelta = Math.max(maxDown, Math.min(maxUp, rawDelta));
  const nextScore = Math.max(MIN_ANCHORED_TENSION, Math.min(MAX_ANCHORED_TENSION, base + clampedDelta));
  return {
    score: nextScore,
    delta: nextScore - base,
    clampedDelta
  };
}

export function isOverdueForecast(forecast, nowMs = Date.now()) {
  if (!forecast || String(forecast.status || "PENDING").toUpperCase() !== "PENDING") return false;
  const createdMs = new Date(forecast.createdAtUtc || forecast.created_at_utc || 0).getTime();
  if (!Number.isFinite(createdMs) || createdMs <= 0) return false;
  const horizonMs = Math.max(6, Number(forecast.horizonHours || forecast.horizon_hours) || 48) * 3600 * 1000;
  return nowMs > createdMs + horizonMs;
}

const VAGUE_FORECAST_PATTERNS = [
  /تستمر الأسواق في تسعير/i,
  /استمرار تسعير الأسواق في/i,
  /تواصل الأسواق تقييم/i,
  /تصاعد التحركات الدبلوماسية والأمنية المرتبطة بتطورات/i,
  /استمرار التوترات في/i,
  /markets (?:in .+ )?continue pricing/i,
  /diplomatic and security activity tied to/i,
  /investors remain cautious/i,
  /سنغافورة.*بروكسل|بروكسل.*سنغافورة|singapore.*brussels/i
];

export function isVagueFillerForecast(claim = "", claimEn = "") {
  const combined = `${claim} ${claimEn}`.trim();
  if (combined.length < 18) return true;
  return VAGUE_FORECAST_PATTERNS.some((re) => re.test(combined));
}

function clipArabicSentence(text, maxLen = 140) {
  return smartSentenceTrim(text, maxLen);
}

const BANNED_GULF_IMPACT_BOILERPLATE_RE =
  /دوافع الأطراف تتقاطع عند أمن الطاقة|أثر مباشر على أمن الخليج وعلاوة مخاطر الطاقة والملاحة|تقاطع مباشر مع حسابات الردع وأمن الطاقة والملاحة في الخليج|تأثير غير مباشر على الأسواق العالمية والخليجية/i;

function isGenericGulfFiller(text = "") {
  const clean = String(text || "").trim();
  if (!clean || clean.length < 12) return true;
  return BANNED_GULF_IMPACT_BOILERPLATE_RE.test(clean);
}

function capTightHorizonConfidence(confidence, horizonHours) {
  const raw = Math.round(Number(confidence) || 62);
  if ((Number(horizonHours) || 48) <= 48) {
    return Math.max(55, Math.min(70, raw));
  }
  return Math.max(45, Math.min(82, raw));
}

function buildDefaultCoreDossiers(events = []) {
  return [...(events || [])]
    .filter((e) => e && !e.excludeFromMap && !e.is_opinion)
    .sort(
      (a, b) =>
        (Number(b.severity) || 0) - (Number(a.severity) || 0) ||
        (Number(b.corroborationCount || b.source_count || 1) - Number(a.corroborationCount || a.source_count || 1))
    )
    .slice(0, 4)
    .map((e, idx) => {
      const fullSignal = smartSentenceTrim(
        sanitizeArabicText(
          e.summary_ar,
          `تطور ميداني موثق في ${e.location_ar || "المنطقة"} يستند إلى مصادر متقاطعة.`
        ),
        160
      );
      const isDirectGulf = Boolean(e.is_gulf_impact || e.region === "mena" || e.category === "energy");
      return {
        id: `dossier-${idx + 1}`,
        title_ar: stripRedundantCityPrefix(
          sanitizeArabicText(e.title_ar, `تطور استراتيجي في ${e.location_ar || "المنطقة"}`),
          e.location_ar,
          e.location_en
        ),
        title_en: stripRedundantCityPrefix(
          String(e.title_en || e.location_en || "Strategic Dossier").trim(),
          e.location_ar,
          e.location_en
        ),
        reality_vs_noise_short: smartSentenceTrim(fullSignal, 138),
        gulf_impact_level: isDirectGulf ? "medium" : "low",
        gulf_impact_short: "",
        signal_vs_noise_ar: fullSignal,
        incentives_and_gulf_impact_ar: "",
        event_id: e.id || e.eventId || "",
        location_ar: e.location_display_ar || e.location_ar || "",
        source_name: e.sourceName || e.sources?.[0]?.source_ar || e.sources?.[0]?.source_en || "مصدر موثق",
        source_tier: e.sourceTier || "T2",
        source_url: e.sourceUrl || e.sources?.[0]?.url || "",
        published_time_ksa: e.publishedTimeKsaShort || e.publishedAtKsa || "",
        corroboration_count: Number(e.corroborationCount || e.source_count || 1)
      };
    });
}

function buildDefaultSignposts(events = []) {
  const top = [...(events || [])]
    .filter((e) => e && !e.is_opinion)
    .sort((a, b) => (Number(b.severity) || 0) - (Number(a.severity) || 0))
    .slice(0, 3);
  const out = top.map((e) => ({
    ar: `مراقبة أي تغيّر ميداني أو رسمي في ملف ${e.location_ar || "الخليج"} خلال 72 ساعة وتأثيره على الشحن وأسعار الخام.`,
    en: `Monitor concrete operational or diplomatic shifts in ${e.location_en || "the Gulf"} over the next 72 hours.`
  }));
  while (out.length < 3) {
    out.push({
      ar: "مراقبة أسعار التأمين البحري وحركة الناقلات في هرمز وباب المندب خلال 72 ساعة.",
      en: "Track maritime war-risk insurance premiums and tanker transit volumes across Hormuz and Bab al-Mandab."
    });
  }
  return out.slice(0, 3);
}

/**
 * Pass 2 — Cumulative Longitudinal Analysis (Marsad Intel v4.0):
 * - Zero AI Math: receives pre-computed immutable `canonicalMetrics` as read-only context.
 * - Kill-Switch on Total AI Failure: NEVER emits carried_forward or legacy v2 boilerplate.
 * - Anti-Slop Editorial Gate: concise complete sentences, explicit `gulf_impact_level`,
 *   capped 55-70% confidence on tight 48h calls, and forced overdue forecast grading.
 */
export async function runDeepBrief(events, {
  thinkTankInsights = [],
  previousMemory = null,
  cumulativeMemory = null,
  calibrationLessons = [],
  canonicalMetrics = null,
  runMode = EXECUTION_MODES.SCHEDULED_BRIEF,
  nowMs = Date.now(),
  urlWhitelist = null,
  apiKey = process.env.GEMINI_API_KEY,
  deepModel = process.env.GEMINI_PRIMARY_MODEL || DEFAULT_DEEP_MODEL,
  modelsOverride = null,
  thinkingLevel = "HIGH",
  modelThinkingLevels = null,
  tier = "pass2_longitudinal",
  session = null,
  paceMs = undefined,
  backoffMs = undefined,
  fetchImpl = fetch
} = {}) {
  const heuristic = buildHeuristicDeepBrief(events, thinkTankInsights, previousMemory, cumulativeMemory);
  const prior = getPriorTensionSnapshot(cumulativeMemory, previousMemory);

  // Single Source of Truth deterministic metrics (NEVER overwritten by LLM)
  const lockedGlobal = Number.isFinite(Number(canonicalMetrics?.global_score))
    ? Math.round(Number(canonicalMetrics.global_score))
    : heuristic.global_tension;
  const lockedGulf = Number.isFinite(Number(canonicalMetrics?.gulf_score))
    ? Math.round(Number(canonicalMetrics.gulf_score))
    : heuristic.gulf_tension;
  const ma7Global = Number.isFinite(Number(canonicalMetrics?.global_7d_avg))
    ? Math.round(Number(canonicalMetrics.global_7d_avg))
    : (Number.isFinite(Number(cumulativeMemory?.baseline7dGlobal))
      ? Math.round(Number(cumulativeMemory.baseline7dGlobal))
      : lockedGlobal);
  const ma7Gulf = Number.isFinite(Number(canonicalMetrics?.gulf_7d_avg))
    ? Math.round(Number(canonicalMetrics.gulf_7d_avg))
    : (Number.isFinite(Number(cumulativeMemory?.baseline7dGulf))
      ? Math.round(Number(cumulativeMemory.baseline7dGulf))
      : lockedGulf);
  const lockedGlobalDelta7d = Number.isFinite(Number(canonicalMetrics?.global_delta_7d))
    ? Math.round(Number(canonicalMetrics.global_delta_7d))
    : lockedGlobal - ma7Global;
  const lockedGulfDelta7d = Number.isFinite(Number(canonicalMetrics?.gulf_delta_7d))
    ? Math.round(Number(canonicalMetrics.gulf_delta_7d))
    : lockedGulf - ma7Gulf;
  const lockedTensionDelta = Number.isFinite(Number(canonicalMetrics?.tension_delta))
    ? Math.round(Number(canonicalMetrics.tension_delta))
    : (prior && Number.isFinite(prior.globalTension) ? lockedGlobal - prior.globalTension : 0);
  const lockedGulfTensionDelta = Number.isFinite(Number(canonicalMetrics?.gulf_tension_delta))
    ? Math.round(Number(canonicalMetrics.gulf_tension_delta))
    : (prior && Number.isFinite(prior.gulfTension) ? lockedGulf - prior.gulfTension : 0);
  const lockedVerifiedCount = Number.isFinite(Number(canonicalMetrics?.verified_count))
    ? Number(canonicalMetrics.verified_count)
    : (events || []).length;
  const lockedCriticalCount = Number.isFinite(Number(canonicalMetrics?.critical_count))
    ? Number(canonicalMetrics.critical_count)
    : (events || []).filter((e) => Number(e.severity) >= 5).length;
  const lockedHighCount = Number.isFinite(Number(canonicalMetrics?.high_count))
    ? Number(canonicalMetrics.high_count)
    : (events || []).filter((e) => Number(e.severity) === 4).length;

  const defaultDossiers = buildDefaultCoreDossiers(events);
  const defaultSignposts = buildDefaultSignposts(events);

  /**
   * v4.0 KILL-SWITCH on Total AI Failure:
   * Never publish legacy carried_forward or heuristic slop. Return clean failure diagnostics.
   */
  const buildKillSwitchOutput = (attempts, modelErrors, reason) => ({
    ok: false,
    aiFailed: true,
    failureReason: reason,
    scoreStatus: "ai_failed",
    aiMode: "ai_failed",
    activeDeepModel: null,
    global_tension: lockedGlobal,
    gulf_tension: lockedGulf,
    tension_index: lockedGlobal,
    tension_delta: lockedTensionDelta,
    gulf_tension_delta: lockedGulfTensionDelta,
    ma7Global,
    ma7Gulf,
    attempts,
    modelErrors
  });

  const activeSession = session || createModelSession({
    paceMs: paceMs ?? DEFAULT_PACE_MS,
    backoffMs: backoffMs ?? DEFAULT_BACKOFF_MS
  });

  const models = Array.isArray(modelsOverride) && modelsOverride.length
    ? modelsOverride.map((m) => assertValidGeminiModel(m))
    : buildModelChain(deepModel, DEEP_FALLBACK_CHAIN, activeSession.winningDeepModel);

  if (!apiKey || !events?.length) {
    return buildKillSwitchOutput(
      [{ tier, model: models[0], status: 0, reason: !apiKey ? "GEMINI_API_KEY not configured" : "No events" }],
      [{ tier, model: models[0], status: 0, reason: !apiKey ? "GEMINI_API_KEY not configured" : "No events" }],
      !apiKey ? "missing_api_key" : "empty_events"
    );
  }

  const operationalEvents = [...events].filter((e) => e && !e.is_opinion);
  const eventPool = operationalEvents.length >= 5 ? operationalEvents : [...events];

  const topEvents = eventPool
    .sort(
      (a, b) =>
        ((b.is_gulf_impact && b.is_kinetic ? 1 : 0) - (a.is_gulf_impact && a.is_kinetic ? 1 : 0)) ||
        (b.severity - a.severity) ||
        ((b.corroborationCount || b.source_count || 1) - (a.corroborationCount || a.source_count || 1))
    )
    .slice(0, 40)
    .map((e) => ({
      id: e.id,
      title_en: e.title_en,
      title_ar: e.title_ar,
      category: e.category,
      severity: e.severity,
      region: e.region,
      location_id: e.location_id,
      location_ar: e.location_display_ar || e.location_ar,
      location_en: e.location_display_en || e.location_en,
      origin_location: e.origin_location?.name_ar || null,
      impact_location: e.impact_location?.name_ar || e.location_ar || null,
      is_gulf_impact: Boolean(e.is_gulf_impact),
      lat: e.lat,
      lng: e.lng,
      sourceName: e.sourceName || e.sources?.[0]?.source_ar || e.sources?.[0]?.source_en || "",
      sourceTier: e.sourceTier || "T2",
      publishedTimeKsaShort: e.publishedTimeKsaShort || "",
      corroborationCount: e.corroborationCount || e.source_count || 1,
      isNewSinceLastRun: e.isNewSinceLastRun !== false,
      sourceUrl: e.sourceUrl || e.sources?.[0]?.url || ""
    }));

  const topThinkTanks = (thinkTankInsights || []).slice(0, 12).map((tt) => ({
    id: tt.id,
    center: tt.center_en,
    sourceTier: tt.sourceTier || "T1",
    bias: tt.region_bias,
    title: tt.title_en,
    takeaway: tt.takeaway_en || tt.snippet,
    url: tt.url || ""
  }));

  const lastFiveRuns = (
    Array.isArray(cumulativeMemory?.lastFiveRuns) && cumulativeMemory.lastFiveRuns.length
      ? cumulativeMemory.lastFiveRuns
      : Array.isArray(cumulativeMemory?.runs)
        ? cumulativeMemory.runs.slice(-5)
        : []
  ).map((r) => ({
    runId: r.runId,
    timestampKsa: r.timestampKsa || r.timestampUtc,
    runMode: r.runMode || EXECUTION_MODES.SCHEDULED_BRIEF,
    globalTension: r.globalTension,
    gulfTension: r.gulfTension,
    tensionDelta: r.tensionDelta,
    topHotspots: r.topHotspots || [],
    executiveSummaryAr: r.executiveSummaryAr || ""
  }));

  const rawOpenForecasts = (
    Array.isArray(cumulativeMemory?.openForecasts) ? cumulativeMemory.openForecasts : []
  ).filter((f) => f && f.forecastId && String(f.status || "PENDING").toUpperCase() === "PENDING");

  const overdueForecasts = rawOpenForecasts.filter((f) => isOverdueForecast(f, nowMs));
  const activeOpenForecasts = rawOpenForecasts.filter((f) => !isOverdueForecast(f, nowMs));

  const openForecasts = [...overdueForecasts, ...activeOpenForecasts]
    .slice(0, 14)
    .map((f) => ({
      forecastId: f.forecastId,
      createdAtUtc: f.createdAtUtc || "",
      claim: f.claim,
      claim_en: f.claim_en || "",
      actor: f.actor || "",
      falsificationCondition: f.falsificationCondition || "",
      region: f.region || "mena",
      horizonHours: f.horizonHours || 48,
      confidence: f.confidence || 65,
      status: f.status || "PENDING",
      isOverdue: isOverdueForecast(f, nowMs)
    }));

  const rollingLessons = (Array.isArray(calibrationLessons) ? calibrationLessons : [])
    .slice(-12)
    .map((l) => ({
      lessonId: l.lessonId,
      outcome: l.outcome,
      biasPattern: l.biasPattern,
      ruleForFutureRuns: l.ruleForFutureRuns
    }));

  const immutableMetricsContext = {
    READ_ONLY_DO_NOT_RECOMPUTE: true,
    verified_count: lockedVerifiedCount,
    critical_count: lockedCriticalCount,
    high_count: lockedHighCount,
    gulf_score: lockedGulf,
    global_score: lockedGlobal,
    gulf_7d_avg: ma7Gulf,
    global_7d_avg: ma7Global,
    gulf_delta_7d: lockedGulfDelta7d,
    global_delta_7d: lockedGlobalDelta7d,
    alert_header_ar: canonicalMetrics?.alert_header_ar || "📡 الرصد الاستراتيجي الدوري"
  };

  const memoryContext = {
    runMode,
    canonical_metrics_read_only: immutableMetricsContext,
    lastFiveRuns,
    forecastAccuracyPct: cumulativeMemory?.forecastAccuracyPct ?? null,
    activeDossiers: (cumulativeMemory?.activeDossiers || []).slice(0, 8),
    openForecastsCount: activeOpenForecasts.length,
    overdueForecastsCount: overdueForecasts.length,
    openForecasts,
    rollingCalibrationLessons: rollingLessons
  };

  const prompt = `أنت المستشار الاستراتيجي الخاص لمكتب «مرصد» (Marsad Intel v4.0 — Personal Realist Strategic Desk) — المرحلة الثانية.
تُكتب هذه المذكرة بصفة خاصة وحصرية لمستخدم واحد يتبنى مدرسة الواقعية السياسية الرصينة (أمن السعودية والخليج، الطاقة، والممرات البحرية):
- برودة تحليلية صارمة: صفر تهويل إعلامي، صفر عموميات إنشائية، صفر جمل حشو متكررة.
- فصل قاطع بين «الضجيج الإعلامي» (Noise/Rhetoric) وبين «الفعل الميداني والاستراتيجي الصلب» (Hard Signal).
- الأرقام الواردة في canonical_metrics_read_only نهائية ومحسوبة برمجياً (الخليج: ${lockedGulf}، العالمي: ${lockedGlobal}، الأحداث الموثقة: ${lockedVerifiedCount}، الحرجة: ${lockedCriticalCount}، عالية الخطورة: ${lockedHighCount}) — يُحظر تماماً تغييرها أو اختراع أرقام مخالفة لها في النص.

Return STRICT JSON matching this EXACT schema:
{
  "delta_justification_ar": "جملة واحدة هيكلية (≤ 18 كلمة) تبرر موقع المؤشر الحالي مقارنة بمتوسط 7 أيام.",
  "bluf": {
    "ar": "الخلاصة الحاكمة في جملتين مكتملتين وحادتين فقط (حد أقصى 45 كلمة — لا تقطع الجمل ولا تستخدم حشواً).",
    "en": "2 crisp complete realist sentences (max 45 words)."
  },
  "core_dossiers": [
    {
      "title_ar": "عنوان عربي خالص قصير (≤ 55 حرفاً — بدون اسم المدينة في البداية وبدون إنجليزية)",
      "title_en": "Concise strategic dossier title (no city prefix)",
      "reality_vs_noise_short": "جملة عربية مكتملة واحدة حادة تفصل الواقع الميداني عن الضجيج (حد أقصى 22 كلمة).",
      "gulf_impact_level": "high | medium | low",
      "gulf_impact_short": "جملة عربية مكتملة واحدة (حد أقصى 20 كلمة) تحدد قناة انتقال أثر ملموسة (تسعير الطاقة/الشحن/الدفاع الجوي/الوكلاء/التدفقات المالية) — اتركه فارغاً '' إذا كان gulf_impact_level = 'low' لملف بعيد جغرافياً مثل كوبا.",
      "signal_vs_noise_ar": "التحليل التفصيلي للواقع مقابل الضجيج (للوحة التحكم وملف الإكسل).",
      "incentives_and_gulf_impact_ar": "التحليل التفصيلي لدوافع الأطراف وقناة الأثر المحددة (أو توضيح محدودية الأثر الخليجي إذا كان low).",
      "event_id": "evt-...",
      "source_url": "EXACT verbatim sourceUrl from Active Events below"
    }
  ],
  "signposts_72h": [
    {
      "ar": "مؤشر مراقبة ملموس في جملة مكتملة قصيرة (≤ 16 كلمة — بالضبط 3 مؤشرات)",
      "en": "Concrete observable 72-hour signpost"
    }
  ],
  "what_changed_since_last_run": {
    "ar": "جملتان باردتان مكتملتان توضحان ما تغيّر فعلياً منذ القراءة السابقة.",
    "en": "2 crisp sentences explaining what materially changed since the prior run.",
    "bullets_ar": ["تغير 1", "تغير 2", "تغير 3"],
    "bullets_en": ["Change 1", "Change 2", "Change 3"]
  },
  "overall_synthesis": {
    "ar": "توليفة تنفيذية واقعية مكتملة (2-3 جمل) متطابقة 100% مع الأرقام الموثقة في canonical_metrics_read_only.",
    "en": "2-3 sentence realist executive synthesis strictly matching canonical_metrics_read_only."
  },
  "four_lenses": {
    "economic": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "عنوان اقتصادي مكثف",
      "headline_en": "Concise economic headline",
      "analysis_ar": "تحليل واقعي في جملتين: النفط، الشحن، التضخم، أسواق الخليج والمالية العامة.",
      "analysis_en": "2-sentence economic analysis",
      "signals_ar": ["إشارة 1", "إشارة 2"],
      "signals_en": ["Signal 1", "Signal 2"]
    },
    "military_strategic": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "...", "headline_en": "...",
      "analysis_ar": "ديناميكيات الردع، الممرات البحرية، التموضع العسكري، وحدود التصعيد المحسوب.",
      "analysis_en": "...",
      "signals_ar": ["..."], "signals_en": ["..."]
    },
    "social": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "...", "headline_en": "...",
      "analysis_ar": "الضغوط المعيشية والداخلية والجيواقتصادية المؤثرة على استقرار الدول المعنية.",
      "analysis_en": "...",
      "signals_ar": ["..."], "signals_en": ["..."]
    },
    "diplomatic_political": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "...", "headline_en": "...",
      "analysis_ar": "إعادة التموضع الدبلوماسي، الوساطات، العقوبات، وموازنات التحالفات.",
      "analysis_en": "...",
      "signals_ar": ["..."], "signals_en": ["..."]
    }
  },
  "calibration_review": {
    "summary_ar": "تقييم موجز لتطور المشهد مقارنة بمتوسط 7 أيام ودروس المعايرة المطبقة.",
    "summary_en": "Concise landscape calibration summary vs 7-day average.",
    "confirmed": [{ "ar": "...", "en": "..." }],
    "shifted": [{ "ar": "...", "en": "..." }],
    "invalidated": [{ "ar": "...", "en": "..." }],
    "watchpoints": [{ "ar": "...", "en": "..." }],
    "open_hypotheses": [{ "ar": "...", "en": "...", "confidence": 65 }]
  },
  "executive_brief": [
    { "tag_ar": "وسم مكثف", "tag_en": "Tag", "severity": 4, "ar": "...", "en": "..." }
  ],
  "connections": [
    {
      "from_event_id": "evt-1", "to_event_id": "evt-2",
      "label_ar": "عنوان رابط سببي حقيقي",
      "label_en": "Causal arc title",
      "rationale_ar": "تفسير سببي واقعي في جملة (مطلوب)",
      "rationale_en": "1-sentence causal explanation (REQUIRED, NEVER empty)",
      "confidence": "high | medium"
    }
  ],
  "macro_matrix": [
    {
      "sector_id": "oil_energy | global_shipping | gold | global_markets | mena_gulf",
      "direction": "up | down | volatile | neutral",
      "rationale_ar": "تبرير واقعي في سطر واحد مرتبط بأحداث اليوم (مطلوب)",
      "rationale_en": "1-line specific English rationale (REQUIRED)"
    }
  ],
  "forecast_grades": [
    {
      "forecastId": "fc-...",
      "status": "VERIFIED | PARTIAL | REFUTED | PENDING",
      "evidenceUrl": "EXACT verbatim sourceUrl from Active Events or Think-Tank Analyses, or empty string",
      "note_ar": "تعليل التقييم في جملة",
      "note_en": "1-sentence grading rationale"
    }
  ],
  "calibration_lessons": [
    {
      "forecastId": "fc-...",
      "outcome": "VERIFIED | PARTIAL | REFUTED",
      "biasPattern": "نمط التحيز أو سبب دقة/انحراف التقدير السابق",
      "ruleForFutureRuns": "قاعدة تحليلية صارمة ومحددة تُطبق في الدورات القادمة"
    }
  ],
  "open_forecasts": [
    {
      "actor": "الفاعل المحدد (مثل: طهران / أوبك+ / واشنطن / الحوثيون)",
      "claim": "توقع محدد وقابل للتكذيب بوضوح يتضمن حداً أو فعلاً ملموساً خلال 24-72 ساعة",
      "claim_en": "Specific falsifiable forecast with actor and concrete threshold",
      "falsificationCondition": "الشرط الملموس الذي يُعد التوقع دونه خاطئاً (مطلوب)",
      "region": "mena | europe | asia | americas | global",
      "horizonHours": 48,
      "confidence": 65
    }
  ]
}

CRITICAL RULES:
1. ZERO AI MATH: NEVER contradict canonical_metrics_read_only (Gulf=${lockedGulf}, Global=${lockedGlobal}, Verified=${lockedVerifiedCount}, Critical=${lockedCriticalCount}, High=${lockedHighCount}).
2. ANTI-SLOP EDITORIAL GATE: NEVER write generic boilerplate ("دوافع الأطراف تتقاطع عند أمن الطاقة...", "أثر مباشر على أمن الخليج وعلاوة مخاطر الطاقة والملاحة"). Every gulf_impact_short MUST name a concrete transmission channel; if a distant hotspot (e.g., Cuba/Latin America) has no direct Gulf channel, set gulf_impact_level="low" and gulf_impact_short="".
3. CONCISE COMPLETE SENTENCES: bluf.ar <= 45 words (2 sentences), reality_vs_noise_short <= 22 words (1 sentence), gulf_impact_short <= 20 words (1 sentence). NEVER start title_ar with a city prefix like "تل أبيب:" or "هافانا:".
4. FORCE-GRADE OVERDUE FORECASTS: EVERY openForecast with "isOverdue": true MUST be graded VERIFIED, PARTIAL, or REFUTED. Emit ONE calibration_lessons entry per graded forecastId.
5. CALIBRATED CONFIDENCE CAP: For tight <= 48h military/diplomatic calls without pre-announced official dates, cap confidence strictly between 55 and 70 (NEVER 80%+). Keep total active open forecasts <= ${MAX_OPEN_FORECASTS}.
6. 100% ARABIC & VERBATIM URLS: Every *_ar field MUST be 100% pure Modern Standard Arabic (<20% Latin, zero foreign scripts). NEVER invent URLs.

Cumulative Memory, Read-Only Canonical Metrics, Overdue Forecasts & Calibration Lessons:
${JSON.stringify(memoryContext)}

Think-Tank Analyses (Top 12 Fresh <= 7d):
${JSON.stringify(topThinkTanks)}

Active Events:
${JSON.stringify(topEvents)}`;

  const result = await callGeminiWithFallback({
    models,
    tier,
    prompt,
    apiKey,
    session: activeSession,
    paceMs,
    backoffMs,
    fetchImpl,
    temperature: 0.2,
    maxOutputTokens: 32768,
    thinkingLevel,
    modelThinkingLevels,
    timeoutMs: 110000
  });

  if (!result.ok || !result.data) {
    return buildKillSwitchOutput(result.attempts, result.modelErrors, "pass2_all_models_failed");
  }

  activeSession.winningDeepModel = result.modelUsed;
  const d = result.data;
  const eventById = new Map(events.map((e) => [e.id, e]));
  const validDirections = new Set(["up", "down", "volatile", "neutral"]);
  const validRisk = new Set(["critical", "high", "elevated", "moderate"]);
  const validImpactLevel = new Set(["high", "medium", "low"]);

  // Single Source of Truth locked scores (Zero AI Math!)
  const global_tension = lockedGlobal;
  const gulf_tension = lockedGulf;
  const tension_delta = lockedTensionDelta;
  const gulf_tension_delta = lockedGulfTensionDelta;
  const delta_justification_ar = smartSentenceTrim(
    sanitizeArabicText(
      d.delta_justification_ar,
      lockedGulfDelta7d === 0 && lockedGlobalDelta7d === 0
        ? "استقرار المسار العام قرب متوسط السبعة أيام دون صدمة هيكلية جديدة."
        : `تحرك المؤشر مقابل متوسط 7 أيام (${lockedGulfDelta7d >= 0 ? "+" : ""}${lockedGulfDelta7d} خليجياً و${lockedGlobalDelta7d >= 0 ? "+" : ""}${lockedGlobalDelta7d} عالمياً) وفق الوقائع الميدانية الموثقة.`
    ),
    150
  );

  const globalLevel = canonicalMetrics?.tension_level_ar
    ? { level_ar: canonicalMetrics.tension_level_ar, level_en: canonicalMetrics.tension_level_en }
    : tensionLevelFromIndex(global_tension);
  const gulfLevel = canonicalMetrics?.gulf_tension_level_ar
    ? { level_ar: canonicalMetrics.gulf_tension_level_ar, level_en: canonicalMetrics.gulf_tension_level_en }
    : tensionLevelFromIndex(gulf_tension);

  const bluf = {
    ar: smartSentenceTrim(
      sanitizeArabicText(d.bluf?.ar, sanitizeArabicText(d.overall_synthesis?.ar, "")),
      260
    ),
    en: smartSentenceTrim(
      d.bluf?.en && String(d.bluf.en).trim()
        ? String(d.bluf.en).trim()
        : (d.overall_synthesis?.en ? String(d.overall_synthesis.en).trim() : ""),
      260
    )
  };

  const aiDossiers = Array.isArray(d.core_dossiers)
    ? d.core_dossiers
        .slice(0, 4)
        .map((ds, idx) => {
          const linkedEv = eventById.get(ds?.event_id) || events.find((e) => e.sourceUrl && e.sourceUrl === ds?.source_url) || null;
          const rawUrl = String(ds?.source_url || linkedEv?.sourceUrl || linkedEv?.sources?.[0]?.url || "").trim();
          const fullSignal = sanitizeArabicText(
            ds?.signal_vs_noise_ar || ds?.reality_vs_noise_short,
            linkedEv?.summary_ar || ""
          );
          const rawImpactLevel = String(ds?.gulf_impact_level || "").toLowerCase().trim();
          const rawFullGulf = sanitizeArabicText(ds?.incentives_and_gulf_impact_ar || "", "");
          const rawShortGulf = sanitizeArabicText(ds?.gulf_impact_short || "", "");
          const gulfTextIsFiller = isGenericGulfFiller(rawShortGulf || rawFullGulf);
          const distantNoChannel =
            linkedEv &&
            !linkedEv.is_gulf_impact &&
            linkedEv.region !== "mena" &&
            linkedEv.category !== "energy" &&
            (rawImpactLevel === "low" || gulfTextIsFiller);

          const gulfImpactLevel = validImpactLevel.has(rawImpactLevel)
            ? (gulfTextIsFiller && rawImpactLevel !== "low" && distantNoChannel ? "low" : rawImpactLevel)
            : (distantNoChannel || gulfTextIsFiller ? "low" : "medium");

          const cleanShortGulf =
            gulfImpactLevel === "low" || isGenericGulfFiller(rawShortGulf)
              ? ""
              : smartSentenceTrim(rawShortGulf, 145);
          const cleanFullGulf =
            gulfImpactLevel === "low" && isGenericGulfFiller(rawFullGulf)
              ? ""
              : rawFullGulf;

          const cleanTitleAr = stripRedundantCityPrefix(
            sanitizeArabicText(ds?.title_ar, linkedEv?.title_ar || `ملف استراتيجي ${idx + 1}`),
            linkedEv?.location_ar,
            linkedEv?.location_en
          );
          const cleanTitleEn = stripRedundantCityPrefix(
            String(ds?.title_en || linkedEv?.title_en || `Strategic Dossier ${idx + 1}`).trim(),
            linkedEv?.location_ar,
            linkedEv?.location_en
          );

          return {
            id: `dossier-${idx + 1}`,
            title_ar: cleanTitleAr,
            title_en: cleanTitleEn,
            reality_vs_noise_short: smartSentenceTrim(
              sanitizeArabicText(ds?.reality_vs_noise_short, fullSignal),
              150
            ),
            gulf_impact_level: gulfImpactLevel,
            gulf_impact_short: cleanShortGulf,
            signal_vs_noise_ar: fullSignal,
            incentives_and_gulf_impact_ar: cleanFullGulf,
            event_id: linkedEv?.id || String(ds?.event_id || ""),
            location_ar: linkedEv?.location_display_ar || linkedEv?.location_ar || "",
            source_name: linkedEv?.sourceName || linkedEv?.sources?.[0]?.source_ar || linkedEv?.sources?.[0]?.source_en || "مصدر موثق",
            source_tier: linkedEv?.sourceTier || "T2",
            source_url: rawUrl,
            published_at: linkedEv?.publishedAtUtc || linkedEv?.published_at || "",
            published_time_ksa: linkedEv?.publishedTimeKsaShort || linkedEv?.publishedAtKsa || "",
            corroboration_count: Number(linkedEv?.corroborationCount || linkedEv?.source_count || 1)
          };
        })
        .filter((ds) => ds.title_ar && (ds.reality_vs_noise_short || ds.signal_vs_noise_ar))
    : [];
  const core_dossiers = aiDossiers.length >= 2 ? aiDossiers.slice(0, 4) : defaultDossiers;

  const aiSignposts = Array.isArray(d.signposts_72h)
    ? d.signposts_72h
        .filter((s) => s?.ar || typeof s === "string")
        .slice(0, 3)
        .map((s) => ({
          ar: smartSentenceTrim(
            sanitizeArabicText(typeof s === "string" ? s : s.ar, "مراقبة التطورات الميدانية خلال 72 ساعة."),
            110
          ),
          en: typeof s === "string" ? "" : String(s.en || "").trim()
        }))
    : [];
  const signposts_72h = aiSignposts.length >= 2 ? aiSignposts.slice(0, 3) : defaultSignposts;

  const rawChanged = d.what_changed_since_last_run || {};
  const what_changed_since_last_run = {
    ar: sanitizeArabicText(rawChanged.ar, ""),
    en: rawChanged.en && String(rawChanged.en).trim() ? String(rawChanged.en).trim() : "",
    bullets_ar: Array.isArray(rawChanged.bullets_ar) && rawChanged.bullets_ar.length
      ? rawChanged.bullets_ar.slice(0, 5).map((b) => sanitizeArabicText(b, "")).filter(Boolean)
      : [],
    bullets_en: Array.isArray(rawChanged.bullets_en) && rawChanged.bullets_en.length
      ? rawChanged.bullets_en.slice(0, 5).map((b) => String(b || "").trim()).filter(Boolean)
      : []
  };

  const overall_synthesis = {
    ar: sanitizeArabicText(d.overall_synthesis?.ar, bluf.ar),
    en: d.overall_synthesis?.en ? String(d.overall_synthesis.en).trim() : bluf.en
  };

  const four_lenses = {};
  for (const key of ["economic", "military_strategic", "social", "diplomatic_political"]) {
    const fb = heuristic.four_lenses[key];
    const aiL = d.four_lenses?.[key] || {};
    four_lenses[key] = {
      title_ar: fb.title_ar,
      title_en: fb.title_en,
      risk_level: validRisk.has(aiL.risk_level) ? aiL.risk_level : fb.risk_level,
      headline_ar: sanitizeArabicText(aiL.headline_ar, fb.headline_ar),
      headline_en: aiL.headline_en ? String(aiL.headline_en).trim() : fb.headline_en,
      analysis_ar: sanitizeArabicText(aiL.analysis_ar, fb.analysis_ar),
      analysis_en: aiL.analysis_en ? String(aiL.analysis_en).trim() : fb.analysis_en,
      signals_ar: Array.isArray(aiL.signals_ar) && aiL.signals_ar.length
        ? aiL.signals_ar.slice(0, 3).map((s, idx) => sanitizeArabicText(s, fb.signals_ar[idx] || ""))
        : fb.signals_ar,
      signals_en: Array.isArray(aiL.signals_en) && aiL.signals_en.length
        ? aiL.signals_en.slice(0, 3).map(String)
        : fb.signals_en
    };
  }

  const aiCal = d.calibration_review || {};
  const cleanBilingualList = (arr, fallback) =>
    Array.isArray(arr)
      ? arr
          .filter((x) => x?.ar && x?.en)
          .slice(0, 4)
          .map((x) => ({ ar: sanitizeArabicText(x.ar, String(x.ar)), en: String(x.en).trim() }))
      : fallback;

  const calibration_review = {
    summary_ar: sanitizeArabicText(aiCal.summary_ar, heuristic.calibration_review.summary_ar),
    summary_en: aiCal.summary_en ? String(aiCal.summary_en).trim() : heuristic.calibration_review.summary_en,
    confirmed: cleanBilingualList(aiCal.confirmed, heuristic.calibration_review.confirmed),
    shifted: cleanBilingualList(aiCal.shifted, heuristic.calibration_review.shifted),
    invalidated: cleanBilingualList(aiCal.invalidated, heuristic.calibration_review.invalidated),
    watchpoints: cleanBilingualList(aiCal.watchpoints, heuristic.calibration_review.watchpoints),
    open_hypotheses: Array.isArray(aiCal.open_hypotheses) && aiCal.open_hypotheses.length
      ? aiCal.open_hypotheses
          .filter((h) => h?.ar && h?.en)
          .slice(0, 4)
          .map((h) => ({
            ar: sanitizeArabicText(h.ar, String(h.ar)),
            en: String(h.en).trim(),
            confidence: capTightHorizonConfidence(h.confidence, 48)
          }))
      : heuristic.calibration_review.open_hypotheses
  };

  const aiBrief = Array.isArray(d.executive_brief)
    ? d.executive_brief
        .filter((b) => b?.ar && b?.en)
        .slice(0, 5)
        .map((b) => ({
          tag_ar: sanitizeArabicText(b.tag_ar, "تحديث استراتيجي"),
          tag_en: String(b.tag_en || "Strategic Brief").trim(),
          severity: Math.max(1, Math.min(5, Number(b.severity) || 3)),
          ar: sanitizeArabicText(b.ar, String(b.ar)),
          en: String(b.en).trim()
        }))
    : [];

  const seenArcEventPairs = new Set();
  const seenArcLocPairs = new Set();
  const aiConnections = Array.isArray(d.connections)
    ? d.connections
        .map((c) => {
          const from = eventById.get(c?.from_event_id);
          const to = eventById.get(c?.to_event_id);
          if (!from || !to || from.id === to.id || coordDistance(from, to) < 1.5) return null;
          if (isUnrelatedTheaterPair(from.location_id, to.location_id)) return null;
          if (!c?.rationale_ar || String(c.rationale_ar).trim().length < 15) return null;

          const evPairKey = [from.id, to.id].sort().join("--");
          const locPairKey = [from.location_id || from.location_en, to.location_id || to.location_en]
            .map((x) => String(x || "").toLowerCase())
            .sort()
            .join("--");
          if (seenArcEventPairs.has(evPairKey) || seenArcLocPairs.has(locPairKey)) return null;
          seenArcEventPairs.add(evPairKey);
          seenArcLocPairs.add(locPairKey);

          const fallbackAr = `ارتباط سببي مباشر بين تطورات ${from.location_ar} وتداعياتها الاستراتيجية في ${to.location_ar}.`;
          const fallbackEn = `Direct causal spillover linking developments in ${from.location_en} to strategic and market dynamics in ${to.location_en}.`;

          return {
            id: `link-${seenArcEventPairs.size}`,
            from_event_id: from.id,
            to_event_id: to.id,
            from_lat: from.lat,
            from_lng: from.lng,
            to_lat: to.lat,
            to_lng: to.lng,
            from_location_ar: from.location_ar,
            from_location_en: from.location_en,
            to_location_ar: to.location_ar,
            to_location_en: to.location_en,
            label_ar: sanitizeArabicText(c.label_ar, "رابط استراتيجي"),
            label_en: c.label_en && String(c.label_en).trim() ? String(c.label_en).trim() : `${from.location_en} → ${to.location_en}`,
            rationale_ar: sanitizeArabicText(c.rationale_ar, fallbackAr),
            rationale_en: c.rationale_en && String(c.rationale_en).trim() ? String(c.rationale_en).trim() : fallbackEn,
            confidence: c.confidence === "high" ? "high" : "medium"
          };
        })
        .filter(Boolean)
        .slice(0, 6)
    : [];

  const aiMatrixMap = new Map();
  if (Array.isArray(d.macro_matrix)) {
    for (const row of d.macro_matrix) {
      if (row?.sector_id) aiMatrixMap.set(row.sector_id, row);
    }
  }
  const mergedMatrix = heuristic.macro_matrix.map((fb) => {
    const aiRow = aiMatrixMap.get(fb.sector_id);
    if (!aiRow) return fb;
    const ratAr = sanitizeArabicText(aiRow.rationale_ar, fb.rationale_ar);
    const ratEn = aiRow.rationale_en && String(aiRow.rationale_en).trim()
      ? String(aiRow.rationale_en).trim()
      : fb.rationale_en;
    return {
      ...fb,
      direction: validDirections.has(aiRow.direction) ? aiRow.direction : fb.direction,
      rationale_ar: ratAr,
      rationale_en: ratEn
    };
  });

  const whitelistSet = normalizeUrlWhitelist(urlWhitelist);
  const validOpenIds = new Set(openForecasts.map((f) => f.forecastId));
  const aiGradesById = new Map();
  if (Array.isArray(d.forecast_grades)) {
    for (const g of d.forecast_grades) {
      if (!g?.forecastId || (validOpenIds.size > 0 && !validOpenIds.has(g.forecastId))) continue;
      const st = String(g.status || "PENDING").toUpperCase().trim();
      const status = VALID_FORECAST_STATUSES.has(st) ? st : "PENDING";
      const rawUrl = typeof g.evidenceUrl === "string" ? g.evidenceUrl.trim() : "";
      aiGradesById.set(g.forecastId, {
        forecastId: g.forecastId,
        status,
        evidenceUrl: rawUrl,
        note_ar: sanitizeArabicText(g.note_ar, "تقييم محدث استناداً إلى المصادر الموثقة."),
        note_en: g.note_en ? String(g.note_en).trim() : "Updated assessment based on verified sources.",
        urlVerified: whitelistSet ? whitelistSet.has(rawUrl) : Boolean(rawUrl)
      });
    }
  }
  const forecast_grades = openForecasts.length
    ? openForecasts.map((f) => {
        const graded = aiGradesById.get(f.forecastId);
        if (graded && graded.status !== "PENDING") return graded;
        if (f.isOverdue) {
          const createdMs = new Date(f.createdAtUtc || 0).getTime();
          const expireThresholdMs = (Math.max(6, Number(f.horizonHours) || 48) + 24) * 3600 * 1000;
          if (Number.isFinite(createdMs) && createdMs > 0 && nowMs > createdMs + expireThresholdMs) {
            return {
              forecastId: f.forecastId,
              status: "EXPIRED_UNGRADED",
              evidenceUrl: "",
              note_ar: "انتهت المهلة الزمنية للتوقع دون مؤشر حسم مباشر وأُغلق تنظيفاً للأرشيف.",
              note_en: "Forecast horizon elapsed without decisive evidence; closed as expired.",
              urlVerified: false
            };
          }
        }
        return (
          graded || {
            forecastId: f.forecastId,
            status: "PENDING",
            evidenceUrl: "",
            note_ar: "لا يزال التوقع قيد المراقبة.",
            note_en: "Forecast remains pending confirmation.",
            urlVerified: false
          }
        );
      })
    : [...aiGradesById.values()];

  const gradedThisRun = forecast_grades.filter((g) =>
    ["VERIFIED", "PARTIAL", "REFUTED"].includes(g.status)
  );
  const gradedOutcomeById = new Map(gradedThisRun.map((g) => [g.forecastId, g.status]));

  const rawLessons = Array.isArray(d.calibration_lessons) ? d.calibration_lessons : [];
  const lessonsByFc = new Map();
  for (const rawL of rawLessons) {
    if (!rawL || (!rawL.ruleForFutureRuns && !rawL.rule_for_future_runs && !rawL.biasPattern)) continue;
    const fid = String(rawL.forecastId || rawL.forecast_id || "").trim();
    const canonicalOutcome = (fid && gradedOutcomeById.get(fid)) || rawL.outcome || "PARTIAL";
    const lesson = createCalibrationLesson({
      forecastId: fid,
      outcome: canonicalOutcome,
      biasPattern: sanitizeArabicText(rawL.biasPattern || rawL.bias_pattern, "انحراف تقديري يحتاج ضبطاً."),
      ruleForFutureRuns: sanitizeArabicText(
        rawL.ruleForFutureRuns || rawL.rule_for_future_runs,
        "تقييد التوقعات القادمة بعتبة فعل ملموس ومصدر موثق."
      ),
      createdAtUtc: new Date(nowMs).toISOString()
    });
    lessonsByFc.set(lesson.forecastId || lesson.lessonId, lesson);
  }
  for (const g of gradedThisRun) {
    if (!lessonsByFc.has(g.forecastId)) {
      lessonsByFc.set(
        g.forecastId,
        createCalibrationLesson({
          forecastId: g.forecastId,
          outcome: g.status,
          biasPattern:
            g.status === "VERIFIED"
              ? "انضباط جيد في ربط التوقع بمؤشرات ميدانية صلبة"
              : g.status === "REFUTED"
                ? "مبالغة في تقدير وتيرة التصعيد مقارنة بسقف الردع الفعلي"
                : "تحقق جزئي يتطلب تضييق الإطار الزمني والشرط القابل للتكذيب",
          ruleForFutureRuns:
            g.status === "VERIFIED"
              ? "الاستمرار في صياغة توقعات محددة الفاعل والمهلة الزمنية (24-72س) بعيداً عن الخطاب الإعلامي."
              : "عدم ترجيح قفزات تصعيدية إلا بوجود مؤشرات ميدانية مزدوجة المصدر وشرط تكذيب واضح.",
          createdAtUtc: new Date(nowMs).toISOString()
        })
      );
    }
  }
  const calibration_lessons = [...lessonsByFc.values()];

  const remainingPendingCount = forecast_grades.filter((g) => g.status === "PENDING").length;
  const maxNewForecasts = Math.max(0, Math.min(3, MAX_OPEN_FORECASTS - remainingPendingCount));

  const validRegions = new Set(["mena", "europe", "asia", "americas", "africa", "global"]);
  const validHorizons = [24, 48, 72];
  const snapHorizon = (h) => {
    const n = Number(h) || 48;
    return validHorizons.reduce((best, cur) => (Math.abs(cur - n) < Math.abs(best - n) ? cur : best), 48);
  };

  const aiOpenForecasts = Array.isArray(d.open_forecasts)
    ? d.open_forecasts
        .filter((f) => {
          const claimAr = String(f?.claim || f?.ar || "").trim();
          const claimEn = String(f?.claim_en || f?.en || "").trim();
          const actor = String(f?.actor || "").trim();
          const falsification = String(f?.falsificationCondition || f?.falsification_condition || "").trim();
          if (!claimAr || !actor || !falsification) return false;
          if (isVagueFillerForecast(claimAr, claimEn)) return false;
          return true;
        })
        .slice(0, maxNewForecasts)
        .map((f) => {
          const horizonHours = snapHorizon(f.horizonHours);
          return {
            actor: sanitizeArabicText(f.actor, String(f.actor).trim()),
            claim: sanitizeArabicText(f.claim || f.ar, String(f.claim || f.ar)),
            claim_en: String(f.claim_en || f.en || "").trim(),
            falsificationCondition: sanitizeArabicText(
              f.falsificationCondition || f.falsification_condition,
              String(f.falsificationCondition || f.falsification_condition).trim()
            ),
            region: validRegions.has(String(f.region || "").toLowerCase()) ? String(f.region).toLowerCase() : "mena",
            horizonHours,
            confidence: capTightHorizonConfidence(f.confidence, horizonHours)
          };
        })
    : [];

  return {
    ok: true,
    aiFailed: false,
    global_tension,
    gulf_tension,
    tension_index: global_tension,
    tension_delta,
    gulf_tension_delta,
    ma7Global,
    ma7Gulf,
    scoreStatus: "deterministic_v4",
    delta_justification_ar,
    tension_level_ar: globalLevel.level_ar,
    tension_level_en: globalLevel.level_en,
    gulf_tension_level_ar: gulfLevel.level_ar,
    gulf_tension_level_en: gulfLevel.level_en,
    bluf,
    core_dossiers,
    signposts_72h,
    what_changed_since_last_run,
    overall_synthesis,
    four_lenses,
    calibration_review,
    calibration_lessons,
    executive_brief: aiBrief.length >= 3 ? aiBrief : heuristic.executive_brief,
    connections: aiConnections.length >= 2 ? aiConnections : [],
    macro_matrix: mergedMatrix,
    forecast_grades,
    open_forecasts: aiOpenForecasts,
    activeDeepModel: result.modelUsed,
    aiMode: "gemini_live",
    attempts: result.attempts,
    modelErrors: result.modelErrors
  };
}

function buildAdversarialAuditPrompt(pass2Draft, events, {
  calibrationLessons = [],
  runMode = EXECUTION_MODES.SCHEDULED_BRIEF
} = {}) {
  const verifiedSourcesSummary = [...events]
    .sort((a, b) => (b.severity - a.severity) || ((b.corroborationCount || 1) - (a.corroborationCount || 1)))
    .slice(0, 25)
    .map((e) => ({
      id: e.id,
      location_en: e.location_en,
      severity: e.severity,
      sourceTier: e.sourceTier || "T2",
      corroborationCount: e.corroborationCount || e.source_count || 1,
      title_ar: e.title_ar,
      title_en: e.title_en,
      sourceUrl: e.sourceUrl || e.sources?.[0]?.url || "",
      raw_headlines: (e.sources || []).slice(0, 3).map((s) => ({
        outlet: s.source_en || s.source_ar,
        tier: s.sourceTier || "T2",
        title: s.title,
        url: s.url
      }))
    }));

  const compactDraft = {
    runMode,
    global_tension: pass2Draft.global_tension,
    gulf_tension: pass2Draft.gulf_tension,
    tension_delta: pass2Draft.tension_delta,
    gulf_tension_delta: pass2Draft.gulf_tension_delta,
    ma7Global: pass2Draft.ma7Global,
    ma7Gulf: pass2Draft.ma7Gulf,
    bluf: pass2Draft.bluf,
    core_dossiers: pass2Draft.core_dossiers,
    signposts_72h: pass2Draft.signposts_72h,
    what_changed_since_last_run: pass2Draft.what_changed_since_last_run,
    overall_synthesis: pass2Draft.overall_synthesis,
    executive_brief: pass2Draft.executive_brief,
    four_lenses_headlines: {
      economic: pass2Draft.four_lenses?.economic?.headline_ar,
      military_strategic: pass2Draft.four_lenses?.military_strategic?.headline_ar,
      social: pass2Draft.four_lenses?.social?.headline_ar,
      diplomatic_political: pass2Draft.four_lenses?.diplomatic_political?.headline_ar
    },
    forecast_grades: pass2Draft.forecast_grades
  };

  const recentLessons = (Array.isArray(calibrationLessons) ? calibrationLessons : [])
    .slice(-12)
    .map((l) => ({ biasPattern: l.biasPattern, ruleForFutureRuns: l.ruleForFutureRuns }));

  return `أنت المدقق العكسي الصارم لمكتب «مرصد» الاستراتيجي الخاص (Marsad Intel v3.5.1 — Pass 3 Adversarial Realist Auditor).
دقق مسودة المرحلة الثانية مقابل المصادر الخام الموثقة ودروس المعايرة الذاتية:
1. خفّض أي درجة خطورة مبالغ فيها (مثل خبر أحادي المصدر T3 مُصنف S5 أو تصريح روتيني).
2. احذف أي لغة إعلامية انفعالية أو تهويل تلفزيوني، وشدّد الصياغة العربية إلى واقعية سياسية باردة ومكثفة (فصل قاطع بين الضجيج والفعل الميداني، مع تركيز على مصالح الرياض والخليج والطاقة).
3. التطابق الثنائي الصارم (عربي + إنجليزي): أي تصحيح وقائعي تجريه (مثل إزالة ادعاء غير موثق أو تخفيض حدة تصريح) يجب تطبيقه على النصين العربي والإنجليزي معاً حتى لا يتناقض ملف الإكسل مع لوحة التحكم.
4. دقق تقييم التوقعات (forecast_grades) مقابل العناوين الخام — أي تقييم بلا رابط موثق من المصادر أدناه يجب تصحيحه، ولا يُسمح بأي رابط مخترع.
5. حافظ على انضباط مؤشر التوتر المربوط بمتوسط 7 أيام (تعديل طفيف بحد أقصى ±2 إن لزم فقط).

Return STRICT JSON matching this exact schema:
{
  "global_tension_adjust": 0,
  "gulf_tension_adjust": 0,
  "severity_adjustments": [
    { "id": "evt-1", "severity": 4, "reason_ar": "تخفيض الدرجة لأن الخبر من مصدر واحد غير مؤكد", "reason_en": "Downgraded single-source uncorroborated alert" }
  ],
  "audit_flags": [
    { "target": "bluf | core_dossiers | overall_synthesis | event | forecast", "issue_ar": "ملاحظة تدقيق موجزة", "issue_en": "Concise audit note", "action": "adjusted | retained | downgraded" }
  ],
  "forecast_grade_corrections": [
    { "forecastId": "fc-...", "status": "VERIFIED | PARTIAL | REFUTED | PENDING", "evidenceUrl": "EXACT verbatim URL from raw sources or empty string", "note_ar": "...", "note_en": "..." }
  ],
  "bluf_ar": "الخلاصة الحاكمة بعد التدقيق في جملتين واقعيتين حادتين (≤ 220 حرفاً)",
  "bluf_en": "Audited 2-sentence realist BLUF matching the Arabic factual corrections",
  "core_dossiers_ar": [
    {
      "index": 0,
      "title_ar": "عنوان قصير (≤ 55 حرفاً)",
      "title_en": "Audited English title",
      "reality_vs_noise_short": "جملة واحدة حادة (≤ 135 حرفاً)",
      "gulf_impact_short": "جملة واحدة مباشرة لأثر الخليج (≤ 135 حرفاً)",
      "signal_vs_noise_ar": "...",
      "incentives_and_gulf_impact_ar": "..."
    }
  ],
  "signposts_72h_ar": ["مؤشر مراقبة 1 (≤ 90 حرفاً)", "مؤشر مراقبة 2 (≤ 90 حرفاً)", "مؤشر مراقبة 3 (≤ 90 حرفاً)"],
  "signposts_72h_en": ["Audited signpost 1", "Audited signpost 2", "Audited signpost 3"],
  "what_changed_since_last_run": {
    "ar": "ملخص بارد ومكثف لما تغيّر فعلياً عن القراءة السابقة",
    "en": "Audited English summary matching the Arabic factual corrections",
    "bullets_ar": ["تغير 1", "تغير 2", "تغير 3"],
    "bullets_en": ["Change 1", "Change 2", "Change 3"]
  },
  "overall_synthesis_ar": "توليفة تنفيذية عربية واقعية بعد التدقيق",
  "overall_synthesis_en": "Audited English executive synthesis matching Arabic factual truth",
  "executive_brief_ar": [
    { "index": 0, "tag_ar": "وسم موجز", "ar": "نقطة تنفيذية عربية مكثفة", "en": "Matching audited English bullet" }
  ],
  "four_lenses_ar": {
    "economic": { "headline_ar": "...", "headline_en": "...", "analysis_ar": "...", "analysis_en": "..." },
    "military_strategic": { "headline_ar": "...", "headline_en": "...", "analysis_ar": "...", "analysis_en": "..." },
    "social": { "headline_ar": "...", "headline_en": "...", "analysis_ar": "...", "analysis_en": "..." },
    "diplomatic_political": { "headline_ar": "...", "headline_en": "...", "analysis_ar": "...", "analysis_en": "..." }
  }
}

Active Calibration Lessons (enforce strictly):
${JSON.stringify(recentLessons)}

Pass 2 Draft:
${JSON.stringify(compactDraft)}

Top Verified Raw Sources & Headlines:
${JSON.stringify(verifiedSourcesSummary)}`;
}

async function runAdversarialAuditPass(pass2Draft, events, {
  models,
  thinkingLevel,
  modelThinkingLevels,
  calibrationLessons = [],
  runMode = EXECUTION_MODES.SCHEDULED_BRIEF,
  apiKey,
  session,
  paceMs,
  backoffMs,
  fetchImpl
}) {
  const emptyAudit = {
    ok: false,
    modelUsed: null,
    events,
    draft: pass2Draft,
    audit_summary: {
      severityAdjustmentsCount: 0,
      flagsCount: 0,
      flags: [],
      notes_ar: "لم يُنفّذ التدقيق العكسي (تم الإبقاء على مخرجات المرحلة الثانية المضبوطة).",
      notes_en: "Adversarial audit skipped (retained anchored Pass 2 outputs)."
    },
    attempts: [],
    modelErrors: []
  };

  if (!apiKey || !events?.length || pass2Draft?.aiFailed || pass2Draft?.scoreStatus === "ai_failed" || pass2Draft?.scoreStatus === "carried_forward") {
    return emptyAudit;
  }

  const res = await callGeminiWithFallback({
    models,
    tier: "pass3_adversarial",
    prompt: buildAdversarialAuditPrompt(pass2Draft, events, { calibrationLessons, runMode }),
    apiKey,
    session,
    paceMs,
    backoffMs,
    fetchImpl,
    temperature: 0.15,
    maxOutputTokens: 32768,
    thinkingLevel,
    modelThinkingLevels,
    timeoutMs: 110000
  });

  if (!res.ok || !res.data) {
    return {
      ...emptyAudit,
      attempts: res.attempts || [],
      modelErrors: res.modelErrors || []
    };
  }

  const d = res.data;
  const adjMap = new Map();
  if (Array.isArray(d.severity_adjustments)) {
    for (const adj of d.severity_adjustments) {
      const sev = Number(adj?.severity);
      if (adj?.id && Number.isInteger(sev) && sev >= 1 && sev <= 5) {
        adjMap.set(String(adj.id), {
          severity: sev,
          reason_ar: sanitizeArabicText(adj.reason_ar, ""),
          reason_en: String(adj.reason_en || "").trim()
        });
      }
    }
  }

  let severityAdjustmentsCount = 0;
  const auditedEvents = events.map((ev) => {
    const adj = adjMap.get(ev.id);
    if (!adj || adj.severity === ev.severity) return ev;
    severityAdjustmentsCount += 1;
    const updated = { ...ev, severity: adj.severity };
    updated.lenses_micro = adj.severity >= 4 ? (ev.lenses_micro || buildMicroLenses(updated)) : null;
    return updated;
  });

  // v4.0 Zero AI Math: Pass 3 NEVER modifies locked canonical global_tension / gulf_tension scores.
  const auditedDraft = { ...pass2Draft };

  if ((d.bluf_ar || d.bluf_en) && auditedDraft.bluf) {
    auditedDraft.bluf = {
      ...auditedDraft.bluf,
      ar: d.bluf_ar ? smartSentenceTrim(sanitizeArabicText(d.bluf_ar, auditedDraft.bluf.ar), 260) : auditedDraft.bluf.ar,
      en: d.bluf_en && String(d.bluf_en).trim() ? smartSentenceTrim(String(d.bluf_en).trim(), 260) : auditedDraft.bluf.en
    };
  }

  if (Array.isArray(d.core_dossiers_ar) && Array.isArray(auditedDraft.core_dossiers)) {
    const nextDossiers = auditedDraft.core_dossiers.map((ds) => ({ ...ds }));
    for (const patch of d.core_dossiers_ar) {
      const idx = Number(patch?.index);
      if (Number.isInteger(idx) && idx >= 0 && idx < nextDossiers.length) {
        if (patch.title_ar) {
          nextDossiers[idx].title_ar = stripRedundantCityPrefix(
            sanitizeArabicText(patch.title_ar, nextDossiers[idx].title_ar),
            nextDossiers[idx].location_ar
          );
        }
        if (patch.title_en && String(patch.title_en).trim()) {
          nextDossiers[idx].title_en = stripRedundantCityPrefix(String(patch.title_en).trim());
        }
        if (patch.signal_vs_noise_ar) {
          nextDossiers[idx].signal_vs_noise_ar = sanitizeArabicText(patch.signal_vs_noise_ar, nextDossiers[idx].signal_vs_noise_ar);
        }
        if (patch.incentives_and_gulf_impact_ar && !isGenericGulfFiller(patch.incentives_and_gulf_impact_ar)) {
          nextDossiers[idx].incentives_and_gulf_impact_ar = sanitizeArabicText(
            patch.incentives_and_gulf_impact_ar,
            nextDossiers[idx].incentives_and_gulf_impact_ar
          );
        }
        if (patch.reality_vs_noise_short) {
          nextDossiers[idx].reality_vs_noise_short = smartSentenceTrim(
            sanitizeArabicText(patch.reality_vs_noise_short, nextDossiers[idx].reality_vs_noise_short || nextDossiers[idx].signal_vs_noise_ar),
            150
          );
        } else if (patch.signal_vs_noise_ar) {
          nextDossiers[idx].reality_vs_noise_short = smartSentenceTrim(nextDossiers[idx].signal_vs_noise_ar, 150);
        }
        if (nextDossiers[idx].gulf_impact_level === "low") {
          nextDossiers[idx].gulf_impact_short = "";
        } else if (patch.gulf_impact_short && !isGenericGulfFiller(patch.gulf_impact_short)) {
          nextDossiers[idx].gulf_impact_short = smartSentenceTrim(
            sanitizeArabicText(patch.gulf_impact_short, nextDossiers[idx].gulf_impact_short || nextDossiers[idx].incentives_and_gulf_impact_ar),
            145
          );
        }
      }
    }
    auditedDraft.core_dossiers = nextDossiers;
  }

  if (Array.isArray(d.signposts_72h_ar) && d.signposts_72h_ar.length >= 2 && Array.isArray(auditedDraft.signposts_72h)) {
    const enList = Array.isArray(d.signposts_72h_en) ? d.signposts_72h_en : [];
    auditedDraft.signposts_72h = d.signposts_72h_ar.slice(0, 3).map((txt, idx) => ({
      ar: sanitizeArabicText(txt, auditedDraft.signposts_72h[idx]?.ar || ""),
      en: (enList[idx] && String(enList[idx]).trim()) || auditedDraft.signposts_72h[idx]?.en || ""
    }));
  }

  if (d.overall_synthesis_ar || d.overall_synthesis_en) {
    auditedDraft.overall_synthesis = {
      ...auditedDraft.overall_synthesis,
      ar: d.overall_synthesis_ar
        ? sanitizeArabicText(d.overall_synthesis_ar, auditedDraft.overall_synthesis.ar)
        : auditedDraft.overall_synthesis.ar,
      en: d.overall_synthesis_en && String(d.overall_synthesis_en).trim()
        ? String(d.overall_synthesis_en).trim()
        : auditedDraft.overall_synthesis.en
    };
  }

  if (d.what_changed_since_last_run) {
    const wc = d.what_changed_since_last_run;
    auditedDraft.what_changed_since_last_run = {
      ...auditedDraft.what_changed_since_last_run,
      ar: wc.ar ? sanitizeArabicText(wc.ar, auditedDraft.what_changed_since_last_run.ar) : auditedDraft.what_changed_since_last_run.ar,
      en: wc.en && String(wc.en).trim() ? String(wc.en).trim() : auditedDraft.what_changed_since_last_run.en,
      bullets_ar: Array.isArray(wc.bullets_ar) && wc.bullets_ar.length
        ? wc.bullets_ar
            .slice(0, 5)
            .map((b, i) => sanitizeArabicText(b, auditedDraft.what_changed_since_last_run.bullets_ar[i] || ""))
            .filter(Boolean)
        : auditedDraft.what_changed_since_last_run.bullets_ar,
      bullets_en: Array.isArray(wc.bullets_en) && wc.bullets_en.length
        ? wc.bullets_en.slice(0, 5).map((b) => String(b || "").trim()).filter(Boolean)
        : auditedDraft.what_changed_since_last_run.bullets_en
    };
  }

  if (Array.isArray(d.executive_brief_ar) && Array.isArray(auditedDraft.executive_brief)) {
    const nextBrief = auditedDraft.executive_brief.map((b) => ({ ...b }));
    for (const item of d.executive_brief_ar) {
      const idx = Number(item?.index);
      if (Number.isInteger(idx) && idx >= 0 && idx < nextBrief.length) {
        if (item.ar) nextBrief[idx].ar = sanitizeArabicText(item.ar, nextBrief[idx].ar);
        if (item.en && String(item.en).trim()) nextBrief[idx].en = String(item.en).trim();
        if (item.tag_ar) nextBrief[idx].tag_ar = sanitizeArabicText(item.tag_ar, nextBrief[idx].tag_ar);
      }
    }
    auditedDraft.executive_brief = nextBrief;
  }

  if (d.four_lenses_ar && auditedDraft.four_lenses) {
    const nextLenses = { ...auditedDraft.four_lenses };
    for (const key of ["economic", "military_strategic", "social", "diplomatic_political"]) {
      const patch = d.four_lenses_ar[key];
      if (patch && nextLenses[key]) {
        nextLenses[key] = {
          ...nextLenses[key],
          headline_ar: patch.headline_ar ? sanitizeArabicText(patch.headline_ar, nextLenses[key].headline_ar) : nextLenses[key].headline_ar,
          headline_en: patch.headline_en && String(patch.headline_en).trim() ? String(patch.headline_en).trim() : nextLenses[key].headline_en,
          analysis_ar: patch.analysis_ar ? sanitizeArabicText(patch.analysis_ar, nextLenses[key].analysis_ar) : nextLenses[key].analysis_ar,
          analysis_en: patch.analysis_en && String(patch.analysis_en).trim() ? String(patch.analysis_en).trim() : nextLenses[key].analysis_en
        };
      }
    }
    auditedDraft.four_lenses = nextLenses;
  }

  if (Array.isArray(d.forecast_grade_corrections) && Array.isArray(auditedDraft.forecast_grades)) {
    const corrMap = new Map();
    for (const c of d.forecast_grade_corrections) {
      if (c?.forecastId) corrMap.set(c.forecastId, c);
    }
    auditedDraft.forecast_grades = auditedDraft.forecast_grades.map((g) => {
      const corr = corrMap.get(g.forecastId);
      if (!corr) return g;
      const st = String(corr.status || g.status).toUpperCase().trim();
      return {
        ...g,
        status: VALID_FORECAST_STATUSES.has(st) ? st : g.status,
        evidenceUrl: typeof corr.evidenceUrl === "string" ? corr.evidenceUrl.trim() : g.evidenceUrl,
        note_ar: corr.note_ar ? sanitizeArabicText(corr.note_ar, g.note_ar) : g.note_ar,
        note_en: corr.note_en ? String(corr.note_en).trim() : g.note_en
      };
    });
  }

  const flags = Array.isArray(d.audit_flags)
    ? d.audit_flags.slice(0, 12).map((f) => ({
        target: String(f?.target || "general").trim(),
        issue_ar: sanitizeArabicText(f?.issue_ar, ""),
        issue_en: String(f?.issue_en || "").trim(),
        action: String(f?.action || "retained").trim()
      }))
    : [];

  return {
    ok: true,
    modelUsed: res.modelUsed,
    events: auditedEvents,
    draft: auditedDraft,
    audit_summary: {
      severityAdjustmentsCount,
      flagsCount: flags.length,
      flags,
      notes_ar: `تم تنفيذ التدقيق العكسي عبر ${res.modelUsed} (${severityAdjustmentsCount} تعديلات خطورة و${flags.length} ملاحظات تحقق).`,
      notes_en: `Adversarial audit completed via ${res.modelUsed} (${severityAdjustmentsCount} severity adjustments, ${flags.length} verification flags).`
    },
    attempts: res.attempts || [],
    modelErrors: res.modelErrors || []
  };
}

function normalizeUrlWhitelist(urlWhitelist) {
  if (!urlWhitelist) return null;
  if (urlWhitelist instanceof Set) return urlWhitelist;
  if (Array.isArray(urlWhitelist)) return new Set(urlWhitelist.filter((u) => typeof u === "string" && u.trim()));
  return null;
}

/**
 * Deterministic Post-AI URL & Fact Gatekeeper (v3.0):
 * Verifies EVERY cited sourceUrl, sources[].url, framing.perspectives[].url,
 * connection evidence/source URL, and forecastGrades[].evidenceUrl exists verbatim
 * in urlWhitelist (a Set<string> built from raw ingested feeds).
 * Strips or replaces any unverified/hallucinated URL with a valid whitelisted source URL
 * (or "" if none), marks urlVerified, and returns audit counts + rejectedSamples.
 */
export function enforceUrlGatekeeper({
  events = [],
  connections = [],
  forecastGrades = [],
  coreDossiers = [],
  urlWhitelist = new Set()
} = {}) {
  const whitelist = normalizeUrlWhitelist(urlWhitelist) || new Set();
  const isWhitelisted = (url) => typeof url === "string" && url.length > 0 && whitelist.has(url);

  let verifiedUrlsCount = 0;
  let rejectedUrlsCount = 0;
  const rejectedSamples = [];
  const rejectedSeen = new Set();

  const recordRejection = (url) => {
    rejectedUrlsCount += 1;
    const clean = String(url || "").trim();
    if (clean && !rejectedSeen.has(clean) && rejectedSamples.length < 25) {
      rejectedSeen.add(clean);
      rejectedSamples.push(clean);
    }
  };

  const eventValidUrlById = new Map();

  for (const ev of events || []) {
    if (!ev || typeof ev !== "object") continue;

    // 1. Audit sources[].url
    if (Array.isArray(ev.sources)) {
      for (const src of ev.sources) {
        if (!src || typeof src !== "object") continue;
        const rawUrl = typeof src.url === "string" ? src.url.trim() : "";
        if (!rawUrl) {
          src.url = "";
          continue;
        }
        if (isWhitelisted(rawUrl)) {
          src.url = rawUrl;
          verifiedUrlsCount += 1;
        } else {
          recordRejection(rawUrl);
          src.url = "";
        }
      }
    }

    const fallbackValidUrl = (Array.isArray(ev.sources)
      ? ev.sources.find((s) => isWhitelisted(s?.url))?.url
      : "") || "";

    // 2. Audit top-level sourceUrl
    const rawPrimary = typeof ev.sourceUrl === "string" ? ev.sourceUrl.trim() : "";
    if (rawPrimary) {
      if (isWhitelisted(rawPrimary)) {
        ev.sourceUrl = rawPrimary;
        ev.urlVerified = true;
        verifiedUrlsCount += 1;
      } else {
        recordRejection(rawPrimary);
        ev.sourceUrl = fallbackValidUrl;
        ev.urlVerified = Boolean(fallbackValidUrl);
      }
    } else if (fallbackValidUrl) {
      ev.sourceUrl = fallbackValidUrl;
      ev.urlVerified = true;
    } else {
      ev.sourceUrl = "";
      ev.urlVerified = false;
    }

    const bestEvUrl = ev.sourceUrl || fallbackValidUrl;
    if (bestEvUrl) {
      if (ev.id) eventValidUrlById.set(ev.id, bestEvUrl);
      if (ev.eventId) eventValidUrlById.set(ev.eventId, bestEvUrl);
    }

    // 3. Audit framing.perspectives[].url
    if (Array.isArray(ev.framing?.perspectives)) {
      for (const p of ev.framing.perspectives) {
        if (!p || typeof p !== "object") continue;
        const pUrl = typeof p.url === "string" ? p.url.trim() : "";
        if (!pUrl) {
          if (bestEvUrl) p.url = bestEvUrl;
          continue;
        }
        if (isWhitelisted(pUrl)) {
          p.url = pUrl;
          verifiedUrlsCount += 1;
        } else {
          recordRejection(pUrl);
          p.url = bestEvUrl || "";
        }
      }
    }
  }

  // 4. Audit any URLs cited on connections
  for (const conn of connections || []) {
    if (!conn || typeof conn !== "object") continue;
    const fallbackConnUrl =
      eventValidUrlById.get(conn.from_event_id) ||
      eventValidUrlById.get(conn.to_event_id) ||
      "";
    for (const field of ["evidenceUrl", "sourceUrl", "url"]) {
      if (conn[field] === undefined || conn[field] === null || conn[field] === "") continue;
      const raw = String(conn[field]).trim();
      if (isWhitelisted(raw)) {
        conn[field] = raw;
        verifiedUrlsCount += 1;
      } else {
        recordRejection(raw);
        conn[field] = fallbackConnUrl;
      }
    }
  }

  // 5. Audit forecastGrades[].evidenceUrl
  for (const fg of forecastGrades || []) {
    if (!fg || typeof fg !== "object") continue;
    const raw = typeof fg.evidenceUrl === "string" ? fg.evidenceUrl.trim() : "";
    if (!raw) {
      fg.evidenceUrl = "";
      fg.urlVerified = false;
      continue;
    }
    if (isWhitelisted(raw)) {
      fg.evidenceUrl = raw;
      fg.urlVerified = true;
      verifiedUrlsCount += 1;
    } else {
      recordRejection(raw);
      fg.evidenceUrl = "";
      fg.urlVerified = false;
    }
  }

  // 6. Audit coreDossiers[].source_url (v3.5)
  for (const ds of coreDossiers || []) {
    if (!ds || typeof ds !== "object") continue;
    const raw = typeof ds.source_url === "string" ? ds.source_url.trim() : "";
    const fallbackUrl = eventValidUrlById.get(ds.event_id) || "";
    if (!raw) {
      ds.source_url = fallbackUrl;
      ds.urlVerified = Boolean(fallbackUrl);
      continue;
    }
    if (isWhitelisted(raw)) {
      ds.source_url = raw;
      ds.urlVerified = true;
      verifiedUrlsCount += 1;
    } else {
      recordRejection(raw);
      ds.source_url = fallbackUrl;
      ds.urlVerified = Boolean(fallbackUrl);
    }
  }

  return {
    verifiedUrlsCount,
    rejectedUrlsCount,
    rejectedSamples
  };
}

function buildPassRouting(passKey, session) {
  const chain = getConfiguredModelChain({
    primaryModel: session?.primaryModel || process.env.GEMINI_PRIMARY_MODEL || "gemini-4-hydrogen",
    fallbackModel: session?.fallbackModel || process.env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash"
  });
  const models = chain.map((m) => assertValidGeminiModel(m));
  const defaultLvl = passKey === "pass2" ? "HIGH" : "MEDIUM";
  const modelThinkingLevels = {};
  for (const m of models) {
    modelThinkingLevels[m] = m.includes("3.8") ? "LOW" : defaultLvl;
  }

  return {
    models,
    thinkingLevel: defaultLvl,
    modelThinkingLevels
  };
}

/**
 * v4.0 100% Arabic Enforcement Post-Validation Gate:
 * Inspects Top-5 operational events and core_dossiers; if any Arabic title/summary
 * contains > 20% Latin characters (excluding standard acronyms like NATO, US, UN, T1),
 * automatically translates/normalizes it via Gemini (or strips Latin leak cleanly).
 */
export async function enforceArabicTop5Titles({
  events = [],
  coreDossiers = [],
  apiKey = process.env.GEMINI_API_KEY,
  models = getConfiguredModelChain(),
  session = null,
  paceMs = 0,
  backoffMs = DEFAULT_BACKOFF_MS,
  fetchImpl = fetch
} = {}) {
  const rankedEvents = [...(events || [])]
    .filter((e) => e && !e.is_opinion)
    .sort((a, b) => (Number(b.severity) || 0) - (Number(a.severity) || 0))
    .slice(0, 8);

  const needsFix = [];
  for (const ev of rankedEvents) {
    ev.title_ar = stripRedundantCityPrefix(ev.title_ar || "", ev.location_ar, ev.location_en);
    if (isLatinDominantTitle(ev.title_ar || "")) {
      needsFix.push({ kind: "event", id: ev.id, text: ev.title_ar || ev.title_en || "", location_ar: ev.location_ar || "" });
    }
  }
  for (let i = 0; i < (coreDossiers || []).length; i++) {
    const ds = coreDossiers[i];
    if (!ds) continue;
    ds.title_ar = stripRedundantCityPrefix(ds.title_ar || "", ds.location_ar);
    if (isLatinDominantTitle(ds.title_ar || "")) {
      needsFix.push({ kind: "dossier", id: String(i), text: ds.title_ar || ds.title_en || "", location_ar: ds.location_ar || "" });
    }
  }

  if (!needsFix.length || !apiKey) {
    return { translatedCount: 0, attempts: [], modelErrors: [] };
  }

  const prompt = `Translate the following news headlines into crisp, pure Modern Standard Arabic intelligence headlines (NO city prefix at start, NO English words except standard acronyms like NATO/OPEC/UN/US).
Return STRICT JSON: { "items": [ { "kind": "event|dossier", "id": "...", "title_ar": "..." } ] }
Input:
${JSON.stringify(needsFix)}`;

  const res = await callGeminiWithFallback({
    models,
    tier: "post_arabic_gate",
    prompt,
    apiKey,
    session,
    paceMs,
    backoffMs,
    fetchImpl,
    temperature: 0.1,
    maxOutputTokens: 2048,
    thinkingLevel: "LOW",
    timeoutMs: 35000
  });

  let translatedCount = 0;
  if (res.ok && Array.isArray(res.data?.items)) {
    const evById = new Map((events || []).map((e) => [e.id, e]));
    for (const item of res.data.items) {
      if (!item?.title_ar) continue;
      const cleanAr = stripRedundantCityPrefix(sanitizeArabicText(item.title_ar, ""));
      if (!cleanAr || isLatinDominantTitle(cleanAr)) continue;
      if (item.kind === "event" && evById.has(item.id)) {
        const target = evById.get(item.id);
        target.title_ar = stripRedundantCityPrefix(cleanAr, target.location_ar, target.location_en);
        target.title = target.title_ar;
        translatedCount += 1;
      } else if (item.kind === "dossier") {
        const idx = Number(item.id);
        if (Number.isInteger(idx) && coreDossiers[idx]) {
          coreDossiers[idx].title_ar = stripRedundantCityPrefix(cleanAr, coreDossiers[idx].location_ar);
          translatedCount += 1;
        }
      }
    }
  }

  return { translatedCount, attempts: res.attempts || [], modelErrors: res.modelErrors || [] };
}

function deriveUrlWhitelistFromInputs(clusters = [], thinkTankInsights = []) {
  const set = new Set();
  for (const c of clusters || []) {
    if (c?.lead?.url) set.add(String(c.lead.url).trim());
    if (c?.sourceUrl) set.add(String(c.sourceUrl).trim());
    for (const s of c?.sources || []) {
      if (s?.url) set.add(String(s.url).trim());
    }
  }
  for (const tt of thinkTankInsights || []) {
    if (tt?.url) set.add(String(tt.url).trim());
  }
  return set;
}

/**
 * 3-Pass Sequential Model-Agnostic Intelligence Pipeline (Marsad Intel v4.0):
 * - Pass 1 (pass1_extract): Extraction, clustering, source audit + fresh think-tank Arabic synthesis
 * - Optional `onAfterPass1`: Post-AI cross-lingual dedupe + GeoGuard + deterministic Single-Source-of-Truth metrics
 * - Pass 2 (pass2_longitudinal): Realist longitudinal analysis consuming immutable `canonicalMetrics`
 * - Kill-Switch: If Pass 2 fails across BOTH Primary & Fallback, aborts cleanly with `aiFailed: true` (0 slop)
 * - Pass 3 (pass3_adversarial): Adversarial self-critique & cold realist Arabic polish (Zero AI Math)
 * - Post-AI: 100% Arabic Top-5 Gate + Deterministic URL Gatekeeper
 */
export async function runThreePassGen4Pipeline({
  clusters = [],
  thinkTankInsights = [],
  researchBriefs = null,
  cumulativeMemory = null,
  previousMemory = null,
  calibrationLessons = [],
  canonicalMetrics = null,
  onAfterPass1 = null,
  runMode = EXECUTION_MODES.SCHEDULED_BRIEF,
  urlWhitelist = null,
  apiKey = process.env.GEMINI_API_KEY,
  apiTier = process.env.MARSAD_API_TIER || "free",
  primaryModel = process.env.GEMINI_PRIMARY_MODEL || "gemini-4-hydrogen",
  fallbackModel = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash",
  forceDeep = false,
  forceReports = false,
  previousLatest = null,
  chunkSize = TIER1_CHUNK_SIZE,
  paceMs = DEFAULT_PACE_MS,
  backoffMs = DEFAULT_BACKOFF_MS,
  nowMs = Date.now(),
  session = null,
  fetchImpl = fetch
} = {}) {
  const requestedTier = normalizeApiTier(apiTier);
  const activeSession = session || createModelSession({
    paceMs,
    backoffMs,
    apiTier: requestedTier,
    primaryModel,
    fallbackModel
  });
  if (requestedTier === "free") {
    activeSession.downgradedToFree = true;
  }

  const rawBriefs = Array.isArray(researchBriefs) ? researchBriefs : (thinkTankInsights || []);
  const effectiveWhitelist = normalizeUrlWhitelist(urlWhitelist) || deriveUrlWhitelistFromInputs(clusters, rawBriefs);

  const passModels = { pass1: null, pass2: null, pass3: null };
  const passLatencies = { pass1Ms: 0, pass2Ms: 0, pass3Ms: 0 };
  const allAttempts = [];
  const allModelErrors = [];

  // Filter stale (> 48h) clusters unless explicitly linked as context
  let staleDroppedCount = 0;
  const freshClusters = [];
  for (const c of clusters || []) {
    const pub = c?.publishedAtUtc || c?.published_at || c?.lead?.publishedAtUtc || c?.lead?.published_at;
    const ageMin = c?.ageMinutes !== undefined ? c.ageMinutes : computeAgeMinutes(pub, nowMs);
    if (ageMin !== null && ageMin > MAX_BREAKING_AGE_MINUTES && !c?.contextLinked) {
      staleDroppedCount += 1;
      continue;
    }
    freshClusters.push(c);
  }

  // Filter fresh think-tank research briefs (<= 7d)
  const freshResearchBriefs = rawBriefs.filter((tt) => {
    const pub = tt?.publishedAtUtc || tt?.published_at;
    if (!pub) return true;
    const ageMin = computeAgeMinutes(pub, nowMs);
    return ageMin === null || ageMin <= MAX_THINK_TANK_AGE_MINUTES;
  });

  // =========================================================================
  // PASS 1 — Extraction, Clustering, Source Audit & Think-Tank Synthesis
  // =========================================================================
  const p1Start = Date.now();
  const p1Route = buildPassRouting("pass1", activeSession);

  const fastResult = await runFastTriage(freshClusters, {
    apiKey,
    modelsOverride: p1Route.models,
    thinkingLevel: p1Route.thinkingLevel,
    modelThinkingLevels: p1Route.modelThinkingLevels,
    chunkSize,
    session: activeSession,
    paceMs,
    backoffMs,
    nowMs,
    fetchImpl
  });
  allAttempts.push(...(fastResult.attempts || []));
  allModelErrors.push(...(fastResult.modelErrors || []));

  const ttResult = await runThinkTankSynthesis(freshResearchBriefs, {
    apiKey,
    modelsOverride: p1Route.models,
    thinkingLevel: p1Route.thinkingLevel,
    modelThinkingLevels: p1Route.modelThinkingLevels,
    session: activeSession,
    paceMs,
    backoffMs,
    fetchImpl
  });
  allAttempts.push(...(ttResult.attempts || []));
  allModelErrors.push(...(ttResult.modelErrors || []));

  passModels.pass1 = fastResult.activeFastModel || (ttResult.modelUsed && ttResult.modelUsed !== "heuristic" ? ttResult.modelUsed : null);
  passLatencies.pass1Ms = Date.now() - p1Start;

  let pass1Events = fastResult.events || [];
  let effectiveCanonicalMetrics = canonicalMetrics;
  const finalThinkTanks = ttResult.insights || [];

  // Optional deterministic hook: dedupe + GeoGuard + compute Single Source of Truth BEFORE Pass 2!
  if (typeof onAfterPass1 === "function") {
    const hookRes = await onAfterPass1(pass1Events);
    if (hookRes?.events) pass1Events = hookRes.events;
    if (hookRes?.canonicalMetrics) effectiveCanonicalMetrics = hookRes.canonicalMetrics;
  }
  if (!effectiveCanonicalMetrics) {
    effectiveCanonicalMetrics = computeCanonicalMetrics({
      events: pass1Events,
      runsHistory: cumulativeMemory?.runs || cumulativeMemory?.lastFiveRuns || [],
      runMode
    });
  }

  // =========================================================================
  // PASS 2 — Realist Cumulative Longitudinal Analysis (Zero AI Math)
  // =========================================================================
  const p2Start = Date.now();
  const p2Route = buildPassRouting("pass2", activeSession);

  const pass2Result = await runDeepBrief(pass1Events, {
    thinkTankInsights: finalThinkTanks,
    previousMemory,
    cumulativeMemory,
    calibrationLessons,
    canonicalMetrics: effectiveCanonicalMetrics,
    runMode,
    nowMs,
    urlWhitelist: effectiveWhitelist,
    apiKey,
    modelsOverride: p2Route.models,
    thinkingLevel: p2Route.thinkingLevel,
    modelThinkingLevels: p2Route.modelThinkingLevels,
    tier: "pass2_longitudinal",
    session: activeSession,
    paceMs,
    backoffMs,
    fetchImpl
  });
  allAttempts.push(...(pass2Result.attempts || []));
  allModelErrors.push(...(pass2Result.modelErrors || []));

  passModels.pass2 = pass2Result.ok ? pass2Result.activeDeepModel : null;
  passLatencies.pass2Ms = Date.now() - p2Start;
  if (!effectiveCanonicalMetrics && pass2Result.canonicalMetrics) {
    effectiveCanonicalMetrics = pass2Result.canonicalMetrics;
  }

  // =========================================================================
  // v4.0 TOTAL-FAILURE KILL-SWITCH:
  // If BOTH Primary and Fallback failed on Pass 2, abort cleanly with ZERO slop!
  // =========================================================================
  if (pass2Result.aiFailed || !pass2Result.ok) {
    return {
      ok: false,
      aiFailed: true,
      failureReason: pass2Result.failureReason || "total_ai_failure",
      runMode,
      scoreStatus: "ai_failed",
      aiMode: "ai_failed",
      apiTierMode: "ai_failed",
      events: pass1Events,
      thinkTankInsights: finalThinkTanks,
      researchBriefs: finalThinkTanks,
      canonicalMetrics: effectiveCanonicalMetrics,
      passModels,
      passLatencies,
      modelsUsed: [...new Set([passModels.pass1].filter(Boolean))],
      activeFastModel: passModels.pass1 || null,
      activeDeepModel: null,
      operationsCount: activeSession.operationsCount,
      attempts: allAttempts,
      modelErrors: allModelErrors,
      _meta: { forceDeep, forceReports, hadPreviousLatest: Boolean(previousLatest), runMode }
    };
  }

  // =========================================================================
  // PASS 3 — Adversarial Quality & Verification Pass (Self-Critique)
  // =========================================================================
  const p3Start = Date.now();
  const p3Route = buildPassRouting("pass3", activeSession);

  const pass3Result = await runAdversarialAuditPass(pass2Result, pass1Events, {
    models: p3Route.models,
    thinkingLevel: p3Route.thinkingLevel,
    modelThinkingLevels: p3Route.modelThinkingLevels,
    calibrationLessons,
    runMode,
    apiKey,
    session: activeSession,
    paceMs,
    backoffMs,
    fetchImpl
  });
  allAttempts.push(...(pass3Result.attempts || []));
  allModelErrors.push(...(pass3Result.modelErrors || []));

  passModels.pass3 = pass3Result.ok ? pass3Result.modelUsed : null;
  passLatencies.pass3Ms = Date.now() - p3Start;

  const auditedEvents = pass3Result.events || pass1Events;
  const finalDraft = pass3Result.draft || pass2Result;

  // =========================================================================
  // POST-AI 100% ARABIC TOP-5 GATE + DETERMINISTIC URL GATEKEEPER
  // =========================================================================
  const arabicGate = await enforceArabicTop5Titles({
    events: auditedEvents,
    coreDossiers: finalDraft.core_dossiers || [],
    apiKey,
    models: p1Route.models,
    session: activeSession,
    paceMs,
    backoffMs,
    fetchImpl
  });
  allAttempts.push(...(arabicGate.attempts || []));
  allModelErrors.push(...(arabicGate.modelErrors || []));

  const urlAudit = enforceUrlGatekeeper({
    events: auditedEvents,
    connections: finalDraft.connections || [],
    forecastGrades: finalDraft.forecast_grades || [],
    coreDossiers: finalDraft.core_dossiers || [],
    urlWhitelist: effectiveWhitelist
  });

  const modelsUsed = [...new Set([passModels.pass1, passModels.pass2, passModels.pass3].filter(Boolean))];
  const usedPaidModel = modelsUsed.some((m) => PAID_ONLY_MODELS.has(m));
  const apiTierMode = usedPaidModel ? "paid_v4" : "free_v4";

  return {
    ok: true,
    aiFailed: false,
    events: auditedEvents,
    thinkTankInsights: finalThinkTanks,
    researchBriefs: finalThinkTanks,
    canonicalMetrics: effectiveCanonicalMetrics || finalDraft.metrics || null,
    metrics: effectiveCanonicalMetrics || finalDraft.metrics || null,
    aiEnrichedCount: fastResult.aiEnrichedCount || 0,
    aiDroppedCount: fastResult.aiDroppedCount || 0,
    staleDroppedCount,
    aiThinkTanksEnriched: ttResult.enrichedCount || 0,
    chunksProcessed: fastResult.chunksProcessed || 0,
    arabicGateTranslatedCount: arabicGate.translatedCount || 0,

    // Pass 2 + Pass 3 validated intelligence outputs (v4.0)
    runMode,
    scoreStatus: "deterministic_v4",
    global_tension: finalDraft.global_tension,
    gulf_tension: finalDraft.gulf_tension,
    ma7Global: finalDraft.ma7Global ?? finalDraft.global_tension,
    ma7Gulf: finalDraft.ma7Gulf ?? finalDraft.gulf_tension,
    tension_index: finalDraft.global_tension,
    tension_delta: finalDraft.tension_delta,
    gulf_tension_delta: finalDraft.gulf_tension_delta,
    delta_justification_ar: finalDraft.delta_justification_ar || "",
    tension_level_ar: finalDraft.tension_level_ar,
    tension_level_en: finalDraft.tension_level_en,
    gulf_tension_level_ar: finalDraft.gulf_tension_level_ar,
    gulf_tension_level_en: finalDraft.gulf_tension_level_en,
    bluf: finalDraft.bluf,
    core_dossiers: finalDraft.core_dossiers || [],
    signposts_72h: finalDraft.signposts_72h || [],
    what_changed_since_last_run: finalDraft.what_changed_since_last_run,
    overall_synthesis: finalDraft.overall_synthesis,
    four_lenses: finalDraft.four_lenses,
    calibration_review: finalDraft.calibration_review,
    calibration_lessons: finalDraft.calibration_lessons || [],
    executive_brief: finalDraft.executive_brief,
    connections: finalDraft.connections,
    macro_matrix: finalDraft.macro_matrix,
    forecast_grades: finalDraft.forecast_grades,
    open_forecasts: finalDraft.open_forecasts,
    audit_summary: pass3Result.audit_summary,

    // Gatekeeper & telemetry
    urlAudit,
    passModels,
    passLatencies,
    modelsUsed,
    activeFastModel: passModels.pass1 || passModels.pass2,
    activeDeepModel: passModels.pass3 || passModels.pass2,
    apiTierMode,
    aiMode: "gemini_live",
    operationsCount: activeSession.operationsCount,
    attempts: allAttempts,
    modelErrors: allModelErrors,
    _meta: { forceDeep, forceReports, hadPreviousLatest: Boolean(previousLatest), runMode }
  };
}

export function updateMemory(previousMemory, deepResult, events = [], timestamp = new Date().toISOString()) {
  const prevCycles = Array.isArray(previousMemory?.cycles) ? previousMemory.cycles : [];
  const topStorylines = [...(events || [])]
    .sort(
      (a, b) =>
        (b.severity - a.severity) ||
        ((b.corroborationCount || b.source_count || 1) - (a.corroborationCount || a.source_count || 1))
    )
    .slice(0, 6)
    .map((e) => ({
      location_en: e.location_en,
      location_ar: e.location_ar,
      title_en: e.title_en,
      title_ar: e.title_ar,
      severity: e.severity
    }));

  const globalTension = deepResult?.global_tension ?? deepResult?.tension_index ?? 50;
  const gulfTension = deepResult?.gulf_tension ?? computeGulfTension(events).index;

  const newEntry = {
    timestamp,
    tension_index: globalTension,
    gulf_tension: gulfTension,
    tension_delta: deepResult?.tension_delta || 0,
    active_storylines: topStorylines,
    watchpoints: deepResult?.calibration_review?.watchpoints || [],
    open_hypotheses: deepResult?.calibration_review?.open_hypotheses || []
  };

  const nextCycles = [...prevCycles, newEntry].slice(-MEMORY_MAX_CYCLES);

  return {
    schema_version: "3.0.0",
    updated_at: timestamp,
    max_cycles: MEMORY_MAX_CYCLES,
    cycles_count: nextCycles.length,
    cycles: nextCycles
  };
}
