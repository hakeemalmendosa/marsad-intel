import { getLocationById } from "./geo.mjs";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export const DEFAULT_FAST_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_DEEP_MODEL = "gemini-4-neon";
export const DEEP_FALLBACK_CHAIN = ["gemini-4-neon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"];
export const TIER1_CHUNK_SIZE = 15;
export const MEMORY_MAX_CYCLES = 14;

export function buildModelChain(preferred, defaults) {
  const seen = new Set();
  const chain = [];
  for (const m of [preferred, ...defaults]) {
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

export async function callGeminiWithFallback({
  models,
  prompt,
  systemInstruction = "",
  apiKey = process.env.GEMINI_API_KEY,
  temperature = 0.2,
  maxOutputTokens = 8192,
  timeoutMs = 50000,
  fetchImpl = fetch
}) {
  const attempts = [];
  if (!apiKey || !String(apiKey).trim()) {
    return {
      ok: false,
      modelUsed: "heuristic",
      mode: "heuristic_fallback",
      data: null,
      attempts: [{ model: models?.[0] || "none", status: 0, reason: "GEMINI_API_KEY not configured" }]
    };
  }

  for (const model of models) {
    const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature,
        maxOutputTokens,
        responseMimeType: "application/json"
      }
    };
    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (!res.ok) {
        const status = res.status;
        let errSnippet = "";
        try {
          errSnippet = (await res.text()).slice(0, 180);
        } catch {}
        attempts.push({ model, status, reason: `HTTP ${status}: ${errSnippet}` });
        continue;
      }

      const payload = await res.json();
      const rawText = payload?.candidates?.[0]?.content?.parts
        ?.map((p) => p?.text || "")
        .join("")
        .trim();

      if (!rawText) {
        attempts.push({ model, status: res.status, reason: "Empty candidate content" });
        continue;
      }

      const parsed = parseGeminiJson(rawText);
      attempts.push({ model, status: res.status, reason: "ok" });
      return {
        ok: true,
        modelUsed: model,
        mode: "gemini_live",
        data: parsed,
        attempts
      };
    } catch (err) {
      attempts.push({
        model,
        status: 0,
        reason: err?.name === "TimeoutError" ? "Timeout" : (err?.message || "Network error")
      });
    }
  }

  return {
    ok: false,
    modelUsed: "heuristic",
    mode: "heuristic_fallback",
    data: null,
    attempts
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

  // Clean titles without noisy [Location] brackets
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

/**
 * Tier-1 Fast Triage (v2.0):
 * Processes 100% of candidate clusters (up to 60) in sequential chunks of 15–20 events
 * with maxOutputTokens=8192 and structured JSON output.
 */
export async function runFastTriage(clusters, {
  apiKey = process.env.GEMINI_API_KEY,
  fastModel = process.env.GEMINI_FAST_MODEL || DEFAULT_FAST_MODEL,
  chunkSize = TIER1_CHUNK_SIZE,
  fetchImpl = fetch
} = {}) {
  const capped = clusters.slice(0, 60);
  const baseline = capped.map(buildHeuristicTriageEvent);

  if (!apiKey || !capped.length) {
    return {
      events: baseline,
      activeFastModel: "heuristic",
      aiMode: "heuristic_fallback",
      aiEnrichedCount: 0,
      aiDroppedCount: 0,
      chunksProcessed: 0,
      attempts: [{ model: fastModel, status: 0, reason: "GEMINI_API_KEY not configured" }]
    };
  }

  const models = buildModelChain(fastModel, [DEFAULT_FAST_MODEL]);
  const enrichedById = new Map();
  let resolvedModel = "heuristic";
  let anyLiveSuccess = false;
  let chunksProcessed = 0;
  const allAttempts = [];

  for (let offset = 0; offset < capped.length; offset += chunkSize) {
    const batch = capped.slice(offset, offset + chunkSize);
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

    const prompt = `You are a senior bilingual (Arabic & English) geopolitical and global markets intelligence analyst for Marsad Intel (مرصد).
Process EVERY single cluster below and return STRICT JSON matching this exact schema:
{
  "items": [
    {
      "id": "evt-1",
      "drop": false,
      "title_ar": "Clean fluent Arabic intelligence headline (NEVER use [Location] brackets)",
      "title_en": "Clean fluent English intelligence headline (NEVER use [Location] brackets)",
      "summary_ar": "1-2 sentence factual Arabic summary (<= 200 chars)",
      "summary_en": "1-2 sentence factual English summary (<= 200 chars)",
      "category": "geopolitics | markets | energy | tech",
      "severity": 1,
      "location_id": "riyadh",
      "lat": 24.7136,
      "lng": 46.6753,
      "framing_consensus_ar": "1-sentence Arabic synthesis comparing regional perspectives",
      "framing_consensus_en": "1-sentence English synthesis comparing regional perspectives",
      "lenses_micro": {
        "economic_ar": "1-line economic angle (for severity >= 4, else empty)",
        "economic_en": "1-line economic angle",
        "military_ar": "1-line military/strategic angle",
        "military_en": "1-line military/strategic angle",
        "social_ar": "1-line social/public impact angle",
        "social_en": "1-line social/public impact angle",
        "diplomatic_ar": "1-line diplomatic/political angle",
        "diplomatic_en": "1-line diplomatic/political angle"
      }
    }
  ]
}
Strict Rules:
- Return an object for EVERY input id in this chunk (${batch.length} items).
- Set "drop": true ONLY for non-strategic noise (sports, entertainment, local traffic/drunk crashes, street crime, celebrity gossip, weather spectacles).
- NEVER include "[City]" or "[Country]" brackets in title_ar or title_en.
- Calibrate severity strictly: 5=Active military strike/chokepoint disruption/sovereign or central-bank shock, 4=Major geopolitical/energy/market move, 3=Significant regional/sector signal, 2=Routine update, 1=Low impact.
- Verify primary event location from the HEADLINE (not passing snippet mentions).

Clusters:
${JSON.stringify(compactInput)}`;

    const result = await callGeminiWithFallback({
      models,
      prompt,
      apiKey,
      fetchImpl,
      temperature: 0.15,
      maxOutputTokens: 8192
    });
    allAttempts.push(...result.attempts);

    if (result.ok && Array.isArray(result.data?.items)) {
      anyLiveSuccess = true;
      resolvedModel = result.modelUsed;
      chunksProcessed += 1;
      for (const item of result.data.items) {
        if (item?.id) enrichedById.set(item.id, item);
      }
    } else {
      // Stop if key/quota hard-failed on first chunk
      if (offset === 0) break;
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
    const calibratedSev = Number.isInteger(sev) && sev >= 1 && sev <= 5 ? sev : ev.severity;

    // Resolve verified location_id if Gemini returned a valid gazetteer id
    const verifiedLoc = ai.location_id ? getLocationById(String(ai.location_id).trim()) : null;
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
          ar: lm.economic_ar ? String(lm.economic_ar).trim() : fb.economic.ar,
          en: lm.economic_en ? String(lm.economic_en).trim() : fb.economic.en
        },
        military_strategic: {
          ar: lm.military_ar ? String(lm.military_ar).trim() : fb.military_strategic.ar,
          en: lm.military_en ? String(lm.military_en).trim() : fb.military_strategic.en
        },
        social: {
          ar: lm.social_ar ? String(lm.social_ar).trim() : fb.social.ar,
          en: lm.social_en ? String(lm.social_en).trim() : fb.social.en
        },
        diplomatic_political: {
          ar: lm.diplomatic_ar ? String(lm.diplomatic_ar).trim() : fb.diplomatic_political.ar,
          en: lm.diplomatic_en ? String(lm.diplomatic_en).trim() : fb.diplomatic_political.en
        }
      };
    }

    merged.push({
      ...ev,
      title_ar: ai.title_ar ? stripLeadingBracketPrefix(ai.title_ar) : ev.title_ar,
      title_en: ai.title_en ? stripLeadingBracketPrefix(ai.title_en) : ev.title_en,
      summary_ar: ai.summary_ar ? String(ai.summary_ar).trim() : ev.summary_ar,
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
        consensus_ar: ai.framing_consensus_ar ? String(ai.framing_consensus_ar).trim() : ev.framing.consensus_ar,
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
    attempts: allAttempts
  };
}

function coordDistance(a, b) {
  const dLat = a.lat - b.lat;
  const dLng = a.lng - b.lng;
  return Math.sqrt(dLat * dLat + dLng * dLng);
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

  // Tension index + delta vs previous cycle
  const tension = computeTensionIndex(sorted);
  const prevCycle = previousMemory?.cycles?.length
    ? previousMemory.cycles[previousMemory.cycles.length - 1]
    : null;
  const tension_delta = prevCycle && Number.isFinite(prevCycle.tension_index)
    ? tension.index - prevCycle.tension_index
    : 0;

  // Overall Executive Synthesis (التحليل العام)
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

  // Mandatory 4-Lens Strategic Matrix (الزوايا الأربع)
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

  // Self-Calibration Review comparing vs prior memory.json cycle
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

  // 5 Executive Brief bullets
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

  // 3-6 Cross-Event Connections between distinct geolocated events
  const connections = [];
  const usedPairs = new Set();

  function addLink(a, b, label_ar, label_en, rationale_ar, rationale_en) {
    if (!a || !b || a.id === b.id) return;
    if (coordDistance(a, b) < 2.5) return;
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
  for (let i = 0; i < sorted.length && connections.length < 4; i++) {
    for (let j = i + 1; j < sorted.length && connections.length < 4; j++) {
      if (sorted[i].region !== sorted[j].region && coordDistance(sorted[i], sorted[j]) >= 8) {
        addLink(
          sorted[i],
          sorted[j],
          "ترابط جيوسياسي واقتصادي",
          "Cross-Regional Spillover",
          `تقاطع المخاطر بين ${sorted[i].location_ar} و${sorted[j].location_ar} ضمن موجة التطورات الراهنة.`,
          `Cross-regional risk correlation between ${sorted[i].location_en} and ${sorted[j].location_en} in the active cycle.`
        );
      }
    }
  }

  // 5-Sector Macro & Gulf Impact Matrix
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

  const think_tank_takeaways = thinkTankInsights.map((tt) => ({
    id: tt.id,
    takeaway_ar: tt.lang === "ar"
      ? (tt.snippet || tt.title_ar)
      : `تحليل صادر عن ${tt.center_ar}: ${tt.snippet || tt.title_en}`.slice(0, 210),
    takeaway_en: tt.snippet || tt.title_en
  }));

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
    macro_matrix,
    think_tank_takeaways
  };
}

/**
 * Tier-2 Deep Reasoning (v2.0):
 * Synthesizes breaking events + top 12 Think-Tank papers + rolling memory.json
 * into Tension Index, Overall Synthesis, Mandatory 4-Lens Analysis, Self-Calibration,
 * Cross-Event Connections, and 5-Sector Macro Matrix.
 */
export async function runDeepBrief(events, {
  thinkTankInsights = [],
  previousMemory = null,
  apiKey = process.env.GEMINI_API_KEY,
  deepModel = process.env.GEMINI_DEEP_MODEL || DEFAULT_DEEP_MODEL,
  fetchImpl = fetch
} = {}) {
  const heuristic = buildHeuristicDeepBrief(events, thinkTankInsights, previousMemory);
  const models = buildModelChain(deepModel, DEEP_FALLBACK_CHAIN);

  if (!apiKey || !events.length) {
    return {
      ...heuristic,
      activeDeepModel: "heuristic",
      aiMode: "heuristic_fallback",
      attempts: [{ model: models[0], status: 0, reason: "GEMINI_API_KEY not configured" }]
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
      location_en: e.location_en,
      lat: e.lat,
      lng: e.lng
    }));

  const topThinkTanks = thinkTankInsights.slice(0, 12).map((tt) => ({
    id: tt.id,
    center: tt.center_en,
    bias: tt.region_bias,
    title: tt.title_en,
    snippet: tt.snippet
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
    "ar": "Sharp 2-3 sentence Arabic executive synthesis uniting breaking events, think-tank analysis, and causal dynamics",
    "en": "Sharp 2-3 sentence English executive synthesis uniting breaking events, think-tank analysis, and causal dynamics"
  },
  "four_lenses": {
    "economic": {
      "risk_level": "critical | high | elevated | moderate",
      "headline_ar": "Crisp Arabic headline",
      "headline_en": "Crisp English headline",
      "analysis_ar": "2-3 sentence Arabic analysis (energy, inflation, trade, Gulf/global markets, fiscal)",
      "analysis_en": "2-3 sentence English analysis",
      "signals_ar": ["Signal 1 AR", "Signal 2 AR"],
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
    "summary_ar": "Evaluation of how the landscape evolved vs previous cycle",
    "summary_en": "Evaluation of how the landscape evolved vs previous cycle",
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
      "label_ar": "...", "label_en": "...",
      "rationale_ar": "...", "rationale_en": "...",
      "confidence": "high | medium"
    }
  ],
  "macro_matrix": [
    { "sector_id": "oil_energy | global_shipping | gold | global_markets | mena_gulf", "direction": "up | down | volatile | neutral", "rationale_ar": "...", "rationale_en": "..." }
  ],
  "think_tank_takeaways": [
    { "id": "tt-1", "takeaway_ar": "Concise Arabic intelligence takeaway", "takeaway_en": "Concise English intelligence takeaway" }
  ]
}

Rules:
- ALL 4 lenses (economic, military_strategic, social, diplomatic_political) are MANDATORY in both Arabic and English.
- executive_brief MUST have 5 bullets.
- connections MUST have 3 to 6 links between DISTINCT event IDs from Active Events in different geographic locations.
- macro_matrix MUST contain all 5 sector_ids.

Previous Memory Cycle:
${JSON.stringify(prevCycle || { note: "Initial baseline cycle" })}

Think-Tank Analyses (Top 12 Western & Arab):
${JSON.stringify(topThinkTanks)}

Active Events:
${JSON.stringify(topEvents)}`;

  const result = await callGeminiWithFallback({
    models,
    prompt,
    apiKey,
    fetchImpl,
    temperature: 0.25,
    maxOutputTokens: 8192,
    timeoutMs: 60000
  });

  if (!result.ok || !result.data) {
    return {
      ...heuristic,
      activeDeepModel: "heuristic",
      aiMode: "heuristic_fallback",
      attempts: result.attempts
    };
  }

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
    ar: d.overall_synthesis?.ar ? String(d.overall_synthesis.ar).trim() : heuristic.overall_synthesis.ar,
    en: d.overall_synthesis?.en ? String(d.overall_synthesis.en).trim() : heuristic.overall_synthesis.en
  };

  // Validate all 4 mandatory lenses
  const four_lenses = {};
  for (const key of ["economic", "military_strategic", "social", "diplomatic_political"]) {
    const fb = heuristic.four_lenses[key];
    const aiL = d.four_lenses?.[key] || {};
    four_lenses[key] = {
      title_ar: fb.title_ar,
      title_en: fb.title_en,
      risk_level: validRisk.has(aiL.risk_level) ? aiL.risk_level : fb.risk_level,
      headline_ar: aiL.headline_ar ? String(aiL.headline_ar).trim() : fb.headline_ar,
      headline_en: aiL.headline_en ? String(aiL.headline_en).trim() : fb.headline_en,
      analysis_ar: aiL.analysis_ar ? String(aiL.analysis_ar).trim() : fb.analysis_ar,
      analysis_en: aiL.analysis_en ? String(aiL.analysis_en).trim() : fb.analysis_en,
      signals_ar: Array.isArray(aiL.signals_ar) && aiL.signals_ar.length ? aiL.signals_ar.slice(0, 3).map(String) : fb.signals_ar,
      signals_en: Array.isArray(aiL.signals_en) && aiL.signals_en.length ? aiL.signals_en.slice(0, 3).map(String) : fb.signals_en
    };
  }

  // Validate calibration_review
  const aiCal = d.calibration_review || {};
  const cleanBilingualList = (arr, fallback) =>
    Array.isArray(arr)
      ? arr.filter((x) => x?.ar && x?.en).slice(0, 4).map((x) => ({ ar: String(x.ar).trim(), en: String(x.en).trim() }))
      : fallback;
  const calibration_review = {
    summary_ar: aiCal.summary_ar ? String(aiCal.summary_ar).trim() : heuristic.calibration_review.summary_ar,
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
            ar: String(h.ar).trim(),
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
          tag_ar: String(b.tag_ar || "تحديث استراتيجي"),
          tag_en: String(b.tag_en || "Strategic Brief"),
          severity: Math.max(1, Math.min(5, Number(b.severity) || 3)),
          ar: String(b.ar).trim(),
          en: String(b.en).trim()
        }))
    : [];

  const aiConnections = Array.isArray(d.connections)
    ? d.connections
        .map((c, idx) => {
          const from = eventById.get(c?.from_event_id);
          const to = eventById.get(c?.to_event_id);
          if (!from || !to || from.id === to.id || coordDistance(from, to) < 1.5) return null;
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
            label_ar: String(c.label_ar || "رابط استراتيجي").trim(),
            label_en: String(c.label_en || "Strategic Link").trim(),
            rationale_ar: String(c.rationale_ar || "").trim(),
            rationale_en: String(c.rationale_en || "").trim(),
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
    return {
      ...fb,
      direction: validDirections.has(aiRow.direction) ? aiRow.direction : fb.direction,
      rationale_ar: aiRow.rationale_ar ? String(aiRow.rationale_ar).trim() : fb.rationale_ar,
      rationale_en: aiRow.rationale_en ? String(aiRow.rationale_en).trim() : fb.rationale_en
    };
  });

  const ttTakeawayMap = new Map();
  if (Array.isArray(d.think_tank_takeaways)) {
    for (const row of d.think_tank_takeaways) {
      if (row?.id) ttTakeawayMap.set(row.id, row);
    }
  }
  const mergedTakeaways = heuristic.think_tank_takeaways.map((fb) => {
    const aiRow = ttTakeawayMap.get(fb.id);
    if (!aiRow) return fb;
    return {
      id: fb.id,
      takeaway_ar: aiRow.takeaway_ar ? String(aiRow.takeaway_ar).trim() : fb.takeaway_ar,
      takeaway_en: aiRow.takeaway_en ? String(aiRow.takeaway_en).trim() : fb.takeaway_en
    };
  });

  return {
    tension_index,
    tension_delta,
    tension_level_ar: d.tension_level_ar ? String(d.tension_level_ar).trim() : heuristic.tension_level_ar,
    tension_level_en: d.tension_level_en ? String(d.tension_level_en).trim() : heuristic.tension_level_en,
    overall_synthesis,
    four_lenses,
    calibration_review,
    executive_brief: aiBrief.length >= 3 ? aiBrief : heuristic.executive_brief,
    connections: aiConnections.length >= 2 ? aiConnections : heuristic.connections,
    macro_matrix: mergedMatrix,
    think_tank_takeaways: mergedTakeaways,
    activeDeepModel: result.modelUsed,
    aiMode: "gemini_live",
    attempts: result.attempts
  };
}

/**
 * Updates rolling 14-cycle memory.json used for self-calibrating deep briefs.
 */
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
    schema_version: "2.0.0",
    updated_at: timestamp,
    max_cycles: MEMORY_MAX_CYCLES,
    cycles_count: nextCycles.length,
    cycles: nextCycles
  };
}
