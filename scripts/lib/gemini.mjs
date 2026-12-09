import { getLocationById } from "./geo.mjs";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export const DEFAULT_FAST_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_DEEP_MODEL = "gemini-4-neon";
export const FAST_FALLBACK_CHAIN = [
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.7-flash",
  "gemini-3.8-flash",
  "gemini-4-hydrogen"
];
export const DEEP_FALLBACK_CHAIN = [
  "gemini-4-neon",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite"
];
export const TIER1_CHUNK_SIZE = 20;
export const MEMORY_MAX_CYCLES = 14;
export const DEFAULT_PACE_MS = 3000;
export const DEFAULT_BACKOFF_MS = [5000, 12000];
export const MAX_GEMINI_OPERATIONS_PER_RUN = 6;

const FOREIGN_SCRIPT_RE = /[\u0590-\u05FF\u0400-\u04FF\u0370-\u03FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]+/g;

const ARABIC_SPELLING_FIXES = [
  [/الناطعات/g, "الناقلات"],
  [/ناطعات/g, "ناقلات"],
  [/ناطعة/g, "ناقلة"]
];

export function createModelSession({
  paceMs = DEFAULT_PACE_MS,
  backoffMs = DEFAULT_BACKOFF_MS,
  maxOperations = MAX_GEMINI_OPERATIONS_PER_RUN
} = {}) {
  return {
    blockedModels: new Set(),
    degradedModels: new Set(),
    succeededModels: new Set(),
    winningFastModel: null,
    winningDeepModel: null,
    operationsCount: 0,
    lastRequestAt: 0,
    paceMs,
    backoffMs,
    maxOperations
  };
}

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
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

export function buildModelChain(preferred, defaults, winningModel = null) {
  const seen = new Set();
  const chain = [];
  // Prioritize the already-proven winning model in this run so subsequent chunks skip failing models immediately
  for (const m of [winningModel, preferred, ...defaults]) {
    const clean = (m || "").trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      chain.push(clean);
    }
  }
  return chain;
}

export function stripLeadingBracketPrefix(title) {
  if (!title) return "";
  return String(title).replace(/^\s*\[[^\]]{1,40}\]\s*/, "").trim();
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
    if (msg) return String(msg).slice(0, 140);
  } catch {}
  return String(rawBody).replace(/\s+/g, " ").trim().slice(0, 140);
}

function isHardQuotaOrAuthBlock(status, errSnippet) {
  if (status === 401 || status === 403 || status === 404) return true;
  // Free-tier 0-quota billing error on premium models (e.g. gemini-4-neon) should be cached immediately
  if (status === 429 && /(plan and billing|billing details|quota.*0|limit:\s*0)/i.test(errSnippet || "")) {
    return true;
  }
  return false;
}

