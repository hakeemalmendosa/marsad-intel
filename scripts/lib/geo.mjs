import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { normalizeText } from "./dedupe.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GAZETTEER_PATH = join(__dirname, "..", "gazetteer.json");

let cachedGazetteer = null;

export function loadGazetteer() {
  if (cachedGazetteer) return cachedGazetteer;
  const raw = JSON.parse(readFileSync(GAZETTEER_PATH, "utf8"));
  const entries = [
    ...raw.chokepoints.map((c) => ({ ...c, is_chokepoint: true })),
    ...raw.locations.map((l) => ({ ...l, is_chokepoint: false }))
  ];
  // Precompile normalized aliases sorted longest-first so specific cities/chokepoints win over broad terms
  const index = [];
  for (const entry of entries) {
    for (const alias of entry.aliases || []) {
      const norm = normalizeText(alias);
      if (!norm) continue;
      index.push({
        alias: norm,
        entry,
        isArabic: /[\u0600-\u06FF]/.test(norm),
        weight: (entry.is_chokepoint ? 20 : 0) + norm.length
      });
    }
  }
  index.sort((a, b) => b.weight - a.weight);
  cachedGazetteer = {
    chokepoints: raw.chokepoints,
    locations: raw.locations,
    index
  };
  return cachedGazetteer;
}

function containsAlias(haystack, alias) {
  if (!haystack || !alias) return false;
  // Pad with spaces so short aliases like "fed", "uk", "eu", "qom" match whole words only
  const padded = ` ${haystack} `;
  return padded.includes(` ${alias} `);
}

export function geocodeText(title, snippet = "", fallbackBias = "western") {
  const { index } = loadGazetteer();
  const titleNorm = normalizeText(title);
  const fullNorm = normalizeText(`${title} ${snippet}`);

  // Pass 1: headline match (highest precision)
  for (const item of index) {
    if (containsAlias(titleNorm, item.alias)) {
      return formatGeo(item.entry, item.alias, "headline");
    }
  }
  // Pass 2: snippet match
  for (const item of index) {
    if (containsAlias(fullNorm, item.alias)) {
      return formatGeo(item.entry, item.alias, "snippet");
    }
  }
  // Pass 3: subtle bias-aware fallback hub for macro/global items
  const fallbackMap = {
    markets_energy: { id: "new-york", name_ar: "نيويورك", name_en: "New York", lat: 40.7128, lng: -74.006, region: "americas" },
    arabic_mena: { id: "riyadh", name_ar: "الرياض", name_en: "Riyadh", lat: 24.7136, lng: 46.6753, region: "mena" },
    asian_global: { id: "singapore", name_ar: "سنغافورة", name_en: "Singapore", lat: 1.3521, lng: 103.8198, region: "asia" },
    western: { id: "london", name_ar: "لندن", name_en: "London", lat: 51.5074, lng: -0.1278, region: "europe" }
  };
  const fb = fallbackMap[fallbackBias] || fallbackMap.western;
  return {
    location_id: fb.id,
    location_ar: fb.name_ar,
    location_en: fb.name_en,
    lat: fb.lat,
    lng: fb.lng,
    region: fb.region,
    is_chokepoint: false,
    chokepoint_id: null,
    match_precision: "fallback"
  };
}

function formatGeo(entry, alias, precision) {
  return {
    location_id: entry.id,
    location_ar: entry.name_ar,
    location_en: entry.name_en,
    lat: entry.lat,
    lng: entry.lng,
    region: entry.region,
    is_chokepoint: Boolean(entry.is_chokepoint),
    chokepoint_id: entry.is_chokepoint ? entry.id : null,
    matched_alias: alias,
    match_precision: precision
  };
}

