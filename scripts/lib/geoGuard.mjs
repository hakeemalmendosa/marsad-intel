import { loadGazetteer } from "./geo.mjs";

/**
 * Extended verified coordinates for frequent MENA / global hotspots
 * that were mis-mapped in v3.0 (e.g., Western Sahara -> Riyadh, Serbia -> New York).
 */
export const EXTENDED_GEO_TABLE = Object.freeze([
  {
    id: "laayoune",
    name_ar: "الصحراء الغربية",
    name_en: "Western Sahara",
    lat: 27.1253,
    lng: -13.1625,
    region: "africa",
    aliases: ["western sahara", "polisario", "laayoune", "tindouf", "الصحراء الغربية", "البوليساريو", "العيون"]
  },
  {
    id: "belgrade",
    name_ar: "بلغراد",
    name_en: "Belgrade",
    lat: 44.7866,
    lng: 20.4489,
    region: "europe",
    aliases: ["serbia", "serbian", "belgrade", "vucic", "kosovo", "pristina", "صربيا", "في صربيا", "بصربيا", "بلغراد", "كوسوفو", "فوتشيتش"]
  },
  {
    id: "jazan",
    name_ar: "جازان",
    name_en: "Jazan",
    lat: 16.8892,
    lng: 42.5511,
    region: "mena",
    aliases: ["jazan", "jizan", "جازان", "جيزان"]
  },
  {
    id: "abqaiq",
    name_ar: "بقيق",
    name_en: "Abqaiq",
    lat: 25.9378,
    lng: 49.6776,
    region: "mena",
    aliases: ["abqaiq", "ras tanura", "shaybah", "yanbu", "بقيق", "رأس تنورة", "ينبع", "شيبة"]
  },
  {
    id: "hodeidah",
    name_ar: "الحديدة",
    name_en: "Hodeidah",
    lat: 14.7979,
    lng: 42.9531,
    region: "mena",
    aliases: ["hodeidah", "hudaydah", "al-hudaydah", "الحديدة"]
  },
  {
    id: "taiz",
    name_ar: "تعز",
    name_en: "Taiz",
    lat: 13.5779,
    lng: 44.0178,
    region: "mena",
    aliases: ["taiz", "marib", "تعز", "مأرب"]
  },
  {
    id: "fujairah",
    name_ar: "الفجيرة",
    name_en: "Fujairah",
    lat: 25.1288,
    lng: 56.3265,
    region: "mena",
    aliases: ["fujairah", "bandar abbas", "kharg island", "الفجيرة", "بندر عباس", "جزيرة خرج"]
  },
  {
    id: "erbil",
    name_ar: "أربيل",
    name_en: "Erbil",
    lat: 36.1911,
    lng: 44.0092,
    region: "mena",
    aliases: ["erbil", "basra", "kirkuk", "أربيل", "البصرة", "كركوك"]
  },
  {
    id: "port-sudan",
    name_ar: "بورتسودان",
    name_en: "Port Sudan",
    lat: 19.6158,
    lng: 37.2164,
    region: "africa",
    aliases: ["port sudan", "khartoum", "darfur", "el-fasher", "بورتسودان", "الخرطوم", "دارفور", "الفاشر"]
  },
  {
    id: "kerch",
    name_ar: "القرم / كيرتش",
    name_en: "Crimea / Kerch",
    lat: 45.3016,
    lng: 36.5067,
    region: "europe",
    aliases: ["kerch", "crimea", "sevastopol", "كيرتش", "جسر كيرتش", "القرم", "سيفاستوبول"]
  }
]);

