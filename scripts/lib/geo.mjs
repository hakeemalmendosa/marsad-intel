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
  const byId = new Map(entries.map((e) => [e.id, e]));
  const index = [];
  for (const entry of entries) {
    for (const alias of entry.aliases || []) {
      const norm = normalizeText(alias);
      if (!norm) continue;
      index.push({
        alias: norm,
        entry,
        isArabic: /[\u0600-\u06FF]/.test(norm),
        specificity: Math.min(24, norm.length) + (entry.is_chokepoint ? 4 : 0)
      });
    }
  }
  index.sort((a, b) => b.specificity - a.specificity);
  cachedGazetteer = {
    chokepoints: raw.chokepoints,
    locations: raw.locations,
    entries,
    byId,
    index
  };
  return cachedGazetteer;
}

export function getLocationById(locationId) {
  if (!locationId) return null;
  const { byId } = loadGazetteer();
  return byId.get(locationId) || null;
}

function containsAlias(haystack, alias) {
  if (!haystack || !alias) return false;
  const padded = ` ${haystack} `;
  return padded.includes(` ${alias} `);
}

const CHOKEPOINT_CONTEXT_TERMS = [
  "shipping", "tanker", "vessel", "cargo", "oil", "crude", "lng", "strait", "canal",
  "maritime", "naval", "navy", "blockade", "transit", "rerout", "houthi", "freight",
  "شحن", "ناقل", "نفط", "خام", "مضيق", "قناه", "بحر", "بحري", "حصار", "حوثي", "سفينه", "سفن"
];

function hasChokepointContext(titleNorm) {
  return CHOKEPOINT_CONTEXT_TERMS.some((term) => titleNorm.includes(normalizeText(term)));
}

const ACTOR_ONLY_ALIASES = new Set([
  "houthi", "houthis", "الحوثي", "الحوثيون", "الحوثيين",
  "hezbollah", "حزب الله", "hamas", "حماس", "taliban", "طالبان",
  "irgc", "الحرس الثوري", "rsf", "الدعم السريع"
]);

const CORPORATE_HEADQUARTER_OVERRIDES = [
  { terms: ["trafigura", "ترافيغورا"], id: "geneva" },
  { terms: ["tesla", "spacex", "xai", "openai", "anthropic", "تسلا", "سبيس إكس", "سبيس اكس"], id: "san-francisco" }
];

const GEO_MEDIA_STRIP_RE =
  /\b(?:(?:the\s+)?new\s+york\s+times|nyt|(?:the\s+)?washington\s+post|(?:the\s+)?wall\s+street\s+journal|wsj|financial\s+times|london-based|paris-based|washington-based|new\s+york-based|south\s+china\s+morning\s+post|scmp|bbc(?:\s+world|\s+news|\s+arabic)?|al\s+jazeera(?:\s+arabic|\s+english)?|france\s*24(?:\s+arabic)?|sky\s+news\s+arabia|arab\s+news)\b|نيويورك\s*تايمز|واشنطن\s*بوست|وول\s*ستريت\s*جورنال|فايننشال\s*تايمز/gi;

/**
 * Headline-First Geolocation:
 * Weights headline location matches 3x over snippet mentions, strips media outlet names
 * ("New York Times", "Washington Post", "London-based"), prioritizes explicit
 * cities/chokepoints over militia/actor aliases, handles corporate HQ / US tech mergers,
 * and blocks passing snippet references from hijacking strategic chokepoints.
 */
const IRAQ_HEZBOLLAH_RE = /كتائب\s*حزب\s*الله|الحشد\s*الشعبي|العراقية|العراق|بغداد|\bkataib\s+hezbollah\b|\biraq(?:i)?\b|\bbaghdad\b/i;

