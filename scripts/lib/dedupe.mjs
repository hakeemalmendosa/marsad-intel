import {
  canonicalizeUrl,
  canonicalSourceKey,
  computeEventFingerprint,
  deduplicateCorroboratedSources,
  isVerifiedGulfKineticEvent,
  normalizeSourceTier
} from "../schema.mjs";
import { isOpEdOrOpinionQuestion } from "./geoGuard.mjs";

const TIER_RANK = { T1: 1, T2: 2, T3: 3 };

export function promoteBestSourceTier(tiers = [], fallback = "T2") {
  let best = null;
  for (const t of tiers) {
    if (!t) continue;
    const norm = normalizeSourceTier(t, "");
    if (!norm || !TIER_RANK[norm]) continue;
    if (!best || TIER_RANK[norm] < TIER_RANK[best]) {
      best = norm;
    }
  }
  return best || normalizeSourceTier(fallback, "T2");
}

function getSourceCanonicalKey(s) {
  return canonicalSourceKey(s);
}

export function computeCorroboration(sources = []) {
  const deduped = deduplicateCorroboratedSources(sources);
  const corroborationCount = Math.max(1, deduped.count || 1);
  return {
    corroborationCount,
    corroboratedSources: deduped.sources
  };
}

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

// Specific EVENT/ENTITY & ACTION anchors (excluding bare country names!) for accurate cross-lingual clustering
const SPECIFIC_TOPIC_ANCHORS = [
  { id: "kingdom_tower", unique: true, terms: ["kingdom tower", "riyadh skyscraper", "saudi skyscraper", "برج المملكه", "برج المملكة", "ناطحة سحاب في الرياض", "برج في الرياض"] },
  { id: "faisaliah_tower", unique: true, terms: ["al faisaliah", "faisaliah tower", "برج الفيصلية", "الفيصلية"] },
  { id: "trafigura", unique: true, terms: ["trafigura", "ترافيغورا"] },
  { id: "sukhoi", unique: true, terms: ["sukhoi", "su-75", "su 75", "su-57", "سوخوي", "تشيك ميت", "checkmate"] },
  { id: "afd_saxony", unique: true, terms: ["saxony-anhalt", "saxony anhalt", "ulrich siegmund", "far right takes power in german", "ساكسونيا", "اليمين المتطرف في ألمانيا", "أولريش سيغموند"] },
  { id: "beirut_roadblocks", unique: true, terms: ["beirut roadblock", "roadblocks in beirut", "beirut roads blocked", "قطع طرق في بيروت", "قطع طرقات بيروت", "إغلاق طرق بيروت"] },
  { id: "icc_sanctions", unique: true, terms: ["icc", "international criminal court", "المحكمة الجنائية الدولية", "الجنائية الدولية"] },
  { id: "balochistan_strikes", unique: true, terms: ["balochistan", "pakistan intelligence site", "بلوشستان", "استخبارات باكستان"] },
  { id: "serbia_factory_blast", unique: true, terms: ["serbia explosives factory", "serbian explosives factory", "factory near belgrade", "serbia factory blast", "explosives factory in serbia", "مصنع للمتفجرات في صربيا", "مصنع للمتفجرات بصربيا", "انفجار مصنع قرب بلغراد", "انفجار مصنع في صربيا"] },
  { id: "zaporizhzhia", unique: true, terms: ["zaporizhzhia", "زاباروجيا", "زابوريجيا"] },
  { id: "goldman_sachs", unique: true, terms: ["goldman sachs", "غولدمان ساكس"] },
  { id: "abu_issa", unique: true, terms: ["abu issa", "ابو عيسي", "أبو عيسى"] },
  // Cross-lingual entity & action anchors
  { id: "opec", unique: false, terms: ["opec", "opec+", "اوبك", "أوبك"] },
  { id: "hormuz", unique: false, terms: ["hormuz", "هرمز"] },
  { id: "bab_el_mandeb", unique: false, terms: ["bab el mandeb", "bab al mandab", "باب المندب"] },
  { id: "suez", unique: false, terms: ["suez", "السويس"] },
  { id: "fed_rates", unique: false, terms: ["federal reserve", "rate cut", "rate hike", "الفيدرالي", "سعر الفائده", "اسعار الفائده"] },
  { id: "oil_crude", unique: false, terms: ["brent", "crude", "oil price", "oil output", "oil export", "برنت", "خام", "اسعار النفط", "انتاج النفط", "صادرات النفط"] },
  { id: "oil_sanctions", unique: false, terms: ["oil sanctions", "sanctions", "عقوبات", "عائدات النفط"] },
  { id: "tanker_shipping", unique: false, terms: ["tanker", "shipping", "cargo ship", "vessel", "ناقلات", "ناقله", "الشحن البحري", "سفينه تجاريه"] },
  { id: "ballistic_missile", unique: false, terms: ["ballistic missile", "missile", "missiles", "intercepted", "صاروخ باليستي", "صواريخ", "صاروخ", "اعتراض صاروخ"] },
  { id: "airstrike_drone", unique: false, terms: ["airstrike", "airstrikes", "air strike", "strike", "strikes", "drone attack", "drone strike", "bombed", "غاره", "غارات", "ضربه", "ضربات", "قصف", "هجوم جوي", "مسيره", "مسيرات"] },
  { id: "assassination_commander", unique: false, terms: ["assassination", "assassinated", "commander", "senior leader", "hezbollah leader", "killed in strike", "اغتيال", "قيادي", "قائد ميداني", "استهداف قيادي"] },
  { id: "ceasefire", unique: false, terms: ["ceasefire", "truce", "هدنه", "وقف اطلاق النار"] },
  { id: "nuclear", unique: false, terms: ["nuclear", "uranium", "iaea", "نووي", "يورانيوم", "الطاقه الذريه"] },
  { id: "tariffs", unique: false, terms: ["tariff", "tariffs", "trade war", "رسوم جمركيه", "حرب تجاريه"] },
  { id: "migrants", unique: false, terms: ["migrant", "migrants", "refugee", "capsized", "drowned", "مهاجر", "مهاجرين", "لاجئ", "غرق قارب"] },
  { id: "semiconductors", unique: false, terms: ["nvidia", "tsmc", "semiconductor", "chips", "انفيديا", "اشباه الموصلات", "رقائق"] },
  { id: "gold", unique: false, terms: ["gold price", "bullion", "الذهب", "اسعار الذهب"] },
  { id: "aramco", unique: false, terms: ["aramco", "ارامكو", "أرامكو"] },
  { id: "houthi", unique: false, terms: ["houthi", "houthis", "الحوثي", "الحوثيون", "الحوثيين"] },
  { id: "saudi_ports_power", unique: false, terms: ["saudi power", "saudi ports", "jazan power", "red sea ports", "موانئ سعوديه", "موانئ سعودية", "محطات كهرباء سعوديه", "محطات كهرباء سعودية", "محطة كهرباء في جازان", "جازان"] },
  { id: "explosives_factory", unique: false, terms: ["explosives factory", "ammunition factory", "munitions plant", "مصنع للمتفجرات", "مصنع متفجرات", "مصنع ذخيره", "مصنع ذخيرة"] },
  { id: "hezbollah", unique: false, terms: ["hezbollah", "حزب الله", "الضاحية الجنوبية", "dahieh"] },
  { id: "kataib_hezbollah", unique: false, terms: ["kataib hezbollah", "كتائب حزب الله"] },
  { id: "beirut_city", unique: false, terms: ["beirut", "بيروت", "الضاحية الجنوبية", "dahieh"] },
  { id: "riyadh_city", unique: false, terms: ["riyadh", "الرياض"] },
  { id: "gaza_city", unique: false, terms: ["gaza", "غزه", "غزة", "رفح", "rafah"] }
];