export async function callGeminiWithFallback({
  models,
  prompt,
  systemInstruction = "",
  tier = "general",
  apiKey = process.env.GEMINI_API_KEY,
  temperature = 0.2,
  maxOutputTokens = 8192,
  thinkingLevel = "LOW",
  timeoutMs = 70000,
  session = null,
  paceMs = undefined,
  backoffMs = undefined,
  fetchImpl = fetch
}) {
  const activeSession = session || createModelSession({
    paceMs: paceMs ?? DEFAULT_PACE_MS,
    backoffMs: backoffMs ?? DEFAULT_BACKOFF_MS
  });
  const effectivePaceMs = paceMs ?? activeSession.paceMs ?? DEFAULT_PACE_MS;
  const effectiveBackoffMs = backoffMs ?? activeSession.backoffMs ?? DEFAULT_BACKOFF_MS;

  const attempts = [];
  const modelErrors = [];

  if (!apiKey || !String(apiKey).trim()) {
    const err = { tier, model: models?.[0] || "none", status: 0, reason: "GEMINI_API_KEY not configured" };
    return {
      ok: false,
      modelUsed: "heuristic",
      mode: "heuristic_fallback",
      data: null,
      attempts: [err],
      modelErrors: [err]
    };
  }

  // Enforce clean per-run pacing between sequential Gemini operations
  if (activeSession.lastRequestAt > 0 && effectivePaceMs > 0) {
    const elapsed = Date.now() - activeSession.lastRequestAt;
    if (elapsed < effectivePaceMs) {
      await sleep(effectivePaceMs - elapsed);
    }
  }
  activeSession.operationsCount += 1;

  // Try healthy models first; demote models that previously hit 503/timeout to the end of this chunk's queue
  const eligible = models.filter((m) => !activeSession.blockedModels.has(m));
  const orderedModels = [
    ...eligible.filter((m) => !activeSession.degradedModels?.has(m)),
    ...eligible.filter((m) => activeSession.degradedModels?.has(m))
  ];

  for (let mIdx = 0; mIdx < orderedModels.length; mIdx++) {
    const model = orderedModels[mIdx];
    const hasHealthyAlternatives = mIdx < orderedModels.length - 1;

    const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const generationConfig = {
      temperature,
      maxOutputTokens,
      responseMimeType: "application/json"
    };
    if (thinkingLevel && /^gemini-(3|4)/i.test(model)) {
      generationConfig.thinkingConfig = { thinkingLevel };
    }
    const body = {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig
    };
    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    // Full retry ladder (5s -> 12s) when single/last model; fast 1-retry (5s) when fresh healthy models are waiting
    const retriesForModel = hasHealthyAlternatives ? Math.min(1, effectiveBackoffMs.length) : effectiveBackoffMs.length;
    const maxTries = 1 + retriesForModel;
    for (let tryIdx = 0; tryIdx < maxTries; tryIdx++) {
      const reqStart = Date.now();
      activeSession.lastRequestAt = reqStart;
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs)
        });
        const elapsedMs = Date.now() - reqStart;

        if (!res.ok) {
          const status = res.status;
          let errSnippet = "";
          try {
            errSnippet = summarizeErrorBody(await res.text());
          } catch {}
          const record = { tier, model, status, reason: `HTTP ${status}${errSnippet ? `: ${errSnippet}` : ""}` };
          attempts.push(record);
          modelErrors.push(record);
          console.log(`[Marsad Gemini] ${tier} -> ${model} (try ${tryIdx + 1}): ${record.reason} (${elapsedMs}ms)`);

          const previouslySucceeded = activeSession.succeededModels?.has(model);
          if (status === 401 || status === 403 || status === 404 || (!previouslySucceeded && isHardQuotaOrAuthBlock(status, errSnippet))) {
            activeSession.blockedModels.add(model);
            break; // Immediately move to next model in fallback chain
          }

          // If a previously working model hits 429 RPM and alternatives exist, switch to another model's fresh RPM bucket
          if (status === 429 && previouslySucceeded && hasHealthyAlternatives) {
            activeSession.degradedModels?.add(model);
            break;
          }

          // Transient 429 RPM or 503 high demand -> exponential backoff retry (5s -> 12s)
          if ((status === 429 || status === 503 || status === 500) && tryIdx < retriesForModel) {
            await sleep(effectiveBackoffMs[tryIdx]);
            continue;
          }
          if (status === 503 || status === 429) {
            activeSession.degradedModels?.add(model);
          }
          break; // Exhausted retries on this model -> move to next model in chain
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
        attempts.push({ tier, model, status: res.status, reason: "ok" });
        console.log(`[Marsad Gemini] ${tier} -> ${model}: OK (${elapsedMs}ms)`);
        return {
          ok: true,
          modelUsed: model,
          mode: "gemini_live",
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
          reason: isTimeout ? `Timeout after ${timeoutMs}ms` : (err?.message || "Network error").slice(0, 140)
        };
        attempts.push(record);
        modelErrors.push(record);
        console.log(`[Marsad Gemini] ${tier} -> ${model} (try ${tryIdx + 1}): ${record.reason} (${elapsedMs}ms)`);
        if (isTimeout) {
          activeSession.degradedModels?.add(model);
          break;
        }
        if (tryIdx < retriesForModel) {
          await sleep(effectiveBackoffMs[tryIdx]);
          continue;
        }
        break;
      }
    }
  }

  return {
    ok: false,
    modelUsed: "heuristic",
    mode: "heuristic_fallback",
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
  if (forceDeep || forceReports) return { run: true, reason: forceDeep ? "force_deep_brief" : "force_reports" };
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
  const lead = cluster.lead;
  const arSource = cluster.sources.find((s) => s.lang === "ar");
  const enSource = cluster.sources.find((s) => s.lang === "en");
  const catLabel = CATEGORY_LABELS[lead.category] || CATEGORY_LABELS.geopolitics;

  const title_ar = arSource
    ? stripLeadingBracketPrefix(arSource.title)
    : `${lead.location_ar}: ${stripLeadingBracketPrefix(lead.title)}`;
  const title_en = enSource
    ? stripLeadingBracketPrefix(enSource.title)
    : `${lead.location_en}: ${stripLeadingBracketPrefix(lead.title)}`;

  const summary_ar = arSource
    ? (arSource.snippet || `تطور في ${lead.location_ar} ضمن ملف ${catLabel.ar}، نقلاً عن ${arSource.source_ar}.`)
    : `تطور مرصود في ${lead.location_ar} (${catLabel.ar}) وفق ${lead.source_ar}: ${lead.snippet || lead.title}`.slice(0, 220);

  const summary_en = enSource
    ? (enSource.snippet || `Development tracked in ${lead.location_en} (${catLabel.en}) reported by ${enSource.source_en}.`)
    : `Tracked in ${lead.location_en} (${catLabel.en}) via ${lead.source_en}: ${lead.snippet || lead.title}`.slice(0, 220);

  const ev = {
    id: cluster.cluster_id,
    title_ar,
    title_en,
    summary_ar,
    summary_en,
    category: lead.category,
    severity: lead.severity,
    region: lead.region,
    location_id: lead.location_id,
    location_ar: lead.location_ar,
    location_en: lead.location_en,
    lat: lead.lat,
    lng: lead.lng,
    is_chokepoint: Boolean(lead.is_chokepoint),
    chokepoint_id: lead.chokepoint_id || null,
    published_at: cluster.published_at,
    source_count: cluster.source_count,
    perspectives: cluster.perspectives,
    impact_tags: buildImpactTags(lead),
    framing: buildHeuristicFraming(cluster),
    ai_enriched: false,
    sources: cluster.sources.map((s) => ({
      source_id: s.source_id,
      source_ar: s.source_ar,
      source_en: s.source_en,
      region_bias: s.region_bias,
      lang: s.lang,
      title: s.title,
      snippet: s.snippet,
      url: s.url,
      published_at: s.published_at
    }))
  };
  ev.lenses_micro = buildMicroLenses(ev);
  return ev;
}