// Hard noise / non-strategic topics rejected BEFORE Pass 1 under Gulf/Saudi Realist Relevance Gate
const NON_STRATEGIC_REJECT_PATTERNS = [
  /\bepstein\b/i,
  /\bghislaine maxwell\b/i,
  /\bfilm festival\b/i,
  /\bmusic festival\b/i,
  /\bcultural festival\b/i,
  /\bfashion week\b/i,
  /\bcoal mine\b/i,
  /\bmining accident\b/i,
  /\bransomware hits (?:school|hospital|retailer|hotel|casino|restaurant)\b/i,
  /\bdata breach at (?:retail|hotel|chain|app|dating|gaming)\b/i,
  /\bserial killer\b/i,
  /\bdomestic (?:murder|shooting|homicide|robbery|burglary)\b/i,
  /\bmissing hiker\b/i,
  /\bshark attack\b/i,
  /\broyal wedding\b/i,
  /\bbox office\b/i,
  /\bawards? show\b/i,
  /\bcelebrity\b/i,
  /\bpodcast host\b/i,
  /\binfluencer\b/i,
  // v3.5.1 explicit non-strategic drift rejections
  /\b(?:bbq|barbecue|yakiniku|ramen|sushi|cafe|restaurant)s?\b.{0,50}\b(?:bankrupt|bankruptcies|closure|closures|insolven|shut)/i,
  /\b(?:bankrupt|bankruptcies|closure|closures)\b.{0,50}\b(?:bbq|barbecue|yakiniku|restaurant|dining|cafe)s?\b/i,
  /\bsellafield\b/i,
  /\bnuclear (?:site )?(?:cleanup|clean-up|decommissioning)\b/i,
  /\bdecommissioning (?:cost|budget|bill|cleanup)\b/i,
  /\bnigeria(?:n)?\b.{0,50}\b(?:grid collapse|national grid|power outage|blackout|electricity outage)\b/i,
  /\b(?:grid collapse|national grid|power outage|blackout)\b.{0,50}\bnigeria(?:n)?\b/i,
  /\bcuba(?:n)?\b.{0,50}\b(?:solar|rooftop solar|photovoltaic)\b/i,
  /\b(?:solar|rooftop solar)\b.{0,50}\bcuba(?:n)?\b/i,
  /\b(?:rooftop|residential|home) solar\b/i,
  /\bfood truck\b|\bfast food chain\b|\bcoffee chain\b|\btheme park\b/i,
  /إبستين|ابستين/,
  /مهرجان (?:سينمائي|موسيقي|ثقافي|غنائي|ترفيهي)/,
  /منجم فحم/,
  /جريمة قتل عائلية|سطو مسلح على متجر/,
  /مطاعم الشواء|إفلاس مطاعم|افلاس مطاعم|مطاعم في اليابان/,
  /سيلافيلد|تنظيف موقع نووي|تفكيك محطة نووية قديمة/,
  /انقطاع.{0,25}الكهرباء.{0,25}نيجيريا|انهيار الشبكة الوطنية.{0,25}نيجيريا/,
  /الطاقة الشمسية في كوبا|التحول نحو الطاقة الشمسية في كوبا/
];

// Positive strategic realism scoring tiers (must score >= 2 to pass)
const STRATEGIC_TIER_HIGH_PATTERNS = [
  // Saudi / Gulf / MENA core security & strategic chokepoints (+3)
  /\b(saudi|riyadh|jeddah|jazan|abqaiq|ras tanura|aramco|gcc|gulf|uae|abu dhabi|dubai|qatar|doha|kuwait|bahrain|oman|muscat|hormuz|bab[\s-]*el[\s-]*mandeb|bab[\s-]*al[\s-]*mandab|red sea|suez|fujairah)\b/i,
  /\b(iran|tehran|irgc|israel|tel aviv|jerusalem|gaza|hamas|hezbollah|lebanon|beirut|syria|damascus|iraq|baghdad|yemen|houthi|sanaa|aden|hodeidah|jordan|amman|egypt|cairo)\b/i,
  // Oil, gas, OPEC, maritime chokepoints & war-risk shipping (+3)
  /\b(oil|brent|wti|crude|opec|lng|natural gas|pipeline|refinery|tanker|shipping|maritime|freight|war[- ]risk|chokepoint|blockade|embargo)\b/i,
  // Arabic equivalents (+3)
  /السعودية|الرياض|جدة|جازان|بقيق|رأس تنورة|أرامكو|الخليج|الإمارات|أبوظبي|دبي|قطر|الدوحة|الكويت|البحرين|عمان|هرمز|باب المندب|البحر الأحمر|السويس/,
  /إيران|طهران|الحرس الثوري|إسرائيل|تل أبيب|غزة|حماس|حزب الله|لبنان|بيروت|سوريا|دمشق|العراق|بغداد|اليمن|الحوثي|صنعاء|عدن|الحديدة|الأردن|مصر/,
  /النفط|برنت|خام|أوبك|الغاز|ناقلات|ناقلة|الشحن البحري|ممر|تأمين حربي|حصار|مصفاة/
];

