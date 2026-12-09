const EN_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "will", "have", "has", "had", "not", "but", "into", "over", "after", "about",
  "amid", "says", "said", "new", "more", "its", "their", "they", "who", "what",
  "when", "where", "how", "why", "out", "off", "all", "can", "may", "could",
  "would", "should", "been", "being", "than", "then", "also", "just", "under"
]);

const AR_STOPWORDS = new Set([
  "في", "من", "على", "إلى", "الى", "عن", "مع", "بعد", "قبل", "بين", "هذا",
  "هذه", "ذلك", "تلك", "التي", "الذي", "الذين", "كان", "كانت", "يكون", "أن",
  "ان", "إن", "لا", "لم", "لن", "قد", "كما", "أو", "او", "ما", "هو", "هي",
  "هم", "فيما", "حول", "خلال", "منذ", "ضد", "عبر", "وفق", "بعدما", "وسط"
]);

export function normalizeText(text) {
  if (!text) return "";
  return String(text)
    .toLowerCase()
    // Strip Arabic diacritics & tatweel
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    // Normalize Arabic letters
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    // Keep Arabic, Latin, digits, whitespace
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(text) {
  const norm = normalizeText(text);
  if (!norm) return new Set();
  const tokens = new Set();
  for (const raw of norm.split(" ")) {
    if (raw.length < 2) continue;
    // Strip Arabic definite article ال for better matching
    const word = raw.length > 4 && raw.startsWith("ال") ? raw.slice(2) : raw;
    if (EN_STOPWORDS.has(word) || AR_STOPWORDS.has(word)) continue;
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

export function headlineSimilarity(titleA, titleB) {
  const normA = normalizeText(titleA);
  const normB = normalizeText(titleB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokSim = jaccardSimilarity(tokenize(normA), tokenize(normB));
  const triSim = jaccardSimilarity(trigrams(normA), trigrams(normB));
  return Math.max(tokSim, tokSim * 0.65 + triSim * 0.35);
}

// Cross-lingual canonical anchors so Arabic and English reports of the same major story can cluster
const CROSS_LINGUAL_ANCHORS = [
  ["opec", "أوبك"],
  ["hormuz", "هرمز"],
  ["suez", "السويس"],
  ["gaza", "غزة", "غزه"],
  ["iran", "إيران", "ايران", "tehran", "طهران"],
  ["ukraine", "أوكرانيا", "اوكرانيا", "kyiv", "كييف"],
  ["russia", "روسيا", "moscow", "موسكو"],
  ["china", "الصين", "beijing", "بكين"],
  ["taiwan", "تايوان"],
  ["trump", "ترامب"],
  ["fed", "الفيدرالي", "federal reserve"],
  ["brent", "برنت", "crude", "النفط", "oil"],
  ["gold", "الذهب"],
  ["shipping", "الشحن", "tanker", "ناقله", "ناقلة", "red sea", "البحر الاحمر"],
  ["sanctions", "عقوبات"],
  ["tariff", "tariffs", "رسوم جمركيه", "رسوم جمركية"],
  ["saudi", "السعوديه", "السعودية", "riyadh", "الرياض", "aramco", "ارامكو", "أرامكو"],
  ["lebanon", "لبنان", "beirut", "بيروت"],
  ["yemen", "اليمن", "houthi", "الحوثي"],
  ["sudan", "السودان", "khartoum", "الخرطوم"],
  ["syria", "سوريا", "damascus", "دمشق"],
  ["nvidia", "انفيديا", "إنفيديا", "ai", "الذكاء الاصطناعي"]
];

function extractCanonicalAnchors(text) {
  const norm = normalizeText(text);
  const found = new Set();
  for (let i = 0; i < CROSS_LINGUAL_ANCHORS.length; i++) {
    for (const term of CROSS_LINGUAL_ANCHORS[i]) {
      const t = normalizeText(term);
      if (t && norm.includes(t)) {
        found.add(i);
        break;
      }
    }
  }
  return found;
}

export function deduplicateAndCluster(items, { similarityThreshold = 0.44, maxAgeHours = 48 } = {}) {
  const now = Date.now();
  const maxAgeMs = maxAgeHours * 3600 * 1000;
  const seenUrls = new Set();
  const clusters = [];

  // Sort newest first so lead headline is freshest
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
    const itemTokens = tokenize(item.title);
    const itemAnchors = extractCanonicalAnchors(`${item.title} ${item.snippet || ""}`);
    const itemTime = new Date(item.published_at).getTime();
    let matchedCluster = null;

    for (const cluster of clusters) {
      // Same-language fuzzy similarity
      const sim = headlineSimilarity(item.title, cluster.lead.title);
      if (sim >= similarityThreshold) {
        matchedCluster = cluster;
        break;
      }
      // Check against any existing source title in cluster
      if (cluster.sources.some((s) => headlineSimilarity(item.title, s.title) >= similarityThreshold + 0.04)) {
        matchedCluster = cluster;
        break;
      }
      // Cross-lingual clustering: different language, same location & >= 2 shared strong anchors within 18h
      if (
        item.lang !== cluster.lead.lang &&
        item.location_id &&
        cluster.location_id &&
        item.location_id === cluster.location_id &&
        Math.abs(itemTime - cluster.leadTime) <= 18 * 3600 * 1000
      ) {
        let overlap = 0;
        for (const a of itemAnchors) {
          if (cluster.anchors.has(a)) overlap++;
        }
        if (overlap >= 2) {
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
      // Avoid duplicate same-source entries in same cluster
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