function buildFastTriagePrompt(batch) {
  const compactInput = batch.map((c) => ({
    id: c.cluster_id,
    location_id: c.lead.location_id,
    location_en: c.lead.location_en,
    lat: c.lead.lat,
    lng: c.lead.lng,
    region: c.lead.region,
    default_category: c.lead.category,
    default_severity: c.lead.severity,
    sources: c.sources.slice(0, 4).map((s) => ({
      name: s.source_en,
      bias: s.region_bias,
      lang: s.lang,
      title: s.title,
      snippet: s.snippet
    }))
  }));

  return `You are a senior bilingual (Arabic & English) geopolitical and global markets intelligence analyst for Marsad Intel (مرصد).
Process EVERY single cluster below (${batch.length} items) and return STRICT JSON matching this exact schema:
{
  "items": [
    {
      "id": "evt-1",
      "drop": false,
      "title_ar": "Fluent Modern Standard Arabic headline ONLY (NO English sentences, NO Hebrew/foreign characters, NO [Location] brackets)",
      "title_en": "Fluent English intelligence headline (NO [Location] brackets)",
      "summary_ar": "1-2 sentence factual Arabic summary (<= 200 chars, pure Arabic)",
      "summary_en": "1-2 sentence factual English summary (<= 200 chars)",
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
- Every *_ar field MUST be 100% fluent Arabic (use "ناقلات" for tankers). NEVER mix English sentences or Hebrew/Cyrillic characters into *_ar fields.
- Keep summaries crisp (<= 160 chars) so output stays fast and complete.
- Set "drop": true for sports, entertainment, local traffic/crime, celebrity news, and minor university HR personnel stories.
- Corporate earnings/profits (e.g. Trafigura profits) MUST be capped at severity 3-4 and located at company HQ/market hub (geneva, london, or hormuz — NEVER tehran S5).
- US tech mergers (Tesla/SpaceX/xAI/OpenAI) MUST be located in san-francisco or washington (NEVER beijing).
- Calibrate severity strictly: 5=Active military strike/chokepoint disruption/sovereign or central-bank shock, 4=Major geopolitical/energy/market move, 3=Significant regional/sector signal, 2=Routine update, 1=Low impact.

Clusters:
${JSON.stringify(compactInput)}`;
}

/**
 * Tier-1 Fast Triage (v2.2):
 * Processes up to 60 events in <= 4 paced chunks of 15, caches the winning working model
 * across chunks, skips permanently blocked 403/404 models, and retries transient 429/503
 * with exponential backoff (5s -> 12s).
 */