export function classifyCategory(text, defaultLens = "geopolitics") {
  const norm = normalizeText(text);
  const rules = [
    {
      category: "energy",
      terms: [
        "oil", "crude", "brent", "wti", "opec", "lng", "natural gas", "tanker", "shipping",
        "maritime", "vessel", "cargo", "strait", "hormuz", "suez", "bab el mandeb", "red sea",
        "pipeline", "refinery", "aramco", "adnoc", "energy", "petroleum", "barrels",
        "نفط", "النفط", "خام", "برنت", "اوبك", "غاز", "طاقة", "طاقه", "شحن", "ناقلات",
        "ناقله", "مضيق", "هرمز", "السويس", "باب المندب", "البحر الاحمر", "ارامكو", "مصفاه"
      ]
    },
    {
      category: "markets",
      terms: [
        "stocks", "shares", "equities", "fed", "federal reserve", "ecb", "interest rate",
        "inflation", "gdp", "recession", "bond", "yield", "treasury", "wall street", "nasdaq",
        "s p 500", "dow", "gold", "dollar", "currency", "tariff", "tariffs", "trade war",
        "central bank", "imf", "earnings", "ipo", "bank", "markets", "economy", "economic",
        "اسواق", "اسهم", "بورصه", "الفيدرالي", "فائده", "تضخم", "الذهب", "الدولار",
        "اقتصاد", "رسوم جمركيه", "تجاره", "بنك مركزي", "سندات", "تداول", "تاسي"
      ]
    },
    {
      category: "tech",
      terms: [
        "ai", "artificial intelligence", "semiconductor", "chip", "chips", "nvidia", "tsmc",
        "cyber", "cyberattack", "hack", "space", "satellite", "quantum", "openai", "google",
        "apple", "microsoft", "deepseek", "huawei", "telecom", "cloud", "data center", "robotics",
        "ذكاء اصطناعي", "رقائق", "اشباه الموصلات", "سيبراني", "تقنيه", "تكنولوجيا", "فضاء", "انفيديا"
      ]
    },
    {
      category: "geopolitics",
      terms: [
        "war", "strike", "missile", "military", "army", "sanctions", "ceasefire", "troops",
        "nato", "un", "diplomacy", "summit", "election", "parliament", "president", "minister",
        "nuclear", "drone", "conflict", "border", "treaty", "coup", "security",
        "حرب", "قصف", "صاروخ", "عسكري", "جيش", "عقوبات", "هدنه", "اطلاق النار", "الناتو",
        "دبلوماسيه", "قمه", "انتخابات", "نووي", "مسيره", "صراع", "حدود", "امن", "غاره"
      ]
    }
  ];

  const scores = { energy: 0, markets: 0, tech: 0, geopolitics: 0 };
  for (const rule of rules) {
    for (const term of rule.terms) {
      if (containsAlias(norm, normalizeText(term))) {
        scores[rule.category] += 1;
      }
    }
  }

  let best = defaultLens || "geopolitics";
  let maxScore = 0;
  for (const [cat, score] of Object.entries(scores)) {
    if (score > maxScore) {
      maxScore = score;
      best = cat;
    }
  }
  return best;
}

export function estimateSeverity(text, { sourceCount = 1, isChokepoint = false } = {}) {
  const norm = normalizeText(text);
  let score = 2;

  const criticalTerms = [
    "war", "invasion", "missile", "airstrike", "nuclear", "blockade", "attacked", "struck",
    "explosion", "emergency", "crash", "collapse", "closure", "hormuz", "bab el mandeb",
    "حرب", "غزو", "صاروخ", "قصف", "نووي", "حصار", "هجوم", "انفجار", "طوارئ", "انهيار", "اغلاق"
  ];
  const highTerms = [
    "sanctions", "tariff", "tariffs", "opec", "fed", "rate cut", "rate hike", "ceasefire",
    "escalation", "military", "tanker", "recession", "surge", "plunge", "crisis", "warning",
    "عقوبات", "رسوم", "اوبك", "الفيدرالي", "تصعيد", "عسكري", "ناقله", "ركود", "ازمه", "تحذير", "غاره"
  ];
  const mediumTerms = [
    "talks", "summit", "deal", "trade", "oil", "gold", "inflation", "markets", "ai", "chips",
    "محادثات", "قمه", "اتفاق", "تجاره", "نفط", "ذهب", "تضخم", "اسواق", "رقائق"
  ];

  let critHits = 0;
  for (const t of criticalTerms) {
    if (containsAlias(norm, normalizeText(t))) critHits++;
  }
  let highHits = 0;
  for (const t of highTerms) {
    if (containsAlias(norm, normalizeText(t))) highHits++;
  }
  let medHits = 0;
  for (const t of mediumTerms) {
    if (containsAlias(norm, normalizeText(t))) medHits++;
  }

  if (critHits >= 2 || (critHits >= 1 && (isChokepoint || sourceCount >= 3))) {
    score = 5;
  } else if (critHits >= 1 || highHits >= 2 || (highHits >= 1 && sourceCount >= 2)) {
    score = 4;
  } else if (highHits >= 1 || medHits >= 1 || sourceCount >= 2 || isChokepoint) {
    score = 3;
  } else {
    score = 2;
  }
  return Math.max(1, Math.min(5, score));
}