// Paired cross-border theaters where Arabic & English outlets report the same strike from different capitals
const PAIRED_THEATERS = [
  ["beirut", "tel-aviv"],
  ["beirut", "jerusalem"],
  ["gaza", "tel-aviv"],
  ["gaza", "jerusalem"],
  ["riyadh", "sanaa"],
  ["jazan", "sanaa"],
  ["hormuz", "tehran"],
  ["hormuz", "bandar-abbas"],
  ["bab-el-mandeb", "sanaa"],
  ["bab-el-mandeb", "hodeidah"],
  ["baghdad", "kuwait"],
  ["kyiv", "moscow"]
];

export function areSameOrPairedLocation(locA, locB) {
  const a = String(locA || "").toLowerCase();
  const b = String(locB || "").toLowerCase();
  if (!a || !b || a === "global" || b === "global") return false;
  if (a === b) return true;
  return PAIRED_THEATERS.some(([x, y]) => (a === x && b === y) || (a === y && b === x));
}

// Incompatible topic pairs that must NEVER be merged even if from the same country/city
const INCOMPATIBLE_PAIRS = [
  ["migrants", "ballistic_missile"],
  ["migrants", "kingdom_tower"],
  ["migrants", "oil_crude"],
  ["sukhoi", "oil_sanctions"],
  ["sukhoi", "oil_crude"],
  ["sukhoi", "tanker_shipping"],
  ["semiconductors", "migrants"],
  ["kataib_hezbollah", "beirut_city"]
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

export const CROSS_LINGUAL_WINDOW_HOURS = 12;

export function deduplicateAndCluster(items, { similarityThreshold = 0.48, maxAgeHours = 48, nowMs = Date.now() } = {}) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const maxAgeMs = maxAgeHours * 3600 * 1000;
  const crossLingualWindowMs = CROSS_LINGUAL_WINDOW_HOURS * 3600 * 1000;
  const seenUrls = new Set();
  const clusters = [];

  const sorted = [...(items || [])]
    .filter((item) => {
      if (!item?.title || !item?.url) return false;
      const iso = item.publishedAtUtc ?? item.published_at ?? null;
      if (item.hasValidDate === false) return false;
      const ts = iso ? new Date(iso).getTime() : Number.NaN;
      if (iso && !Number.isFinite(ts)) return false;
      if (Number.isFinite(ts) && now - ts > maxAgeMs) return false;
      const canonUrl = canonicalizeUrl(item.url) || item.url.split("#")[0].replace(/\/$/, "");
      if (seenUrls.has(canonUrl)) return false;
      seenUrls.add(canonUrl);
      return true;
    })
    .sort(
      (a, b) =>
        new Date(b.publishedAtUtc || b.published_at || 0).getTime() -
        new Date(a.publishedAtUtc || a.published_at || 0).getTime()
    );

  for (const item of sorted) {
    const itemTokens = tokenize(item.title, { excludeGenericGeo: true });
    // Extract anchors from HEADLINE ONLY so passing snippet words never cause mis-clustering
    const itemAnchors = extractSpecificAnchors(item.title);
    const itemPublishedUtc = item.publishedAtUtc || item.published_at || null;
    const itemTime = itemPublishedUtc ? new Date(itemPublishedUtc).getTime() : now;
    let matchedCluster = null;

    for (const cluster of clusters) {
      if (hasIncompatibleAnchors(itemAnchors, cluster.anchors)) {
        continue;
      }

      const timeDiff = Math.abs(itemTime - cluster.leadTime);

      // 1. Unique event entity overlap (e.g. Kingdom Tower, Trafigura, Zaporizhzhia, Abu Issa)
      if (hasUniqueAnchorOverlap(itemAnchors, cluster.anchors) && timeDiff <= 24 * 3600 * 1000) {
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

      // 3. v4.0 Cross-lingual (AR + EN) 12h incident clustering across same or paired impact theaters
      //    e.g., Arabic Beirut strike + English Tel Aviv confirmation of the same Hezbollah strike
      const locMatch = areSameOrPairedLocation(
        item.impact_location?.id || item.location_id,
        cluster.impact_location_id || cluster.location_id
      );
      if (locMatch && timeDiff <= crossLingualWindowMs) {
        const sharedAnchors = countIntersection(itemAnchors, cluster.anchors);
        const sharedTokens = countIntersection(itemTokens, cluster.tokens);
        if (sharedAnchors >= 2 || sharedTokens >= 3) {
          matchedCluster = cluster;
          break;
        }
      }

      // 4. Same-location 24h clustering with >= 2 shared specific anchors or >= 3 specific tokens
      if (
        item.location_id &&
        cluster.location_id &&
        item.location_id === cluster.location_id &&
        timeDiff <= 24 * 3600 * 1000
      ) {
        const sharedAnchors = countIntersection(itemAnchors, cluster.anchors);
        const sharedTokens = countIntersection(itemTokens, cluster.tokens);
        if (sharedAnchors >= 2 || sharedTokens >= 3) {
          matchedCluster = cluster;
          break;
        }
      }
    }

    const itemTier = normalizeSourceTier(item.sourceTier || item.source_tier, "T2");
    const sourceEntry = {
      source_id: item.source_id,
      source_ar: item.source_ar,
      source_en: item.source_en,
      sourceTier: itemTier,
      region_bias: item.region_bias,
      lang: item.lang,
      title: item.title,
      snippet: item.snippet || "",
      url: item.url,
      published_at: itemPublishedUtc,
      publishedAtUtc: itemPublishedUtc,
      publishedAtKsa: item.publishedAtKsa || "",
      publishedTimeKsaShort: item.publishedTimeKsaShort || ""
    };

    if (matchedCluster) {
      const entryKey = getSourceCanonicalKey(sourceEntry);
      const alreadyHasOutlet = matchedCluster.sources.some(
        (s) => s.source_id === item.source_id || (entryKey && getSourceCanonicalKey(s) === entryKey)
      );
      if (!alreadyHasOutlet) {
        matchedCluster.sources.push(sourceEntry);
        for (const a of itemAnchors) matchedCluster.anchors.add(a);
        for (const t of itemTokens) matchedCluster.tokens.add(t);
      }
    } else {
      clusters.push({
        lead: item,
        leadTime: itemTime,
        location_id: item.location_id || null,
        impact_location_id: item.impact_location?.id || item.location_id || null,
        tokens: itemTokens,
        anchors: itemAnchors,
        sources: [sourceEntry]
      });
    }
  }

  return clusters.map((c, idx) => {
    const publishedAtUtc = c.lead.publishedAtUtc || c.lead.published_at || null;
    const { corroborationCount, corroboratedSources } = computeCorroboration(c.sources);
    const sourceTier = promoteBestSourceTier([
      c.lead.sourceTier || c.lead.source_tier,
      ...c.sources.map((s) => s.sourceTier || s.source_tier)
    ]);
    const primaryUrl = c.lead.url || c.sources[0]?.url || "";
    const canonicalUrl = canonicalizeUrl(primaryUrl);
    const fingerprint = computeEventFingerprint({
      sourceUrl: canonicalUrl || primaryUrl,
      title: c.lead.title,
      locationId: c.location_id || c.lead.location_id || "global",
      publishedAtUtc
    });

    return {
      cluster_id: `evt-${idx + 1}`,
      fingerprint,
      canonicalUrl,
      sourceUrl: primaryUrl,
      sourceTier,
      corroborationCount,
      corroboratedSources,
      lead: {
        ...c.lead,
        sourceTier
      },
      sources: c.sources,
      source_count: corroborationCount,
      perspectives: [...new Set(c.sources.map((s) => s.region_bias).filter(Boolean))],
      published_at: publishedAtUtc,
      publishedAtUtc,
      publishedAtKsa: c.lead.publishedAtKsa || "",
      publishedTimeKsaShort: c.lead.publishedTimeKsaShort || "",
      ingestedAtKsa: c.lead.ingestedAtKsa || "",
      ageMinutes: c.lead.ageMinutes ?? null,
      freshness: c.lead.freshness || null
    };
  });
}

/**
 * Incident-level similarity predicate (v4.0):
 * Returns true when two events (same language OR cross-lingual AR+EN within 12h)
 * describe the exact same real-world incident (Entity + Action + Impact/Paired Location).
 */
export function areSameIncident(evA, evB, { windowHours = CROSS_LINGUAL_WINDOW_HOURS } = {}) {
  if (!evA || !evB) return false;
  const urlsA = new Set(
    [evA.canonicalUrl, evA.sourceUrl, ...(evA.sources || []).map((s) => s?.url)]
      .map((u) => canonicalizeUrl(u))
      .filter(Boolean)
  );
  const urlsB = [evB.canonicalUrl, evB.sourceUrl, ...(evB.sources || []).map((s) => s?.url)]
    .map((u) => canonicalizeUrl(u))
    .filter(Boolean);
  if (urlsB.some((u) => urlsA.has(u))) return true;

  const textA = `${evA.title_en || evA.title || ""} ${evA.title_ar || ""}`;
  const textB = `${evB.title_en || evB.title || ""} ${evB.title_ar || ""}`;
  const anchorsA = extractSpecificAnchors(textA);
  const anchorsB = extractSpecificAnchors(textB);
  if (hasIncompatibleAnchors(anchorsA, anchorsB)) return false;

  if (hasUniqueAnchorOverlap(anchorsA, anchorsB)) return true;

  const enSim = headlineSimilarity(evA.title_en || evA.title || "", evB.title_en || evB.title || "");
  const arSim = headlineSimilarity(evA.title_ar || evA.title || "", evB.title_ar || evB.title || "");
  if (enSim >= 0.44 || arSim >= 0.44) return true;

  const enTokA = tokenize(evA.title_en || evA.title || "", { excludeGenericGeo: true });
  const enTokB = tokenize(evB.title_en || evB.title || "", { excludeGenericGeo: true });
  const arTokA = tokenize(evA.title_ar || evA.title || "", { excludeGenericGeo: true });
  const arTokB = tokenize(evB.title_ar || evB.title || "", { excludeGenericGeo: true });
  const enSpecOverlap = countIntersection(enTokA, enTokB);
  const arSpecOverlap = countIntersection(arTokA, arTokB);
  const sharedAnchors = countIntersection(anchorsA, anchorsB);

  const locA = evA.impact_location?.id || evA.location_id || "";
  const locB = evB.impact_location?.id || evB.location_id || "";
  const sameLoc = Boolean(locA && locB && locA !== "global" && locA === locB);
  const pairedLoc = areSameOrPairedLocation(locA, locB);

  const tsA = new Date(evA.publishedAtUtc || evA.published_at || 0).getTime();
  const tsB = new Date(evB.publishedAtUtc || evB.published_at || 0).getTime();
  const withinWindow =
    !Number.isFinite(tsA) || !Number.isFinite(tsB) || tsA === 0 || tsB === 0
      ? true
      : Math.abs(tsA - tsB) <= windowHours * 3600 * 1000;

  // Cross-lingual paired theater (e.g., AR Beirut + EN Tel Aviv on same Hezbollah strike) within 12h
  if (pairedLoc && withinWindow && sharedAnchors >= 2) {
    return true;
  }

  // Same location with overlapping specific anchors or strong token overlap -> same incident
  if (sameLoc && (sharedAnchors >= 2 || (sharedAnchors >= 1 && (enSpecOverlap >= 1 || arSpecOverlap >= 1)) || enSpecOverlap >= 2 || arSpecOverlap >= 2)) {
    return true;
  }

  // Cross-location duplicate of the same specific incident (e.g. one tagged Belgrade, one tagged Serbia/Moscow)
  if (sharedAnchors >= 2 && (enSpecOverlap >= 2 || arSpecOverlap >= 2)) {
    return true;
  }

  return false;
}

function isOpinionEvent(ev) {
  if (!ev) return false;
  if (ev.is_opinion === true) return true;
  return (
    isOpEdOrOpinionQuestion(ev.title_ar || "") ||
    isOpEdOrOpinionQuestion(ev.title_en || "") ||
    isOpEdOrOpinionQuestion(ev.title || "")
  );
}

/**
 * Shared Top-N Distinct Incident Hotspot Selector (v4.0):
 * - Excludes Op-Eds & opinion questions from operational Top-5 hotspots.
 * - Gives verified Gulf kinetic impact events top priority boost.
 * - Guarantees that the Top 5 map pins represent 5 distinct real-world incidents.
 */
export function selectDistinctTopHotspots(events = [], limit = 5) {
  const operational = [...(events || [])].filter((e) => e && !isOpinionEvent(e));
  const mappable = operational.filter(
    (e) =>
      !e.excludeFromMap &&
      e.geoValidated !== false &&
      Number.isFinite(Number(e.lat)) &&
      Number.isFinite(Number(e.lng)) &&
      !(Number(e.lat) === 0 && Number(e.lng) === 0)
  );
  const pool =
    mappable.length > 0
      ? mappable
      : operational.filter((e) => !e.excludeFromMap);

  const ranked = pool.sort((a, b) => {
    // 1. Top priority boost for verified kinetic events impacting Gulf territory / energy / Hormuz / Bab el-Mandeb
    const gulfKinB = isVerifiedGulfKineticEvent(b) ? 1 : 0;
    const gulfKinA = isVerifiedGulfKineticEvent(a) ? 1 : 0;
    if (gulfKinB !== gulfKinA) return gulfKinB - gulfKinA;

    // 2. Severity
    const sevDiff = (Number(b?.severity) || 0) - (Number(a?.severity) || 0);
    if (sevDiff !== 0) return sevDiff;

    // 3. Gulf impact tie-breaker at equal severity
    const gulfImpB = b?.is_gulf_impact ? 1 : 0;
    const gulfImpA = a?.is_gulf_impact ? 1 : 0;
    if (gulfImpB !== gulfImpA) return gulfImpB - gulfImpA;

    // 4. Corroboration count
    const corrB = Number(b?.corroborationCount ?? b?.source_count ?? 1) || 1;
    const corrA = Number(a?.corroborationCount ?? a?.source_count ?? 1) || 1;
    if (corrB !== corrA) return corrB - corrA;

    // 5. Source tier rank
    const rankA = TIER_RANK[normalizeSourceTier(a?.sourceTier || a?.source_tier, "T2")] || 2;
    const rankB = TIER_RANK[normalizeSourceTier(b?.sourceTier || b?.source_tier, "T2")] || 2;
    return rankA - rankB;
  });

  const selected = [];
  for (const ev of ranked) {
    if (selected.length >= Math.max(0, limit)) break;
    if (selected.some((picked) => areSameIncident(picked, ev))) {
      continue;
    }
    selected.push(ev);
  }
  return selected;
}

/**
 * Post-AI semantic deduplication:
 * Merges duplicate clusters that AI translated/normalized into the same underlying event,
 * prunes any stray unrelated sources inside a cluster, and recomputes v3.5.1 canonical corroboration,
 * best sourceTier, and canonical-URL sha256 fingerprint.
 */
export function postAiSemanticDedupe(events) {
  const merged = [];

  for (const ev of events || []) {
    if (!ev || ev.drop === true) continue;

    let target = null;
    for (const existing of merged) {
      if (areSameIncident(ev, existing)) {
        target = existing;
        break;
      }
    }

    if (target) {
      const seenOutlets = new Set(target.sources.map((s) => getSourceCanonicalKey(s)).filter(Boolean));
      const seenSrc = new Set(target.sources.map((s) => s.source_id).filter(Boolean));
      const seenCanon = new Set(target.sources.map((s) => canonicalizeUrl(s.url) || s.url));
      for (const s of ev.sources || []) {
        const sCanon = canonicalizeUrl(s.url) || s.url;
        const sOutlet = getSourceCanonicalKey(s);
        if (!seenSrc.has(s.source_id) && (!sOutlet || !seenOutlets.has(sOutlet)) && !seenCanon.has(sCanon)) {
          target.sources.push(s);
          if (s.source_id) seenSrc.add(s.source_id);
          if (sOutlet) seenOutlets.add(sOutlet);
          seenCanon.add(sCanon);
        }
      }
      target.severity = Math.max(Number(target.severity) || 1, Number(ev.severity) || 1);
      target.sourceTier = promoteBestSourceTier([
        target.sourceTier,
        ev.sourceTier,
        ...target.sources.map((s) => s.sourceTier || s.source_tier)
      ]);
      const { corroborationCount, corroboratedSources } = computeCorroboration(target.sources);
      target.corroborationCount = corroborationCount;
      target.corroboratedSources = corroboratedSources;
      target.source_count = corroborationCount;
      target.perspectives = [...new Set(target.sources.map((s) => s.region_bias).filter(Boolean))];
      const evPub = ev.publishedAtUtc || ev.published_at;
      const targetPub = target.publishedAtUtc || target.published_at;
      if (evPub && new Date(evPub).getTime() > new Date(targetPub || 0).getTime()) {
        target.published_at = evPub;
        target.publishedAtUtc = evPub;
        if (ev.publishedAtKsa) target.publishedAtKsa = ev.publishedAtKsa;
        if (ev.publishedTimeKsaShort) target.publishedTimeKsaShort = ev.publishedTimeKsaShort;
        if (ev.ageMinutes !== undefined) target.ageMinutes = ev.ageMinutes;
        if (ev.freshness) target.freshness = ev.freshness;
      }
    } else {
      merged.push({
        ...ev,
        sources: [...(ev.sources || [])]
      });
    }
  }

  return merged.map((ev, idx) => {
    const leadAnchors = extractSpecificAnchors(`${ev.title_en || ""} ${ev.title_ar || ""}`);
    const leadEnTok = tokenize(ev.title_en || "", { excludeGenericGeo: true });
    const leadArTok = tokenize(ev.title_ar || "", { excludeGenericGeo: true });

    let cleanedSources = ev.sources;
    if (cleanedSources.length > 1) {
      cleanedSources = cleanedSources.filter((s, sIdx) => {
        if (sIdx === 0) return true;
        const sAnchors = extractSpecificAnchors(s.title || "");
        if (hasIncompatibleAnchors(leadAnchors, sAnchors)) return false;
        if (hasUniqueAnchorOverlap(leadAnchors, sAnchors)) return true;
        if (countIntersection(leadAnchors, sAnchors) >= 1) return true;
        const sTok = tokenize(s.title || "", { excludeGenericGeo: true });
        if (countIntersection(sTok, leadEnTok) >= 1 || countIntersection(sTok, leadArTok) >= 1) return true;
        return false;
      });
    }

    const { corroborationCount, corroboratedSources } = computeCorroboration(cleanedSources);
    const sourceTier = promoteBestSourceTier([
      ev.sourceTier || ev.source_tier,
      ...cleanedSources.map((s) => s.sourceTier || s.source_tier)
    ]);
    const publishedAtUtc =
      ev.publishedAtUtc ||
      ev.published_at ||
      cleanedSources[0]?.publishedAtUtc ||
      cleanedSources[0]?.published_at ||
      "";
    const primaryUrl = ev.sourceUrl || cleanedSources[0]?.url || "";
    const canonicalUrl = canonicalizeUrl(primaryUrl);
    const fingerprint = computeEventFingerprint({
      sourceUrl: canonicalUrl || primaryUrl,
      title: ev.title_en || ev.title_ar || ev.title || "",
      locationId: ev.location_id || "global",
      publishedAtUtc
    });

    return {
      ...ev,
      id: `evt-${idx + 1}`,
      fingerprint,
      canonicalUrl,
      sourceUrl: primaryUrl,
      sourceTier,
      corroborationCount,
      corroboratedSources,
      published_at: publishedAtUtc || ev.published_at,
      publishedAtUtc: publishedAtUtc || ev.publishedAtUtc,
      sources: cleanedSources,
      source_count: corroborationCount,
      perspectives: [...new Set(cleanedSources.map((s) => s.region_bias).filter(Boolean))]
    };
  });
}

/**
 * Tag each event against previously archived canonical URL hashes & URLs from events_ledger.csv.
 * Eliminates the v3.0 duplicate bug where the same article logged 5-9x as "جديد".
 */
export function tagDeltaAgainstArchive(events, previousFingerprintsSet) {
  const seenSet =
    previousFingerprintsSet instanceof Set
      ? previousFingerprintsSet
      : new Set(Array.isArray(previousFingerprintsSet) ? previousFingerprintsSet : []);

  return (events || []).map((ev) => {
    const publishedAtUtc = ev.publishedAtUtc || ev.published_at || "";
    const primaryUrl = ev.sourceUrl || ev.sources?.[0]?.url || "";
    const canonicalUrl = canonicalizeUrl(ev.canonicalUrl || primaryUrl);
    const fingerprint = canonicalUrl
      ? computeEventFingerprint({ sourceUrl: canonicalUrl })
      : ev.fingerprint ||
        computeEventFingerprint({
          sourceUrl: primaryUrl,
          title: ev.title_en || ev.title_ar || ev.title || "",
          locationId: ev.location_id || "global",
          publishedAtUtc
        });

    let seenBefore =
      seenSet.has(fingerprint) ||
      (ev.fingerprint && seenSet.has(ev.fingerprint)) ||
      (canonicalUrl && seenSet.has(canonicalUrl));
    if (!seenBefore && Array.isArray(ev.sources)) {
      for (const s of ev.sources) {
        const sCanon = canonicalizeUrl(s?.url);
        if (!sCanon) continue;
        const sFp = computeEventFingerprint({ sourceUrl: sCanon });
        if (seenSet.has(sFp) || seenSet.has(sCanon)) {
          seenBefore = true;
          break;
        }
      }
    }

    return {
      ...ev,
      fingerprint,
      canonicalUrl,
      isNewSinceLastRun: !seenBefore,
      deltaStatus: seenBefore ? "updateToExisting" : "new"
    };
  });
}
