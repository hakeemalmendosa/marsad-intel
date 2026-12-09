const EN_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "will", "have", "has", "had", "not", "but", "into", "over", "after", "about",
  "amid", "says", "said", "new", "more", "its", "their", "they", "who", "what",
  "when", "where", "how", "why", "out", "off", "all", "can", "may", "could",
  "would", "should", "been", "being", "than", "then", "also", "just", "under",
  "report", "reports", "update", "latest", "breaking", "news", "live", "today"
]);

const AR_STOPWORDS = new Set([
  "في", "من", "على", "إلى", "الى", "عن", "مع", "بعد", "قبل", "بين", "هذا",
  "هذه", "ذلك", "تلك", "التي", "الذي", "الذين", "كان", "كانت", "يكون", "أن",
  "ان", "إن", "لا", "لم", "لن", "قد", "كما", "أو", "او", "ما", "هو", "هي",
  "هم", "فيما", "حول", "خلال", "منذ", "ضد", "عبر", "وفق", "بعدما", "وسط",
  "عاجل", "تقرير", "اخبار", "اليوم"
]);

// Generic country / region words MUST NEVER alone cause two stories to cluster
const GENERIC_GEO_TOKENS = new Set([
  "yemen", "iran", "iranian", "russia", "russian", "ukraine", "ukrainian",
  "china", "chinese", "lebanon", "lebanese", "saudi", "arabia", "israel", "israeli",
  "syria", "syrian", "iraq", "iraqi", "egypt", "egyptian", "gulf", "europe", "asia",
  "america", "american", "us", "usa", "uk", "britain", "british", "france", "french",
  "germany", "german", "japan", "japanese", "india", "indian", "korea", "korean",
  "اليمن", "ايران", "ايراني", "روسيا", "روسي", "اوكرانيا", "اوكراني", "الصين", "صيني",
  "لبنان", "لبناني", "السعوديه", "سعودي", "اسرائيل", "اسرائيلي", "سوريا", "العراق",
  "مصر", "الخليج", "امريكا", "امريكي", "اوروبا", "اسيا", "بريطانيا", "فرنسا", "المانيا"
]);