export async function runFastTriage(clusters, {
  apiKey = process.env.GEMINI_API_KEY,
  fastModel = process.env.GEMINI_FAST_MODEL || DEFAULT_FAST_MODEL,
  chunkSize = TIER1_CHUNK_SIZE,
  session = null,
  paceMs = undefined,
  backoffMs = undefined,
  fetchImpl = fetch
} = {}) {
  const capped = clusters.slice(0, 60);
  const baseline = capped.map(buildHeuristicTriageEvent);
  const activeSession = session || createModelSession({
    paceMs: paceMs ?? DEFAULT_PACE_MS,
    backoffMs: backoffMs ?? DEFAULT_BACKOFF_MS
  });

  if (!apiKey || !capped.length) {
    return {
      events: baseline,
      activeFastModel: "heuristic",
      aiMode: "heuristic_fallback",
      aiEnrichedCount: 0,
      aiDroppedCount: 0,
      chunksProcessed: 0,
      attempts: [{ tier: "tier1_fast", model: fastModel, status: 0, reason: "GEMINI_API_KEY not configured" }],
      modelErrors: [{ tier: "tier1_fast", model: fastModel, status: 0, reason: "GEMINI_API_KEY not configured" }]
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
    const models = buildModelChain(fastModel, FAST_FALLBACK_CHAIN, activeSession.winningFastModel);
    const result = await callGeminiWithFallback({
      models,
      tier: `tier1_chunk_${chunkIdx + 1}`,
      prompt: buildFastTriagePrompt(batch),
      apiKey,
      session: activeSession,
      paceMs,
      backoffMs,
      fetchImpl,
      temperature: 0.15,
      maxOutputTokens: 8192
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

  // Single clean recovery pass ONLY if a few items were omitted and we remain within operation budget
  if (anyLiveSuccess) {
    const missingClusters = capped.filter((c) => !enrichedById.has(c.cluster_id));
    if (missingClusters.length > 0 && activeSession.operationsCount < activeSession.maxOperations) {
      const models = buildModelChain(fastModel, FAST_FALLBACK_CHAIN, activeSession.winningFastModel);
      const retryRes = await callGeminiWithFallback({
        models,
        tier: "tier1_retry",
        prompt: buildFastTriagePrompt(missingClusters.slice(0, 15)),
        apiKey,
        session: activeSession,
        paceMs,
        backoffMs,
        fetchImpl,
        temperature: 0.15,
        maxOutputTokens: 8192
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

    merged.push({
      ...ev,
      title_ar: sanitizeArabicText(ai.title_ar, ev.title_ar),
      title_en: ai.title_en ? stripLeadingBracketPrefix(ai.title_en) : ev.title_en,
      summary_ar: sanitizeArabicText(ai.summary_ar, ev.summary_ar),
      summary_en: ai.summary_en ? String(ai.summary_en).trim() : ev.summary_en,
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
    activeFastModel: anyLiveSuccess ? resolvedModel : "heuristic",
    aiMode: anyLiveSuccess ? "gemini_live" : "heuristic_fallback",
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
  session = null,
  paceMs = undefined,
  backoffMs = undefined,
  fetchImpl = fetch
} = {}) {
  if (!apiKey || !thinkTankInsights?.length) {
    return {
      insights: thinkTankInsights || [],
      enrichedCount: 0,
      modelErrors: []
    };
  }

  const activeSession = session || createModelSession({
    paceMs: paceMs ?? DEFAULT_PACE_MS,
    backoffMs: backoffMs ?? DEFAULT_BACKOFF_MS
  });
  const models = buildModelChain(fastModel, FAST_FALLBACK_CHAIN, activeSession.winningFastModel);
  const input = thinkTankInsights.map((tt) => ({
    id: tt.id,
    center: tt.center_en,
    lang: tt.lang,
    title: tt.title_en,
    snippet: tt.snippet
  }));

  const prompt = `You are a bilingual strategic research editor for Marsad Intel (مرصد).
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

Papers:
${JSON.stringify(input)}`;

  const res = await callGeminiWithFallback({
    models,
    tier: "think_tanks",
    prompt,
    apiKey,
    session: activeSession,
    paceMs,
    backoffMs,
    fetchImpl,
    temperature: 0.15,
    maxOutputTokens: 8192
  });

  if (!res.ok || !Array.isArray(res.data?.items)) {
    return {
      insights: thinkTankInsights,
      enrichedCount: 0,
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
    modelErrors: res.modelErrors || []
  };
}

function coordDistance(a, b) {
  const dLat = a.lat - b.lat;
  const dLng = a.lng - b.lng;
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

export function computeTensionIndex(events) {
  if (!events?.length) return { index: 25, level_ar: "هادئ نسبياً", level_en: "Low / Stable" };
  const sev5 = events.filter((e) => e.severity >= 5).length;
  const sev4 = events.filter((e) => e.severity === 4).length;
  const sev3 = events.filter((e) => e.severity === 3).length;
  const menaHigh = events.filter((e) => e.region === "mena" && e.severity >= 4).length;
  const chokepointHigh = events.filter((e) => e.is_chokepoint && e.severity >= 4).length;

  const raw = 28 + Math.min(30, sev5 * 7) + Math.min(20, sev4 * 1.4) + Math.min(8, sev3 * 0.25) + Math.min(8, menaHigh * 2) + Math.min(6, chokepointHigh * 3);
  const index = Math.max(10, Math.min(98, Math.round(raw)));

  let level_ar = "معتدل";
  let level_en = "Moderate";
  if (index >= 80) {
    level_ar = "حرج — استنفار عالٍ";
    level_en = "Critical Alert";
  } else if (index >= 65) {
    level_ar = "مرتفع — تصعيد نشط";
    level_en = "Elevated Tension";
  } else if (index >= 45) {
    level_ar = "حذر — تقلب متزايد";
    level_en = "Guarded / Volatile";
  }
  return { index, level_ar, level_en };
}

export function buildHeuristicDeepBrief(events, thinkTankInsights = [], previousMemory = null) {
  const sorted = [...events].sort((a, b) => (b.severity - a.severity) || (b.source_count - a.source_count));
  const highSev = sorted.filter((e) => e.severity >= 4);
  const sev5 = sorted.filter((e) => e.severity >= 5);
  const menaEvents = sorted.filter((e) => e.region === "mena");
  const energyEvents = sorted.filter((e) => e.category === "energy");
  const marketEvents = sorted.filter((e) => e.category === "markets");
  const techEvents = sorted.filter((e) => e.category === "tech");
  const geoEvents = sorted.filter((e) => e.category === "geopolitics");

  const tension = computeTensionIndex(sorted);
  const prevCycle = previousMemory?.cycles?.length
    ? previousMemory.cycles[previousMemory.cycles.length - 1]
    : null;
  const tension_delta = prevCycle && Number.isFinite(prevCycle.tension_index)
    ? tension.index - prevCycle.tension_index
    : 0;

  const lead1 = sorted[0];
  const leadEnergy = energyEvents[0];
  const leadMarket = marketEvents.find((e) => e.region !== "mena") || marketEvents[0];
  const ttCount = thinkTankInsights.length;

  const overall_synthesis = {
    ar: `يرصد مرصد حالياً ${sorted.length} تطوراً استراتيجياً نشطاً (${sev5.length} بؤر حرجة و${highSev.length} أحداث عالية الخطورة) مع تسجيل مؤشر التوتر عند ${tension.index}/100 (${tension.level_ar}). يتصدر المشهد ${lead1 ? `تطور ${lead1.location_ar} (${lead1.title_ar})` : "حراك جيوسياسي متعدد المسارح"} بالتوازي مع تفاعل أسواق الطاقة${leadEnergy ? ` حول ${leadEnergy.location_ar}` : ""} والأسواق العالمية${leadMarket ? ` في ${leadMarket.location_ar}` : ""}، وبإسناد تحليلي من ${ttCount} قراءات بحثية لمراكز دراسات غربية وعربية.`,
    en: `Marsad Intel is currently tracking ${sorted.length} high-signal developments (${sev5.length} critical shocks and ${highSev.length} high-severity alerts), placing the Global & Gulf Tension Index at ${tension.index}/100 (${tension.level_en}). The cycle is anchored by ${lead1 ? `${lead1.location_en} (${lead1.title_en})` : "multi-theater geopolitical friction"}, intersecting with energy corridor sensitivity${leadEnergy ? ` around ${leadEnergy.location_en}` : ""}, global market repricing${leadMarket ? ` in ${leadMarket.location_en}` : ""}, and ${ttCount} Western & Arab think-tank assessments.`
  };

  const formatSignalAr = (e) => e.title_ar.startsWith(e.location_ar) ? e.title_ar : `${e.location_ar}: ${e.title_ar}`;
  const formatSignalEn = (e) => e.title_en.startsWith(e.location_en) ? e.title_en : `${e.location_en}: ${e.title_en}`;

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
      analysis_ar: `تسجل غرفة العمليات ${energyEvents.length} إشارات طاقة وشحن و${marketEvents.length} تطورات مالية. تستمر حساسية أسعار النفط الخام وتأمين الناقلات تجاه التوترات الإقليمية، مع انعكاس مباشر على الموازنات الخليجية، تكاليف التجارة الدولية، وتوقعات الفائدة في البنوك المركزية الكبرى.`,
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

  const prevWatchpoints = prevCycle?.watchpoints || [];
  const calibration_review = prevCycle
    ? {
        summary_ar: `مقارنة بالدورة السابقة (${prevCycle.timestamp.slice(0, 16).replace("T", " ")} UTC)، تحرك مؤشر التوتر بمقدار ${tension_delta >= 0 ? `+${tension_delta}` : tension_delta} نقطة ليصل إلى ${tension.index}/100، مع استمرار زخم المسارح الإقليمية الرئيسية وتحديث نقاط المراقبة.`,
        summary_en: `Compared with the prior cycle (${prevCycle.timestamp.slice(0, 16).replace("T", " ")} UTC), the Tension Index moved ${tension_delta >= 0 ? `+${tension_delta}` : tension_delta} points to ${tension.index}/100, with core regional storylines persisting and updated watchpoints calibrated.`,
        confirmed: prevWatchpoints.slice(0, 2).map((w) => ({
          ar: `تأكد استمرار مسار المراقبة: ${w.ar}`,
          en: `Confirmed active watchpoint: ${w.en}`
        })),
        shifted: [
          {
            ar: lead1 ? `تحول الثقل الفوري نحو ${lead1.location_ar} مع تسجيل ${lead1.source_count} مصادر متقاطعة.` : "تبدل نسبي في أولويات التصعيد الإقليمي.",
            en: lead1 ? `Immediate focus shifted toward ${lead1.location_en} with ${lead1.source_count} corroborating sources.` : "Relative rotation in regional escalation priority."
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
        summary_ar: `دورة التأسيس الأولى للذاكرة التراكمية (مؤشر التوتر: ${tension.index}/100). تم تثبيت المسارات النشطة والفرضيات الاستراتيجية للمعايرة الآلية في التحديثات القادمة.`,
        summary_en: `Initial calibration baseline established (Tension Index: ${tension.index}/100). Active storylines and strategic hypotheses have been locked into rolling memory for next-cycle evaluation.`,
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
      ar: `تقاطع التطورات الدولية (${sorted.length} حدثاً عالي الإشارة) يبرز تحركاً في ${fifth.location_ar}: ${fifth.title_ar}`,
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

  const connections = [];
  const usedPairs = new Set();

  function addLink(a, b, label_ar, label_en, rationale_ar, rationale_en) {
    if (!a || !b || a.id === b.id) return;
    if (coordDistance(a, b) < 2.5) return;
    if (isUnrelatedTheaterPair(a.location_id, b.location_id)) return;
    const key = [a.id, b.id].sort().join("--");
    if (usedPairs.has(key)) return;
    usedPairs.add(key);
    connections.push({
      id: `link-${connections.length + 1}`,
      from_event_id: a.id,
      to_event_id: b.id,
      from_lat: a.lat,
      from_lng: a.lng,
      to_lat: b.lat,
      to_lng: b.lng,
      from_location_ar: a.location_ar,
      from_location_en: a.location_en,
      to_location_ar: b.location_ar,
      to_location_en: b.location_en,
      label_ar,
      label_en,
      rationale_ar,
      rationale_en,
      confidence: "medium"
    });
  }

  if (menaEvents[0] && leadMarket) {
    addLink(
      menaEvents[0],
      leadMarket,
      "أثر المخاطر الإقليمية على الأسواق",
      "Regional Risk -> Market Pricing",
      `تطورات ${menaEvents[0].location_ar} تؤثر مباشرة على علاوة المخاطر وتسعير الأصول في ${leadMarket.location_ar}.`,
      `Developments in ${menaEvents[0].location_en} directly feed risk premiums and asset pricing in ${leadMarket.location_en}.`
    );
  }
  const energyHub = energyEvents[0];
  const consumerHub = sorted.find(
    (e) => e.id !== energyHub?.id && (e.region === "asia" || e.region === "europe") && coordDistance(e, energyHub || { lat: 0, lng: 0 }) >= 5
  );
  if (energyHub && consumerHub) {
    addLink(
      energyHub,
      consumerHub,
      "سلاسل إمداد الطاقة والشحن",
      "Energy & Maritime Supply Chain",
      `حركة الطاقة والشحن المرتبطة بـ${energyHub.location_ar} تنعكس على تكاليف الاستيراد والصناعة في ${consumerHub.location_ar}.`,
      `Energy and maritime flows tied to ${energyHub.location_en} impact import costs and industrial margins in ${consumerHub.location_en}.`
    );
  }
  const americasEv = sorted.find((e) => e.region === "americas");
  const asiaEv = sorted.find((e) => e.region === "asia" && e.id !== americasEv?.id);
  if (americasEv && asiaEv) {
    addLink(
      americasEv,
      asiaEv,
      "السياسة التجارية والتقنية",
      "Trade & Strategic Tech Spillover",
      `إشارات السياسة والأسواق في ${americasEv.location_ar} تتقاطع مع سلاسل الإمداد والأسواق الآسيوية في ${asiaEv.location_ar}.`,
      `Policy and market signals in ${americasEv.location_en} intersect directly with Asian trade and tech chains in ${asiaEv.location_en}.`
    );
  }
  const europeEv = sorted.find((e) => e.region === "europe");
  const secondMena = menaEvents.find((e) => e.id !== europeEv?.id && coordDistance(e, europeEv || { lat: 0, lng: 0 }) >= 4);
  if (europeEv && secondMena) {
    addLink(
      europeEv,
      secondMena,
      "تقاطع الأمن الأوروبي والشرق أوسطي",
      "Euro-MENA Security & Energy Axis",
      `التحركات الدبلوماسية والأمنية في ${europeEv.location_ar} ترتبط بملفات الطاقة والاستقرار في ${secondMena.location_ar}.`,
      `Diplomatic and security shifts in ${europeEv.location_en} link to energy security and stability in ${secondMena.location_en}.`
    );
  }
  if (techEvents[0] && leadMarket) {
    addLink(
      techEvents[0],
      leadMarket,
      "أسهم التقنية وسلاسل الرقائق",
      "Tech & Semiconductor Valuation Link",
      `التطورات التقنية في ${techEvents[0].location_ar} تعيد تسعير توقعات النمو والاستثمار في ${leadMarket.location_ar}.`,
      `Tech catalysts in ${techEvents[0].location_en} reprice growth and capex expectations in ${leadMarket.location_en}.`
    );
  }

  const highEnergy = energyEvents.some((e) => e.severity >= 4);
  const chokepointAlert = events.some((e) => e.is_chokepoint && e.severity >= 3);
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
    tension_index: tension.index,
    tension_delta,
    tension_level_ar: tension.level_ar,
    tension_level_en: tension.level_en,
    overall_synthesis,
    four_lenses,
    calibration_review,
    executive_brief: bullets.slice(0, 5),
    connections: connections.slice(0, 6),
    macro_matrix
  };
}

/**
 * Tier-2 Deep Reasoning (v2.2):
 * Active fallback chain: gemini-4-neon -> gemini-4-hydrogen -> gemini-3.8-flash -> gemini-3.5-flash-lite -> heuristic.
 * Shares per-run model session for blocked-model caching & 503/429 exponential backoff.
 */
export async function runDeepBrief(events, {
  thinkTankInsights = [],
  previousMemory = null,
  apiKey = process.env.GEMINI_API_KEY,
  deepModel = process.env.GEMINI_DEEP_MODEL || DEFAULT_DEEP_MODEL,
  session = null,
  paceMs = undefined,
  backoffMs = undefined,
  fetchImpl = fetch
} = {}) {
  const heuristic = buildHeuristicDeepBrief(events, thinkTankInsights, previousMemory);
  const activeSession = session || createModelSession({
    paceMs: paceMs ?? DEFAULT_PACE_MS,
    backoffMs: backoffMs ?? DEFAULT_BACKOFF_MS
  });
  const models = buildModelChain(deepModel, DEEP_FALLBACK_CHAIN, activeSession.winningDeepModel);

  if (!apiKey || !events.length) {
    return {
      ...heuristic,
      activeDeepModel: "heuristic",
      aiMode: "heuristic_fallback",
      attempts: [{ tier: "tier2_deep", model: models[0], status: 0, reason: "GEMINI_API_KEY not configured" }],
      modelErrors: [{ tier: "tier2_deep", model: models[0], status: 0, reason: "GEMINI_API_KEY not configured" }]
    };
  }

  const topEvents = [...events]
    .sort((a, b) => (b.severity - a.severity) || (b.source_count - a.source_count))
    .slice(0, 35)
    .map((e) => ({
      id: e.id,
      title_en: e.title_en,
      title_ar: e.title_ar,
      category: e.category,
      severity: e.severity,
      region: e.region,
      location_id: e.location_id,
      location_en: e.location_en,
      lat: e.lat,
      lng: e.lng
    }));

  const topThinkTanks = thinkTankInsights.slice(0, 12).map((tt) => ({
    id: tt.id,
    center: tt.center_en,
    bias: tt.region_bias,
    title: tt.title_en,
    takeaway: tt.takeaway_en || tt.snippet
  }));

  const prevCycle = previousMemory?.cycles?.length
    ? previousMemory.cycles[previousMemory.cycles.length - 1]
    : null;

  const prompt = `You are the Chief Intelligence Officer of Marsad Intel (مرصد) Situation Room.
Synthesize the active global events, Western & Arab think-tank analyses, and prior-cycle memory into STRICT JSON matching this exact schema:
{
  "tension_index": 72,
  "tension_level_ar": "مرتفع — تصعيد نشط",
  "tension_level_en": "Elevated Tension",
  "overall_synthesis": {
    "ar": "Sharp 2-3 sentence pure Arabic executive synthesis uniting breaking events, think-tank analysis, and causal dynamics",
    "en": "Sharp 2-3 sentence English executive synthesis uniting breaking events, think-tank analysis, and causal dynamics"
  },
  "four_lenses": {
    "economic": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "Crisp pure Arabic headline",
      "headline_en": "Crisp English headline",
      "analysis_ar": "2-3 sentence pure Arabic analysis (energy, inflation, trade, Gulf/global markets, fiscal)",
      "analysis_en": "2-3 sentence English analysis",
      "signals_ar": ["Signal 1 pure AR", "Signal 2 pure AR"],
      "signals_en": ["Signal 1 EN", "Signal 2 EN"]
    },
    "military_strategic": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "...", "headline_en": "...",
      "analysis_ar": "Escalation dynamics, chokepoints, deterrence, force posture",
      "analysis_en": "...",
      "signals_ar": ["..."], "signals_en": ["..."]
    },
    "social": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "...", "headline_en": "...",
      "analysis_ar": "Public sentiment, humanitarian/displacement pressure, cost-of-living & domestic stability",
      "analysis_en": "...",
      "signals_ar": ["..."], "signals_en": ["..."]
    },
    "diplomatic_political": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "...", "headline_en": "...",
      "analysis_ar": "Alliances, mediation, sanctions, domestic politics & international law",
      "analysis_en": "...",
      "signals_ar": ["..."], "signals_en": ["..."]
    }
  },
  "calibration_review": {
    "summary_ar": "Evaluation of how the landscape evolved vs previous cycle (pure Arabic)",
    "summary_en": "Evaluation of how the landscape evolved vs previous cycle (English)",
    "confirmed": [{ "ar": "...", "en": "..." }],
    "shifted": [{ "ar": "...", "en": "..." }],
    "invalidated": [{ "ar": "...", "en": "..." }],
    "watchpoints": [{ "ar": "...", "en": "..." }],
    "open_hypotheses": [{ "ar": "...", "en": "...", "confidence": 75 }]
  },
  "executive_brief": [
    { "tag_ar": "2-3 Arabic words", "tag_en": "2-3 English words", "severity": 4, "ar": "...", "en": "..." }
  ],
  "connections": [
    {
      "from_event_id": "evt-1", "to_event_id": "evt-2",
      "label_ar": "Short pure Arabic causal arc title",
      "label_en": "Short English causal arc title",
      "rationale_ar": "1-2 sentence pure Arabic causal explanation (REQUIRED)",
      "rationale_en": "1-2 sentence English causal explanation (REQUIRED, NEVER empty)",
      "confidence": "high | medium"
    }
  ],
  "macro_matrix": [
    {
      "sector_id": "oil_energy | global_shipping | gold | global_markets | mena_gulf",
      "direction": "up | down | volatile | neutral",
      "rationale_ar": "1-line specific Arabic rationale tied to today's live events (REQUIRED)",
      "rationale_en": "1-line specific English rationale tied to today's live events (REQUIRED, NEVER empty)"
    }
  ]
}

CRITICAL RULES:
- EVERY *_ar field must be 100% pure Modern Standard Arabic (zero Hebrew/foreign scripts, zero English sentences).
- EVERY connection MUST have BOTH non-empty rationale_ar AND non-empty rationale_en.
- NEVER invent weak/forced links between unrelated theaters (e.g. DO NOT link Kabul/Pakistan to Pyongyang). Only link events with genuine geopolitical, energy, shipping, or market causality.
- EVERY macro_matrix sector MUST have BOTH non-empty rationale_ar AND non-empty rationale_en reflecting today's events.

Previous Memory Cycle:
${JSON.stringify(prevCycle || { note: "Initial baseline cycle" })}

Think-Tank Analyses (Top 12 Western & Arab):
${JSON.stringify(topThinkTanks)}

Active Events:
${JSON.stringify(topEvents)}`;

  const result = await callGeminiWithFallback({
    models,
    tier: "tier2_deep",
    prompt,
    apiKey,
    session: activeSession,
    paceMs,
    backoffMs,
    fetchImpl,
    temperature: 0.25,
    maxOutputTokens: 8192,
    thinkingLevel: "MEDIUM",
    timeoutMs: 75000
  });

  if (!result.ok || !result.data) {
    return {
      ...heuristic,
      activeDeepModel: "heuristic",
      aiMode: "heuristic_fallback",
      attempts: result.attempts,
      modelErrors: result.modelErrors
    };
  }

  activeSession.winningDeepModel = result.modelUsed;
  const d = result.data;
  const eventById = new Map(events.map((e) => [e.id, e]));
  const validDirections = new Set(["up", "down", "volatile", "neutral"]);
  const validRisk = new Set(["critical", "high", "elevated", "moderate"]);

  const rawTension = Number(d.tension_index);
  const tension_index = Number.isFinite(rawTension) && rawTension >= 0 && rawTension <= 100
    ? Math.round(rawTension)
    : heuristic.tension_index;
  const tension_delta = prevCycle && Number.isFinite(prevCycle.tension_index)
    ? tension_index - prevCycle.tension_index
    : 0;

  const overall_synthesis = {
    ar: sanitizeArabicText(d.overall_synthesis?.ar, heuristic.overall_synthesis.ar),
    en: d.overall_synthesis?.en ? String(d.overall_synthesis.en).trim() : heuristic.overall_synthesis.en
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
            confidence: Math.max(0, Math.min(100, Math.round(Number(h.confidence) || 65)))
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

  const aiConnections = Array.isArray(d.connections)
    ? d.connections
        .map((c, idx) => {
          const from = eventById.get(c?.from_event_id);
          const to = eventById.get(c?.to_event_id);
          if (!from || !to || from.id === to.id || coordDistance(from, to) < 1.5) return null;
          if (isUnrelatedTheaterPair(from.location_id, to.location_id)) return null;

          const fallbackAr = `ارتباط سببي مباشر بين تطورات ${from.location_ar} وتداعياتها الاستراتيجية في ${to.location_ar}.`;
          const fallbackEn = `Direct causal spillover linking developments in ${from.location_en} to strategic and market dynamics in ${to.location_en}.`;

          return {
            id: `link-${idx + 1}`,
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

  return {
    tension_index,
    tension_delta,
    tension_level_ar: sanitizeArabicText(d.tension_level_ar, heuristic.tension_level_ar),
    tension_level_en: d.tension_level_en ? String(d.tension_level_en).trim() : heuristic.tension_level_en,
    overall_synthesis,
    four_lenses,
    calibration_review,
    executive_brief: aiBrief.length >= 3 ? aiBrief : heuristic.executive_brief,
    connections: aiConnections.length >= 2 ? aiConnections : heuristic.connections,
    macro_matrix: mergedMatrix,
    activeDeepModel: result.modelUsed,
    aiMode: "gemini_live",
    attempts: result.attempts,
    modelErrors: result.modelErrors
  };
}

export function updateMemory(previousMemory, deepResult, events = [], timestamp = new Date().toISOString()) {
  const prevCycles = Array.isArray(previousMemory?.cycles) ? previousMemory.cycles : [];
  const topStorylines = [...events]
    .sort((a, b) => (b.severity - a.severity) || (b.source_count - a.source_count))
    .slice(0, 6)
    .map((e) => ({
      location_en: e.location_en,
      location_ar: e.location_ar,
      title_en: e.title_en,
      title_ar: e.title_ar,
      severity: e.severity
    }));

  const newEntry = {
    timestamp,
    tension_index: deepResult.tension_index,
    tension_delta: deepResult.tension_delta,
    active_storylines: topStorylines,
    watchpoints: deepResult.calibration_review?.watchpoints || [],
    open_hypotheses: deepResult.calibration_review?.open_hypotheses || []
  };

  const nextCycles = [...prevCycles, newEntry].slice(-MEMORY_MAX_CYCLES);

  return {
    schema_version: "2.2.0",
    updated_at: timestamp,
    max_cycles: MEMORY_MAX_CYCLES,
    cycles_count: nextCycles.length,
    cycles: nextCycles
  };
}