const STRATEGIC_TIER_CORE_PATTERNS = [
  // Kinetic military, deterrence, sabotage, intelligence & sanctions (+2)
  /\b(missile|ballistic|drone|airstrike|strike|nuclear weapon|uranium|iaea|ceasefire|deterrence|nato|pentagon|centcom|carrier|navy|troops|military|weapons?|arms sale|defense|defence|war|conflict|escalat|coup|sanctions?|sabotage|intelligence|explosives? factory|terror|militia|navy|fleet)\b/i,
  // Systemic central-bank / commodity / trade-war macro shocks (+2)
  /\b(federal reserve|fed rate|ecb|central bank|interest rate|inflation|tariff|tariffs|trade war|imf|world bank|sovereign debt|treasury yield|gold price|bullion|commodity shock|recession|semiconductor export|taiwan strait|south china sea)\b/i,
  // Arabic equivalents (+2)
  /صاروخ|باليستي|مسيرة|مسيرات|غارة|ضربة|نووي|يورانيوم|هدنة|ردع|الناتو|البنتاغون|سنتكوم|عسكري|حرب|تصعيد|دفاع|عقوبات|استخبارات|تخريب|مصنع.{0,15}متفجرات|ميليشيا/,
  /الفيدرالي|المركزي الأوروبي|بنك مركزي|سعر الفائدة|أسعار الفائدة|تضخم|رسوم جمركية|حرب تجارية|صدمات أسعار السلع|الذهب|الدولار|تايوان|أشباه الموصلات/
];

const STRATEGIC_TIER_SUPPORT_PATTERNS = [
  // Major-power capitals/leaders (only +1 alone — must combine with a core/high strategic signal to pass!)
  /\b(trump|white house|washington|state department|beijing|xi jinping|china|moscow|putin|kremlin|russia|ukraine|kyiv|crimea|kerch|european union|brussels|turkey|ankara|sudan|libya)\b/i,
  /واشنطن|ترامب|البيت الأبيض|بكين|الصين|موسكو|بوتين|روسيا|أوكرانيا|كييف|الاتحاد الأوروبي|تركيا|السودان|ليبيا/
];

export const MIN_STRATEGIC_RELEVANCE_SCORE = 2;

export function computeRealistRelevanceScore(item) {
  if (!item) return 0;
  if (item.is_analysis) return 5;
  const text = `${item.title || item.title_en || ""} ${item.title_ar || ""} ${item.snippet || ""}`;
  if (!text.trim()) return 0;
  if (NON_STRATEGIC_REJECT_PATTERNS.some((re) => re.test(text))) {
    return 0;
  }
  let score = 0;
  if (STRATEGIC_TIER_HIGH_PATTERNS.some((re) => re.test(text))) score += 3;
  if (STRATEGIC_TIER_CORE_PATTERNS.some((re) => re.test(text))) score += 2;
  if (STRATEGIC_TIER_SUPPORT_PATTERNS.some((re) => re.test(text))) score += 1;
  return score;
}

/**
 * Gulf/Saudi Realist Strategic Relevance Gate (v3.5.1):
 * Filters non-strategic global noise BEFORE Pass 1 AI calls using both hard reject patterns
 * and a positive strategic-relevance score (>= 2).
 */
export function isRealistRelevant(item) {
  return computeRealistRelevanceScore(item) >= MIN_STRATEGIC_RELEVANCE_SCORE;
}

export function filterRealistRelevance(items = []) {
  const kept = [];
  let droppedNonStrategic = 0;
  for (const item of items) {
    if (isRealistRelevant(item)) {
      kept.push(item);
    } else {
      droppedNonStrategic += 1;
    }
  }
  return { kept, dropped: droppedNonStrategic, droppedNonStrategic };
}

/**
 * Media / publisher names that contain misleading city names (e.g. "New York Times", "Washington Post",
 * "London-based", "SCMP") MUST be stripped before geographic entity matching.
 */