export function geocodeText(title, snippet = "", fallbackBias = "western") {
  const { index, byId } = loadGazetteer();
  const rawTitle = String(title || "");
  const rawSnippet = String(snippet || "");
  const titleNorm = normalizeText(rawTitle.replace(GEO_MEDIA_STRIP_RE, " "));
  const snippetNorm = normalizeText(rawSnippet.replace(GEO_MEDIA_STRIP_RE, " "));
  const titleHasMaritimeContext = hasChokepointContext(titleNorm);
  const isIraqiContext = IRAQ_HEZBOLLAH_RE.test(`${rawTitle} ${rawSnippet}`);

  // Corporate HQ / US tech override when headline explicitly centers on major global firm without a stronger city match
  for (const ov of CORPORATE_HEADQUARTER_OVERRIDES) {
    if (ov.terms.some((t) => containsAlias(titleNorm, normalizeText(t)))) {
      // If Trafigura explicitly mentions Hormuz in headline, allow Hormuz; otherwise pin to Geneva (NOT Tehran)
      if (ov.id === "geneva" && (containsAlias(titleNorm, "hormuz") || containsAlias(titleNorm, "هرمز"))) {
        const h = byId.get("hormuz");
        if (h) return formatGeo(h, "hormuz", "headline");
      }
      // For Tesla/SpaceX US tech mergers, pin to San Francisco unless Washington or New York is in headline
      if (ov.id === "san-francisco") {
        const usOverride = ["washington", "new-york"].find((cid) => {
          const e = byId.get(cid);
          return e && (e.aliases || []).some((a) => containsAlias(titleNorm, normalizeText(a)));
        });
        const target = byId.get(usOverride || "san-francisco");
        if (target) return formatGeo(target, ov.terms[0], "headline");
      }
      const entry = byId.get(ov.id);
      if (entry) return formatGeo(entry, ov.terms[0], "headline");
    }
  }

  const scores = new Map();

  for (const item of index) {
    // Disambiguate Iraqi Kataib Hezbollah from Lebanese Hezbollah -> never map Iraqi militia to Beirut
    if (
      item.entry.id === "beirut" &&
      (item.alias === "حزب الله" || item.alias === "hezbollah") &&
      isIraqiContext &&
      !containsAlias(titleNorm, "بيروت") &&
      !containsAlias(titleNorm, "لبنان") &&
      !containsAlias(titleNorm, "beirut") &&
      !containsAlias(titleNorm, "lebanon")
    ) {
      continue;
    }

    const inHeadline = containsAlias(titleNorm, item.alias);
    const inSnippet = !inHeadline && containsAlias(snippetNorm, item.alias);
    if (!inHeadline && !inSnippet) continue;

    // Chokepoint guard: passing snippet mention without maritime/energy context in headline cannot pin to chokepoint
    if (item.entry.is_chokepoint && !inHeadline && !titleHasMaritimeContext) {
      continue;
    }

    // Headline match weighted 3x over snippet match; explicit places beat actor-only aliases
    const isActorAlias = ACTOR_ONLY_ALIASES.has(item.alias);
    const basePoints = inHeadline ? (isActorAlias ? 16 : 36) : (isActorAlias ? 6 : 12);
    const chokepointBonus = item.entry.is_chokepoint && inHeadline ? 8 : 0;
    const specificityBonus = Math.min(10, item.alias.length * 0.45);
    const pts = basePoints + chokepointBonus + specificityBonus;

    const existing = scores.get(item.entry.id);
    if (!existing || pts > existing.score) {
      scores.set(item.entry.id, {
        entry: item.entry,
        alias: item.alias,
        precision: inHeadline ? "headline" : "snippet",
        score: (existing ? existing.score * 0.25 : 0) + pts
      });
    }
  }

  let best = null;
  for (const candidate of scores.values()) {
    if (!best || candidate.score > best.score) {
      best = candidate;
    }
  }

  if (best) {
    return formatGeo(best.entry, best.alias, best.precision);
  }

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
        "profit", "profits", "trafigura",
        "اسواق", "اسهم", "بورصه", "الفيدرالي", "فائده", "تضخم", "الذهب", "الدولار",
        "اقتصاد", "رسوم جمركيه", "تجاره", "بنك مركزي", "سندات", "تداول", "تاسي", "ارباح", "ترافيغورا"
      ]
    },
    {
      category: "tech",
      terms: [
        "ai", "artificial intelligence", "semiconductor", "chip", "chips", "nvidia", "tsmc",
        "cyber", "cyberattack", "hack", "space", "satellite", "quantum", "openai", "google",
        "apple", "microsoft", "deepseek", "huawei", "telecom", "cloud", "data center", "robotics",
        "tesla", "spacex", "xai",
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

/**
 * Calibrated severity heuristic:
 * - Local incidents/traffic/crime/university HR can NEVER exceed severity 2.
 * - Corporate earnings/profits (e.g. Trafigura) are capped at Severity 3-4 (never S5).
 * - Severity 5 strictly reserved for active military strikes, strategic chokepoint disruptions,
 *   sovereign shocks, or major central-bank/energy shocks.
 */
export function estimateSeverity(text, { sourceCount = 1, isChokepoint = false } = {}) {
  const norm = normalizeText(text);

  // Hard cap for university HR / campus personnel stories
  const universityHrTerms = [
    "harvard", "no longer at university", "university manager", "campus staffer",
    "professor fired", "dean resigns", "college official"
  ];
  if (universityHrTerms.some((t) => containsAlias(norm, normalizeText(t)))) {
    return 2;
  }

  // Hard cap for corporate earnings / profits (max S4, typical S3)
  const earningsTerms = [
    "record profit", "quarterly earnings", "annual profit", "profits jump", "profits surge",
    "posts profit", "earnings beat", "أرباح قياسية", "الارباح تقفز", "ارباح قياسيه", "تحصد مليارات"
  ];
  const isCorporateEarnings = earningsTerms.some((t) => containsAlias(norm, normalizeText(t)));

  // Hard cap for local/municipal/crime stories
  const localCapTerms = [
    "arrested", "driver", "pedestrian", "crash", "police", "burglary", "robbery",
    "firefighters", "apartment", "court case", "lawsuit", "festival", "museum",
    "شرطه", "القبض على", "اعتقال سائق", "محكمه محليه", "حريق شقه", "مهرجان"
  ];
  const sovereignOverrideTerms = [
    "missile", "airstrike", "war", "nuclear", "sanctions", "opec", "central bank",
    "federal reserve", "tanker", "blockade", "invasion", "hormuz", "bab el mandeb",
    "صاروخ", "غاره", "قصف", "حرب", "نووي", "عقوبات", "اوبك", "البنك المركزي", "ناقله", "حصار", "هرمز"
  ];
  const isLocalIncident =
    localCapTerms.some((t) => containsAlias(norm, normalizeText(t))) &&
    !sovereignOverrideTerms.some((t) => containsAlias(norm, normalizeText(t)));

  if (isLocalIncident) {
    return 2;
  }

  const sev5ShockTerms = [
    "ballistic missile", "missile strike", "airstrike", "airstrikes", "nuclear strike",
    "blockade", "strait closed", "closure of hormuz", "tanker attacked", "tanker struck",
    "invasion", "war declared", "emergency rate cut", "sovereign default", "kingdom tower",
    "صاروخ باليستي", "قصف صاروخي", "غارات جويه", "استهداف برج", "اغلاق مضيق", "استهداف ناقله", "غزو", "اعلان حرب"
  ];
  const criticalTerms = [
    "war", "missile", "airstrike", "nuclear", "blockade", "attacked", "struck",
    "explosion", "closure", "hormuz", "bab el mandeb", "drone strike", "retaliation",
    "حرب", "صاروخ", "قصف", "نووي", "حصار", "هجوم جوي", "انفجار", "اغلاق", "غاره", "استهداف"
  ];
  const highTerms = [
    "sanctions", "tariff", "tariffs", "opec", "federal reserve", "rate cut", "rate hike",
    "ceasefire", "escalation", "military", "tanker", "recession", "crisis", "warning",
    "oil surge", "shipping disruption", "troops",
    "عقوبات", "رسوم جمركيه", "اوبك", "الفيدرالي", "تصعيد", "عسكري", "ناقله", "ركود", "ازمه", "تحذير", "هدنه"
  ];
  const mediumTerms = [
    "talks", "summit", "deal", "trade", "oil", "gold", "inflation", "markets", "ai", "chips",
    "محادثات", "قمه", "اتفاق", "تجاره", "نفط", "ذهب", "تضخم", "اسواق", "رقائق"
  ];

  let shockHits = 0;
  for (const t of sev5ShockTerms) {
    if (containsAlias(norm, normalizeText(t))) shockHits++;
  }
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

  let score = 2;
  if (shockHits >= 1 || (critHits >= 2 && (isChokepoint || sourceCount >= 2))) {
    score = 5;
  } else if (critHits >= 1 || highHits >= 2 || (highHits >= 1 && (sourceCount >= 2 || isChokepoint))) {
    score = 4;
  } else if (highHits >= 1 || medHits >= 1 || sourceCount >= 2 || isChokepoint) {
    score = 3;
  } else {
    score = 2;
  }
  if (isCorporateEarnings) {
    score = Math.min(score, sourceCount >= 3 ? 4 : 3);
  }
  return Math.max(1, Math.min(5, score));
}