export function normalizeText(text) {
  if (!text) return "";
  return String(text)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(text, { excludeGenericGeo = false } = {}) {
  const norm = normalizeText(text);
  if (!norm) return new Set();
  const tokens = new Set();
  for (const raw of norm.split(" ")) {
    if (raw.length < 2) continue;
    const word = raw.length > 4 && raw.startsWith("ال") ? raw.slice(2) : raw;
    if (EN_STOPWORDS.has(word) || AR_STOPWORDS.has(word)) continue;
    if (excludeGenericGeo && GENERIC_GEO_TOKENS.has(word)) continue;
    tokens.add(word);
  }
  return tokens;
}

function trigrams(text) {
  const s = normalizeText(text).replace(/\s+/g, " ");
  const set = new Set();
  if (s.length < 3) return set;
  for (let i = 0; i <= s.length - 3; i++) {
    set.add(s.slice(i, i + 3));
  }
  return set;
}

export function jaccardSimilarity(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function countIntersection(setA, setB) {
  let count = 0;
  for (const item of setA) {
    if (setB.has(item)) count++;
  }
  return count;
}

export function headlineSimilarity(titleA, titleB) {
  const normA = normalizeText(titleA);
  const normB = normalizeText(titleB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokA = tokenize(normA);
  const tokB = tokenize(normB);
  const specificA = tokenize(normA, { excludeGenericGeo: true });
  const specificB = tokenize(normB, { excludeGenericGeo: true });
  const sharedSpecific = countIntersection(specificA, specificB);

  // Guard: never report high similarity if articles only share generic country words
  if (sharedSpecific < 2 && Math.min(specificA.size, specificB.size) >= 2) {
    return jaccardSimilarity(specificA, specificB) * 0.5;
  }

  const tokSim = jaccardSimilarity(tokA, tokB);
  const specSim = jaccardSimilarity(specificA, specificB);
  const triSim = jaccardSimilarity(trigrams(normA), trigrams(normB));
  return Math.max(specSim, tokSim * 0.65 + triSim * 0.35);
}

// Specific EVENT/ENTITY anchors (excluding bare country names!) for accurate cross-lingual clustering
const SPECIFIC_TOPIC_ANCHORS = [
  { id: "kingdom_tower", unique: true, terms: ["kingdom tower", "riyadh skyscraper", "saudi skyscraper", "برج المملكه", "برج المملكة", "ناطحة سحاب في الرياض", "برج في الرياض"] },
  { id: "faisaliah_tower", unique: true, terms: ["al faisaliah", "faisaliah tower", "برج الفيصلية", "الفيصلية"] },
  { id: "trafigura", unique: true, terms: ["trafigura", "ترافيغورا"] },
  { id: "sukhoi", unique: true, terms: ["sukhoi", "su-75", "su 75", "su-57", "سوخوي", "تشيك ميت", "checkmate"] },
  { id: "afd_saxony", unique: true, terms: ["saxony-anhalt", "saxony anhalt", "ulrich siegmund", "far right takes power in german", "ساكسونيا", "اليمين المتطرف في ألمانيا", "أولريش سيغموند"] },
  { id: "beirut_roadblocks", unique: true, terms: ["beirut roadblock", "roadblocks in beirut", "beirut roads blocked", "قطع طرق في بيروت", "قطع طرقات بيروت", "إغلاق طرق بيروت"] },
  { id: "icc_sanctions", unique: true, terms: ["icc", "international criminal court", "المحكمة الجنائية الدولية", "الجنائية الدولية"] },
  { id: "balochistan_strikes", unique: true, terms: ["balochistan", "pakistan intelligence site", "بلوشستان", "استخبارات باكستان"] },
  { id: "opec", unique: false, terms: ["opec", "opec+", "اوبك", "أوبك"] },
  { id: "hormuz", unique: false, terms: ["hormuz", "هرمز"] },
  { id: "bab_el_mandeb", unique: false, terms: ["bab el mandeb", "bab al mandab", "باب المندب"] },
  { id: "suez", unique: false, terms: ["suez", "السويس"] },
  { id: "fed_rates", unique: false, terms: ["federal reserve", "rate cut", "rate hike", "الفيدرالي", "سعر الفائده", "اسعار الفائده"] },
  { id: "oil_crude", unique: false, terms: ["brent", "crude", "oil price", "oil output", "oil export", "برنت", "خام", "اسعار النفط", "انتاج النفط", "صادرات النفط"] },
  { id: "oil_sanctions", unique: false, terms: ["oil sanctions", "sanctions", "عقوبات", "عائدات النفط"] },
  { id: "tanker_shipping", unique: false, terms: ["tanker", "shipping", "cargo ship", "vessel", "ناقلات", "ناقله", "الشحن البحري", "سفينه تجاريه"] },
  { id: "ballistic_missile", unique: false, terms: ["ballistic missile", "missile", "صاروخ باليستي", "صواريخ", "صاروخ"] },
  { id: "airstrike_drone", unique: false, terms: ["airstrike", "drone attack", "drone strike", "غاره جويه", "هجوم جوي", "مسيره", "مسيرات"] },
  { id: "ceasefire", unique: false, terms: ["ceasefire", "truce", "هدنه", "وقف اطلاق النار"] },
  { id: "nuclear", unique: false, terms: ["nuclear", "uranium", "iaea", "نووي", "يورانيوم", "الطاقه الذريه"] },
  { id: "tariffs", unique: false, terms: ["tariff", "tariffs", "trade war", "رسوم جمركيه", "حرب تجاريه"] },
  { id: "migrants", unique: false, terms: ["migrant", "migrants", "refugee", "capsized", "drowned", "مهاجر", "مهاجرين", "لاجئ", "غرق قارب"] },
  { id: "semiconductors", unique: false, terms: ["nvidia", "tsmc", "semiconductor", "chips", "انفيديا", "اشباه الموصلات", "رقائق"] },
  { id: "gold", unique: false, terms: ["gold price", "bullion", "الذهب", "اسعار الذهب"] },
  { id: "aramco", unique: false, terms: ["aramco", "ارامكو", "أرامكو"] },
  { id: "houthi", unique: false, terms: ["houthi", "houthis", "الحوثي", "الحوثيون", "الحوثيين"] },
  { id: "hezbollah", unique: false, terms: ["hezbollah", "حزب الله"] },
  { id: "zaporizhzhia", unique: true, terms: ["zaporizhzhia", "زاباروجيا", "زابوريجيا"] },
  { id: "goldman_sachs", unique: true, terms: ["goldman sachs", "غولدمان ساكس"] }
];

// Incompatible topic pairs that must NEVER be merged even if from the same country/city
const INCOMPATIBLE_PAIRS = [
  ["migrants", "ballistic_missile"],
  ["migrants", "kingdom_tower"],
  ["migrants", "oil_crude"],
  ["sukhoi", "oil_sanctions"],
  ["sukhoi", "oil_crude"],
  ["sukhoi", "tanker_shipping"],
  ["semiconductors", "migrants"]
];

export function extractSpecificAnchors(text) {
  const norm = normalizeText(text);
  const found = new Set();
  for (const anchor of SPECIFIC_TOPIC_ANCHORS) {
    for (const term of anchor.terms) {
      const t = normalizeText(term);
      if (t && norm.includes(t)) {
        found.add(anchor.id);
        break;
      }
    }
  }
  return found;
}

function hasIncompatibleAnchors(setA, setB) {
  for (const [x, y] of INCOMPATIBLE_PAIRS) {
    if ((setA.has(x) && setB.has(y)) || (setA.has(y) && setB.has(x))) {
      return true;
    }
  }
  return false;
}

function hasUniqueAnchorOverlap(setA, setB) {
  for (const anchor of SPECIFIC_TOPIC_ANCHORS) {
    if (anchor.unique && setA.has(anchor.id) && setB.has(anchor.id)) {
      return true;
    }
  }
  return false;
}

export function deduplicateAndCluster(items, { similarityThreshold = 0.48, maxAgeHours = 48 } = {}) {
  const now = Date.now();
  const maxAgeMs = maxAgeHours * 3600 * 1000;
  const seenUrls = new Set();
  const clusters = [];

  const sorted = [...items]
    .filter((item) => {
      if (!item?.title || !item?.url) return false;
      const ts = new Date(item.published_at).getTime();
      if (Number.isFinite(ts) && now - ts > maxAgeMs) return false;
      const canonicalUrl = item.url.split("#")[0].replace(/\/$/, "");
      if (seenUrls.has(canonicalUrl)) return false;
      seenUrls.add(canonicalUrl);
      return true;
    })
    .sort((a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime());

  for (const item of sorted) {
    const itemTokens = tokenize(item.title, { excludeGenericGeo: true });
    // Extract anchors from HEADLINE ONLY so passing snippet words never cause mis-clustering
    const itemAnchors = extractSpecificAnchors(item.title);
    const itemTime = new Date(item.published_at).getTime();
    let matchedCluster = null;

    for (const cluster of clusters) {
      if (hasIncompatibleAnchors(itemAnchors, cluster.anchors)) {
        continue;
      }

      // 1. Unique event entity overlap (e.g. Kingdom Tower, Trafigura, Zaporizhzhia, Goldman Sachs)
      if (hasUniqueAnchorOverlap(itemAnchors, cluster.anchors) && Math.abs(itemTime - cluster.leadTime) <= 24 * 3600 * 1000) {
        matchedCluster = cluster;
        break;
      }

      // 2. Same-language strong headline similarity (already guarded against generic country-only match)
      const sim = headlineSimilarity(item.title, cluster.lead.title);
      if (sim >= similarityThreshold) {
        matchedCluster = cluster;
        break;
      }
      if (cluster.sources.some((s) => headlineSimilarity(item.title, s.title) >= similarityThreshold + 0.04)) {
        matchedCluster = cluster;
        break;
      }

      // 3. Cross-lingual clustering: requires SAME location_id AND >= 2 shared SPECIFIC topic anchors within 18h
      if (
        item.lang !== cluster.lead.lang &&
        item.location_id &&
        cluster.location_id &&
        item.location_id === cluster.location_id &&
        Math.abs(itemTime - cluster.leadTime) <= 18 * 3600 * 1000
      ) {
        const sharedAnchors = countIntersection(itemAnchors, cluster.anchors);
        if (sharedAnchors >= 2) {
          matchedCluster = cluster;
          break;
        }
      }
    }

    const sourceEntry = {
      source_id: item.source_id,
      source_ar: item.source_ar,
      source_en: item.source_en,
      region_bias: item.region_bias,
      lang: item.lang,
      title: item.title,
      snippet: item.snippet || "",
      url: item.url,
      published_at: item.published_at
    };

    if (matchedCluster) {
      if (!matchedCluster.sources.some((s) => s.source_id === item.source_id)) {
        matchedCluster.sources.push(sourceEntry);
        for (const a of itemAnchors) matchedCluster.anchors.add(a);
        for (const t of itemTokens) matchedCluster.tokens.add(t);
      }
    } else {
      clusters.push({
        lead: item,
        leadTime: itemTime,
        location_id: item.location_id || null,
        tokens: itemTokens,
        anchors: itemAnchors,
        sources: [sourceEntry]
      });
    }
  }

  return clusters.map((c, idx) => ({
    cluster_id: `evt-${idx + 1}`,
    lead: c.lead,
    sources: c.sources,
    source_count: c.sources.length,
    perspectives: [...new Set(c.sources.map((s) => s.region_bias))],
    published_at: c.lead.published_at
  }));
}

/**
 * Post-AI semantic deduplication:
 * Merges duplicate clusters that AI translated/normalized into the same underlying event,
 * and prunes any stray unrelated sources inside a cluster.
 */
export function postAiSemanticDedupe(events) {
  const merged = [];

  for (const ev of events || []) {
    if (!ev || ev.drop === true) continue;
    const evEnTok = tokenize(ev.title_en || "", { excludeGenericGeo: true });
    const evArTok = tokenize(ev.title_ar || "", { excludeGenericGeo: true });
    const evAnchors = extractSpecificAnchors(`${ev.title_en || ""} ${ev.title_ar || ""}`);

    let target = null;
    for (const existing of merged) {
      const exAnchors = extractSpecificAnchors(`${existing.title_en || ""} ${existing.title_ar || ""}`);
      if (hasIncompatibleAnchors(evAnchors, exAnchors)) continue;

      const enSim = headlineSimilarity(ev.title_en || "", existing.title_en || "");
      const arSim = headlineSimilarity(ev.title_ar || "", existing.title_ar || "");
      const sameLoc = ev.location_id && existing.location_id && ev.location_id === existing.location_id;
      const sharedAnchors = countIntersection(evAnchors, exAnchors);
      const uniqueHit = hasUniqueAnchorOverlap(evAnchors, exAnchors);

      const enSpecOverlap = countIntersection(evEnTok, tokenize(existing.title_en || "", { excludeGenericGeo: true }));
      const arSpecOverlap = countIntersection(evArTok, tokenize(existing.title_ar || "", { excludeGenericGeo: true }));

      if (
        uniqueHit ||
        enSim >= 0.46 ||
        arSim >= 0.46 ||
        (sameLoc && sharedAnchors >= 2 && (enSpecOverlap >= 2 || arSpecOverlap >= 2))
      ) {
        target = existing;
        break;
      }
    }

    if (target) {
      // Merge sources without duplicate source_id or URL
      const seenSrc = new Set(target.sources.map((s) => s.source_id));
      const seenUrl = new Set(target.sources.map((s) => s.url));
      for (const s of ev.sources || []) {
        if (!seenSrc.has(s.source_id) && !seenUrl.has(s.url)) {
          target.sources.push(s);
          seenSrc.add(s.source_id);
          seenUrl.add(s.url);
        }
      }
      target.severity = Math.max(Number(target.severity) || 1, Number(ev.severity) || 1);
      target.source_count = target.sources.length;
      target.perspectives = [...new Set(target.sources.map((s) => s.region_bias))];
      if (new Date(ev.published_at).getTime() > new Date(target.published_at).getTime()) {
        target.published_at = ev.published_at;
      }
    } else {
      merged.push({
        ...ev,
        sources: [...(ev.sources || [])]
      });
    }
  }

  // Prune stray unrelated sources inside multi-source clusters
  return merged.map((ev, idx) => {
    const leadAnchors = extractSpecificAnchors(`${ev.title_en || ""} ${ev.title_ar || ""}`);
    const leadEnTok = tokenize(ev.title_en || "", { excludeGenericGeo: true });
    const leadArTok = tokenize(ev.title_ar || "", { excludeGenericGeo: true });

    let cleanedSources = ev.sources;
    if (cleanedSources.length > 1) {
      cleanedSources = cleanedSources.filter((s, sIdx) => {
        if (sIdx === 0) return true; // Always retain primary source
        const sAnchors = extractSpecificAnchors(s.title || "");
        if (hasIncompatibleAnchors(leadAnchors, sAnchors)) return false;
        if (hasUniqueAnchorOverlap(leadAnchors, sAnchors)) return true;
        if (countIntersection(leadAnchors, sAnchors) >= 1) return true;
        const sTok = tokenize(s.title || "", { excludeGenericGeo: true });
        if (countIntersection(sTok, leadEnTok) >= 1 || countIntersection(sTok, leadArTok) >= 1) return true;
        return false;
      });
    }

    return {
      ...ev,
      id: `evt-${idx + 1}`,
      sources: cleanedSources,
      source_count: cleanedSources.length,
      perspectives: [...new Set(cleanedSources.map((s) => s.region_bias))]
    };
  });
}