const MEDIA_OUTLET_STRIP_PATTERNS = [
  /\b(?:the\s+)?new\s+york\s+times\b/gi,
  /\bnyt\b/gi,
  /\b(?:the\s+)?washington\s+post\b/gi,
  /\b(?:the\s+)?wall\s+street\s+journal\b/gi,
  /\bwsj\b/gi,
  /\bfinancial\s+times\b/gi,
  /\blondon-based\b/gi,
  /\bparis-based\b/gi,
  /\bwashington-based\b/gi,
  /\bnew\s+york-based\b/gi,
  /\bsouth\s+china\s+morning\s+post\b/gi,
  /\bscmp\b/gi,
  /\bbbc(?:\s+world|\s+news|\s+arabic)?\b/gi,
  /\bal\s+jazeera(?:\s+arabic|\s+english)?\b/gi,
  /\bfrance\s*24(?:\s+arabic)?\b/gi,
  /\bsky\s+news\s+arabia\b/gi,
  /\barab\s+news\b/gi,
  /\bchannel\s+news\s*asia\b/gi,
  /\bnikkei\s+asia\b/gi,
  /\b(?:the\s+)?guardian\b/gi,
  /\b(?:reuters|associated\s+press|bloomberg|cnbc|dw\s+world|gcaptain|oilprice\.com)\b/gi,
  /صحيفة\s*نيويورك\s*تايمز|نيويورك\s*تايمز/g,
  /صحيفة\s*واشنطن\s*بوست|واشنطن\s*بوست/g,
  /وول\s*ستريت\s*جورنال/g,
  /فايننشال\s*تايمز/g,
  /مقره(?:ا)?\s*(?:في\s*)?لندن|مقره(?:ا)?\s*(?:في\s*)?واشنطن|مقره(?:ا)?\s*(?:في\s*)?باريس/g,
  /بي\s*بي\s*سي|الجزيرة|فرانس\s*24|سكاي\s*نيوز\s*عربية|عرب\s*نيوز|رويترز|بلومبرغ|ساوث\s*تشاينا\s*مورنينغ\s*بوست/g
];

export function stripMediaOutletNames(text) {
  let out = String(text || "");
  for (const re of MEDIA_OUTLET_STRIP_PATTERNS) {
    out = out.replace(re, " ");
  }
  return out.replace(/\s+/g, " ").trim();
}

let cachedLookupEntries = null;

function getGeoEntries() {
  if (cachedLookupEntries) return cachedLookupEntries;
  const gaz = loadGazetteer();
  const byId = new Map();
  for (const entry of EXTENDED_GEO_TABLE) {
    byId.set(entry.id, { ...entry, priority: 3 });
  }
  for (const cp of gaz.chokepoints || []) {
    if (!byId.has(cp.id)) {
      byId.set(cp.id, { ...cp, is_chokepoint: true, priority: 2 });
    }
  }
  for (const loc of gaz.locations || []) {
    if (!byId.has(loc.id)) {
      byId.set(loc.id, { ...loc, priority: 1 });
    }
  }
  cachedLookupEntries = [...byId.values()];
  return cachedLookupEntries;
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchAliasInText(text, alias) {
  const a = String(alias || "").trim();
  if (!a) return false;
  const isLatin = /^[a-z0-9\s\-'.]+$/i.test(a);
  if (isLatin) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegex(a)}(?![a-z0-9])`, "i");
    return re.test(text);
  }
  return text.includes(a);
}

function hasLocativeContext(text, alias) {
  const a = String(alias || "").trim();
  if (!a) return false;
  const isLatin = /^[a-z0-9\s\-'.]+$/i.test(a);
  if (isLatin) {
    const re = new RegExp(`\\b(?:in|at|near|off|inside|across|over|behind|strikes?\\s+on|blast\\s+in|attack\\s+in|hits?)\\s+(?:the\\s+)?${escapeRegex(a)}(?![a-z0-9])`, "i");
    return re.test(text);
  }
  const reAr = new RegExp(`(?:في|قرب|قبالة|داخل|وسط|جنوب|شمال|شرق|غرب|ضد|على|ب)\\s*${escapeRegex(a)}`);
  return reAr.test(text);
}

function isDiplomaticSubjectLead(text, alias) {
  const a = String(alias || "").trim();
  if (!a) return false;
  const isLatin = /^[a-z0-9\s\-'.]+$/i.test(a);
  if (isLatin) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegex(a)}\\s+(?:says?|suspects?|warns?|claims?|accuses?|urges?|reports?|believes?|alleges?)\\b`, "i");
    return re.test(text);
  }
  const reAr = new RegExp(`${escapeRegex(a)}\\s+(?:تشتبه|تقول|تحذر|تتهم|تعلن|تدعو|تزعم|تؤكد)`);
  return reAr.test(text);
}

