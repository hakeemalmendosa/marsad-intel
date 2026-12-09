const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export const DEFAULT_FAST_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_DEEP_MODEL = "gemini-4-neon";
export const DEEP_FALLBACK_CHAIN = ["gemini-4-neon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"];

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

export function parseGeminiJson(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("Empty Gemini response text");
  }
  const trimmed = rawText.trim();
  // Strip optional markdown code fences
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    // Attempt extracting outermost JSON object or array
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
  timeoutMs = 45000,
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
        // Retry next model in chain on 403/404/429/5xx or any HTTP error
        if ([400, 401, 403, 404, 429, 500, 502, 503, 504].includes(status)) {
          continue;
        }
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

export function shouldRunDeepBrief({ forceDeep = false, events = [], previousDeepAt = null, now = new Date() } = {}) {
  if (forceDeep) return { run: true, reason: "force_deep_brief" };
  if (events.some((e) => Number(e.severity) >= 4)) {
    return { run: true, reason: "high_severity_detected" };
  }
  if (!previousDeepAt) {
    return { run: true, reason: "initial_brief" };
  }
  const prevMs = new Date(previousDeepAt).getTime();
  if (!Number.isFinite(prevMs) || now.getTime() - prevMs >= 6 * 3600 * 1000) {
    return { run: true, reason: "six_hour_cadence" };
  }
  if (now.getUTCHours() % 6 === 0) {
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
    consensus_en = `Cross-verified across ${sources.length} outlets (${biasEnList}), highlighting both regional developments and market spillover.`;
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
    ? arSource.title
    : `[${lead.location_ar}] ${lead.title}`;
  const title_en = enSource
    ? enSource.title
    : `[${lead.location_en}] ${lead.title}`;

  const summary_ar = arSource
    ? (arSource.snippet || `تطور في ${lead.location_ar} ضمن ملف ${catLabel.ar}، نقلاً عن ${arSource.source_ar}.`)
    : `تطور مرصود في ${lead.location_ar} (${catLabel.ar}) وفق ${lead.source_ar}: ${lead.snippet || lead.title}`.slice(0, 220);

  const summary_en = enSource
    ? (enSource.snippet || `Development tracked in ${lead.location_en} (${catLabel.en}) reported by ${enSource.source_en}.`)
    : `Tracked in ${lead.location_en} (${catLabel.en}) via ${lead.source_en}: ${lead.snippet || lead.title}`.slice(0, 220);

  return {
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
}

export async function runFastTriage(clusters, {
  apiKey = process.env.GEMINI_API_KEY,
  fastModel = process.env.GEMINI_FAST_MODEL || DEFAULT_FAST_MODEL,
  fetchImpl = fetch
} = {}) {
  // Always build deterministic baseline first so no event is ever lost or malformed
  const baseline = clusters.map(buildHeuristicTriageEvent);
  const topForAi = clusters.slice(0, 50);

  if (!apiKey || !topForAi.length) {
    return {
      events: baseline,
      activeFastModel: "heuristic",
      aiMode: "heuristic_fallback",
      attempts: [{ model: fastModel, status: 0, reason: "GEMINI_API_KEY not configured" }]
    };
  }

  const models = buildModelChain(fastModel, [DEFAULT_FAST_MODEL]);
  const enrichedById = new Map();
  let resolvedModel = "heuristic";
  let anyLiveSuccess = false;
  const allAttempts = [];

  // Process in 2 batches of 25 for reliable JSON schema adherence
  for (let offset = 0; offset < topForAi.length; offset += 25) {
    const batch = topForAi.slice(offset, offset + 25);
    const compactInput = batch.map((c) => ({
      id: c.cluster_id,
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

    const prompt = `You are a bilingual (Arabic & English) geopolitical and global markets intelligence analyst for Marsad Intel (مرصد).
Analyze each news cluster and return STRICT JSON matching this schema:
{
  "items": [
    {
      "id": "evt-1",
      "title_ar": "Concise sharp Arabic intelligence headline (no brackets)",
      "title_en": "Concise sharp English intelligence headline",
      "summary_ar": "1-2 sentence factual Arabic summary (<= 200 chars)",
      "summary_en": "1-2 sentence factual English summary (<= 200 chars)",
      "category": "geopolitics | markets | energy | tech",
      "severity": 1-5,
      "lat": 24.7136,
      "lng": 46.6753,
      "framing_consensus_ar": "1-sentence Arabic synthesis comparing regional perspectives",
      "framing_consensus_en": "1-sentence English synthesis comparing regional perspectives"
    }
  ]
}
Severity scale: 5=Critical shock/war/chokepoint disruption, 4=Major geopolitical/market move, 3=Significant regional/sector event, 2=Standard update, 1=Low impact.
Keep coordinates accurate to the main event location.

Clusters:
${JSON.stringify(compactInput)}`;

    const result = await callGeminiWithFallback({
      models,
      prompt,
      apiKey,
      fetchImpl,
      temperature: 0.15
    });
    allAttempts.push(...result.attempts);

    if (result.ok && Array.isArray(result.data?.items)) {
      anyLiveSuccess = true;
      resolvedModel = result.modelUsed;
      for (const item of result.data.items) {
        if (item?.id) enrichedById.set(item.id, item);
      }
    } else {
      // Stop hitting API if quota/auth failed on first batch
      break;
    }
  }

  const validCats = new Set(["geopolitics", "markets", "energy", "tech"]);
  const merged = baseline.map((ev) => {
    const ai = enrichedById.get(ev.id);
    if (!ai) return ev;
    const lat = Number(ai.lat);
    const lng = Number(ai.lng);
    const sev = Number(ai.severity);
    return {
      ...ev,
      title_ar: ai.title_ar ? String(ai.title_ar).trim() : ev.title_ar,
      title_en: ai.title_en ? String(ai.title_en).trim() : ev.title_en,
      summary_ar: ai.summary_ar ? String(ai.summary_ar).trim() : ev.summary_ar,
      summary_en: ai.summary_en ? String(ai.summary_en).trim() : ev.summary_en,
      category: validCats.has(ai.category) ? ai.category : ev.category,
      severity: Number.isInteger(sev) && sev >= 1 && sev <= 5 ? sev : ev.severity,
      lat: Number.isFinite(lat) && lat >= -85 && lat <= 85 ? Number(lat.toFixed(4)) : ev.lat,
      lng: Number.isFinite(lng) && lng >= -180 && lng <= 180 ? Number(lng.toFixed(4)) : ev.lng,
      framing: {
        ...ev.framing,
        consensus_ar: ai.framing_consensus_ar ? String(ai.framing_consensus_ar).trim() : ev.framing.consensus_ar,
        consensus_en: ai.framing_consensus_en ? String(ai.framing_consensus_en).trim() : ev.framing.consensus_en
      }
    };
  });

  return {
    events: merged,
    activeFastModel: anyLiveSuccess ? resolvedModel : "heuristic",
    aiMode: anyLiveSuccess ? "gemini_live" : "heuristic_fallback",
    attempts: allAttempts
  };
}

function coordDistance(a, b) {
  const dLat = a.lat - b.lat;
  const dLng = a.lng - b.lng;
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

export function buildHeuristicDeepBrief(events) {
  const sorted = [...events].sort((a, b) => (b.severity - a.severity) || (b.source_count - a.source_count));
  const highSev = sorted.filter((e) => e.severity >= 4);
  const menaEvents = sorted.filter((e) => e.region === "mena");
  const energyEvents = sorted.filter((e) => e.category === "energy");
  const marketEvents = sorted.filter((e) => e.category === "markets");
  const techEvents = sorted.filter((e) => e.category === "tech");
  const geoEvents = sorted.filter((e) => e.category === "geopolitics");

  // 1. 5 Executive Brief bullets synthesized from live events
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
  if (marketEvents[0]) {
    bullets.push({
      tag_ar: "الأسواق العالمية",
      tag_en: "Global Markets",
      severity: marketEvents[0].severity,
      ar: `الأسواق والمؤشرات المالية (${marketEvents.length} تقارير) تركز على ${marketEvents[0].location_ar}: ${marketEvents[0].title_ar}`,
      en: `Global markets (${marketEvents.length} reports) pricing developments in ${marketEvents[0].location_en}: ${marketEvents[0].title_en}`
    });
  }
  const fifth = techEvents[0] || geoEvents[1] || sorted[4] || sorted[0];
  if (fifth) {
    bullets.push({
      tag_ar: fifth.category === "tech" ? "التقنية الاستراتيجية" : "التوازن الدولي",
      tag_en: fifth.category === "tech" ? "Strategic Tech" : "Global Balance",
      severity: fifth.severity,
      ar: `تقاطع التطورات الدولية (${sorted.length} حدثاً نشطاً خلال 48 ساعة) يبرز تحركاً في ${fifth.location_ar}: ${fifth.title_ar}`,
      en: `Across ${sorted.length} active 48h clusters, secondary watchpoint in ${fifth.location_en}: ${fifth.title_en}`
    });
  }

  // Ensure exactly 5 crisp bullets if dataset is compact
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

  // 2. 3-6 Cross-Event Connections between distinct geolocated events
  const connections = [];
  const usedPairs = new Set();

  function addLink(a, b, label_ar, label_en, rationale_ar, rationale_en) {
    if (!a || !b || a.id === b.id) return;
    if (coordDistance(a, b) < 2.5) return; // Require visually distinct coordinates on map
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

  // Link 1: MENA geopolitical/energy -> Global Markets
  const globalMarketEv = marketEvents.find((e) => e.region !== "mena") || marketEvents[0];
  if (menaEvents[0] && globalMarketEv) {
    addLink(
      menaEvents[0],
      globalMarketEv,
      "أثر المخاطر الإقليمية على الأسواق",
      "Regional Risk -> Market Pricing",
      `تطورات ${menaEvents[0].location_ar} تؤثر مباشرة على علاوة المخاطر وتسعير الأصول في ${globalMarketEv.location_ar}.`,
      `Developments in ${menaEvents[0].location_en} directly feed risk premiums and asset pricing in ${globalMarketEv.location_en}.`
    );
  }
  // Link 2: Energy/Shipping -> Asian or European hub
  const energyHub = energyEvents[0];
  const consumerHub = sorted.find((e) => e.id !== energyHub?.id && (e.region === "asia" || e.region === "europe") && coordDistance(e, energyHub || { lat: 0, lng: 0 }) >= 5);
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
  // Link 3: Americas policy/markets -> Asian/MENA hub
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
  // Link 4: Europe security/economy -> Energy or MENA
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
  // Link 5: Tech -> Markets
  if (techEvents[0] && marketEvents[0]) {
    addLink(
      techEvents[0],
      marketEvents[0],
      "أسهم التقنية وسلاسل الرقائق",
      "Tech & Semiconductor Valuation Link",
      `التطورات التقنية في ${techEvents[0].location_ar} تعيد تسعير توقعات النمو والاستثمار في ${marketEvents[0].location_ar}.`,
      `Tech catalysts in ${techEvents[0].location_en} reprice growth and capex expectations in ${marketEvents[0].location_en}.`
    );
  }
  // Fill up to at least 4 links if distinct high-severity pairs exist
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

  // 3. Macro & Gulf Impact Matrix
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
    executive_brief: bullets.slice(0, 5),
    connections: connections.slice(0, 6),
    macro_matrix
  };
}

export async function runDeepBrief(events, {
  apiKey = process.env.GEMINI_API_KEY,
  deepModel = process.env.GEMINI_DEEP_MODEL || DEFAULT_DEEP_MODEL,
  fetchImpl = fetch
} = {}) {
  const heuristic = buildHeuristicDeepBrief(events);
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

  const prompt = `You are the Chief Intelligence Officer of Marsad Intel (مرصد) Situation Room.
Synthesize the active global intelligence events below and output STRICT JSON matching this exact schema:
{
  "executive_brief": [
    {
      "tag_ar": "2-3 Arabic words",
      "tag_en": "2-3 English words",
      "severity": 1-5,
      "ar": "Sharp 1-sentence Arabic executive insight",
      "en": "Sharp 1-sentence English executive insight"
    }
  ],
  "connections": [
    {
      "from_event_id": "evt-1",
      "to_event_id": "evt-2",
      "label_ar": "Short Arabic causal arc title",
      "label_en": "Short English causal arc title",
      "rationale_ar": "1-2 sentence Arabic causal explanation",
      "rationale_en": "1-2 sentence English causal explanation",
      "confidence": "high | medium"
    }
  ],
  "macro_matrix": [
    {
      "sector_id": "oil_energy | global_shipping | gold | global_markets | mena_gulf",
      "direction": "up | down | volatile | neutral",
      "rationale_ar": "1-line Arabic rationale",
      "rationale_en": "1-line English rationale"
    }
  ]
}
Rules:
- executive_brief MUST have exactly 5 bullets covering what actually matters right now.
- connections MUST have 3 to 6 non-obvious causal links between DISTINCT event IDs from the provided list that are in different geographic locations.
- macro_matrix MUST contain all 5 sector_ids: oil_energy, global_shipping, gold, global_markets, mena_gulf.

Active Events:
${JSON.stringify(topEvents)}`;

  const result = await callGeminiWithFallback({
    models,
    prompt,
    apiKey,
    fetchImpl,
    temperature: 0.25,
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

  const eventById = new Map(events.map((e) => [e.id, e]));
  const validDirections = new Set(["up", "down", "volatile", "neutral"]);
  const sectorMeta = {
    oil_energy: { name_ar: "النفط والطاقة", name_en: "Oil & Energy" },
    global_shipping: { name_ar: "الشحن البحري", name_en: "Global Shipping" },
    gold: { name_ar: "الذهب", name_en: "Gold" },
    global_markets: { name_ar: "الأسواق العالمية", name_en: "Global Markets" },
    mena_gulf: { name_ar: "الخليج والمنطقة", name_en: "MENA / Gulf" }
  };

  // Validate executive_brief
  const aiBrief = Array.isArray(result.data.executive_brief)
    ? result.data.executive_brief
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

  // Validate connections against real events
  const aiConnections = Array.isArray(result.data.connections)
    ? result.data.connections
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

  // Validate macro_matrix
  const aiMatrixMap = new Map();
  if (Array.isArray(result.data.macro_matrix)) {
    for (const row of result.data.macro_matrix) {
      if (row?.sector_id && sectorMeta[row.sector_id]) {
        aiMatrixMap.set(row.sector_id, row);
      }
    }
  }
  const mergedMatrix = heuristic.macro_matrix.map((fallbackRow) => {
    const aiRow = aiMatrixMap.get(fallbackRow.sector_id);
    if (!aiRow) return fallbackRow;
    return {
      ...fallbackRow,
      direction: validDirections.has(aiRow.direction) ? aiRow.direction : fallbackRow.direction,
      rationale_ar: aiRow.rationale_ar ? String(aiRow.rationale_ar).trim() : fallbackRow.rationale_ar,
      rationale_en: aiRow.rationale_en ? String(aiRow.rationale_en).trim() : fallbackRow.rationale_en
    };
  });

  return {
    executive_brief: aiBrief.length >= 3 ? aiBrief : heuristic.executive_brief,
    connections: aiConnections.length >= 2 ? aiConnections : heuristic.connections,
    macro_matrix: mergedMatrix,
    activeDeepModel: result.modelUsed,
    aiMode: "gemini_live",
    attempts: result.attempts
  };
}