/**
 * Find the strongest verified geographic match strictly from headline/entity text,
 * AFTER stripping publishing/media names ("New York Times", "Washington Post", "London-based", etc.).
 */
export function inferVerifiedLocationFromHeadline(headlineText) {
  const text = stripMediaOutletNames(headlineText);
  if (!text) return null;

  const entries = getGeoEntries();
  let best = null;
  let bestScore = 0;

  for (const entry of entries) {
    const aliases = [entry.name_en, entry.name_ar, ...(entry.aliases || [])].filter(Boolean);
    for (const alias of aliases) {
      if (matchAliasInText(text, alias)) {
        const lenScore = Math.min(7, alias.length) * 6;
        const locBonus = hasLocativeContext(text, alias) ? 45 : 0;
        const subjectPenalty = isDiplomaticSubjectLead(text, alias) ? -35 : 0;
        const score =
          lenScore +
          (entry.priority || 1) * 12 +
          (entry.is_chokepoint ? 14 : 0) +
          locBonus +
          subjectPenalty;
        if (score > bestScore) {
          bestScore = score;
          best = entry;
        }
      }
    }
  }
  return best;
}

function degDistance(lat1, lng1, lat2, lng2) {
  return Math.hypot((Number(lat1) || 0) - (Number(lat2) || 0), (Number(lng1) || 0) - (Number(lng2) || 0));
}

/**
 * Deterministic GeoGuard validator:
 * Detects contradictions between headline entities and assigned coordinates/city labels
 * (e.g. Western Sahara pinned to Riyadh, Serbia pinned to New York via "NYT"), auto-corrects from
 * verified gazetteer, or excludes invalid unresolvable pins from the map.
 */
export function validateAndCorrectEventGeo(ev) {
  if (!ev) return ev;
  const headline = [
    ev.title_en || "",
    ev.title_ar || "",
    ev.sources?.[0]?.title || ""
  ]
    .filter(Boolean)
    .join(" | ");

  const lat = Number(ev.lat);
  const lng = Number(ev.lng);
  const hasValidCoords =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -85 &&
    lat <= 85 &&
    lng >= -180 &&
    lng <= 180 &&
    !(Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001);

  // Explicit contradiction checks first (e.g., Western Sahara -> Riyadh, Serbia -> New York)
  const inferred = inferVerifiedLocationFromHeadline(headline);
  if (inferred) {
    const dist = hasValidCoords ? degDistance(lat, lng, inferred.lat, inferred.lng) : 999;
    const isStrongContradiction =
      !hasValidCoords ||
      dist > 7.5 ||
      (inferred.region && ev.region && inferred.region !== ev.region && dist > 4.0);

    if (isStrongContradiction) {
      return {
        ...ev,
        location_id: inferred.id,
        location_ar: inferred.name_ar,
        location_en: inferred.name_en,
        lat: inferred.lat,
        lng: inferred.lng,
        region: inferred.region || ev.region,
        is_chokepoint: Boolean(inferred.is_chokepoint),
        chokepoint_id: inferred.is_chokepoint ? inferred.id : null,
        geoValidated: true,
        geoCorrected: true,
        excludeFromMap: false
      };
    }

    return {
      ...ev,
      geoValidated: true,
      geoCorrected: false,
      excludeFromMap: false
    };
  }

  // No explicit entity found in headline: keep valid coords if present, else exclude pin from map
  if (!hasValidCoords || ev.location_id === "global") {
    return {
      ...ev,
      geoValidated: false,
      geoCorrected: false,
      excludeFromMap: true
    };
  }

  return {
    ...ev,
    geoValidated: true,
    geoCorrected: false,
    excludeFromMap: false
  };
}

export function applyGeoGuard(events = []) {
  let correctedCount = 0;
  let excludedFromMapCount = 0;
  const validated = (events || []).map((ev) => {
    const out = validateAndCorrectEventGeo(ev);
    if (out.geoCorrected) correctedCount += 1;
    if (out.excludeFromMap) excludedFromMapCount += 1;
    return out;
  });
  return { events: validated, correctedCount, excludedFromMapCount };
}
