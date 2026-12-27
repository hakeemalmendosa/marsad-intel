import { loadGazetteer } from "./geo.mjs";
import { GULF_TERRITORY_LOCATION_IDS } from "../schema.mjs";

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
    aliases: ["serbia", "serbian", "belgrade", "vucic", "kosovo", "pristina", "صربيا", "بلغراد", "كوسوفو", "فوتشيتش"]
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
  // v4.0 science / geology / paleontology / archaeology / nature lifestyle noise rejections
  /\b(?:million|billion)\s+years?\s+(?:ago|old)\b/i,
  /\b(?:sand\s+grains?|fossil(?:s|ized)?|paleontolog\w*|geolog(?:y|ical|ist)|archaeolog(?:y|ical|ist)|dinosaur|ancient\s+mountains?|exoplanet|telescope\s+image|coral\s+reef\s+study)\b/i,
  /حبيبات\s*الرمل/,
  /تروي\s*سيرة\s*جبال/,
  /منذ\s*\d+\s*(?:مليون|ملايين|مليار)\s*(?:سنة|عام)/,
  /ملايين\s*السنين|مليون\s*سنة|مليار\s*سنة/,
  /جيولوجي[ةه]?|أحافير|حفريات\s*أثرية|ديناصور|عالم\s*آثار|كوكب\s*خارجي|تلسكوب\s*جيمس\s*ويب|الحياة\s*البرية/,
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
  /\b(missile|ballistic|drone|airstrike|strike|nuclear weapon|uranium|iaea|ceasefire|deterrence|nato|pentagon|centcom|carrier|navy|troops|military|weapons?|arms sale|defense|defence|war|conflict|escalat|coup|sanctions?|sabotage|intelligence|explosives? factory|terror|militia|fleet)\b/i,
  // Systemic central-bank / commodity / trade-war macro shocks (+2)
  /\b(federal reserve|fed rate|ecb|central bank|interest rate|inflation|tariff|tariffs|trade war|imf|world bank|sovereign debt|treasury yield|gold price|bullion|commodity shock|recession|semiconductor export|taiwan strait|south china sea)\b/i,
  // Arabic equivalents (+2)
  /صاروخ|باليستي|مسيرة|مسيرات|غارة|ضربة|نووي|يورانيوم|هدنة|ردع|الناتو|البنتاغون|سنتكوم|عسكري|حرب|تصعيد|دفاع|عقوبات|استخبارات|تخريب|مصنع.{0,15}متفجرات|ميليشيا/,
  /الفيدرالي|المركزي الأوروبي|بنك مركزي|سعر الفائدة|أسعار الفائدة|تضخم|رسوم جمركية|حرب تجارية|صدمات أسعار السلع|الذهب|الدولار|تايوان|أشباه الموصلات/
];

const STRATEGIC_TIER_SUPPORT_PATTERNS = [
  // Major-power capitals/leaders (only +1 alone — must combine with a core/high strategic signal to pass!)
  /\b(trump|white house|washington|state department|beijing|xi jinping|china|moscow|putin|kremlin|russia|ukraine|kyiv|crimea|kerch|european union|brussels|turkey|ankara|sudan|libya|finland|helsinki)\b/i,
  /واشنطن|ترامب|البيت الأبيض|بكين|الصين|موسكو|بوتين|روسيا|أوكرانيا|كييف|الاتحاد الأوروبي|تركيا|السودان|ليبيا|فنلندا|هلسنكي/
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
 * Gulf/Saudi Realist Strategic Relevance Gate (v4.0):
 * Filters non-strategic global & geology/science noise BEFORE Pass 1 using hard reject patterns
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
 * v4.0 Op-Ed & Opinion Question Filter:
 * Excludes opinion columns, analytical essays, and interrogative headlines
 * ("هل ينذر...؟", "رأي:", "تحليل:", "Opinion:", "Why...?") from Top-5 operational hotspots.
 */
const OPED_OPINION_PATTERNS = [
  /^\s*(?:رأي|تحليل|مقال|وجهة\s*نظر|قراءة\s*في|ملف\s*تحليلي|تقدير\s*موقف)\s*[:\-–—]/u,
  /^\s*(?:هل|كيف|لماذا|ماذا\s+لو|متى)\s+/u,
  /[؟?]\s*$/,
  /^\s*(?:opinion|editorial|commentary|analysis|explainer|perspective|column|q&a)\s*[:\-–—|]/i,
  /^\s*(?:why|how|could|would|should|will|is\s+the|are\s+the|what\s+if)\b.{10,}[?]\s*$/i
];

export function isOpEdOrOpinionQuestion(title = "") {
  const clean = String(title || "").trim();
  if (!clean) return false;
  return OPED_OPINION_PATTERNS.some((re) => re.test(clean));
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

function normalizeArabicForGeo(str) {
  return String(str || "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي");
}

/**
 * v4.0 Strict Arabic + English Word-Boundary Matcher:
 * - Replaces naive `.includes()` completely.
 * - Safely supports standard Arabic proclitics (`و، ف، ب، ك، ل، ال، وال، فال، بال، كال، لل`)
 *   ONLY at word start, while enforcing strict left & right Arabic/Unicode letter boundaries.
 * - Eliminates false substring collisions (`تعزيز` != `تعز`, `سيولة` != `سيول`).
 */
export function matchAliasInText(text, alias) {
  const a = String(alias || "").trim();
  if (!a || !text) return false;
  const isLatin = /^[a-z0-9\s\-'.]+$/i.test(a);
  if (isLatin) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegex(a)}(?![a-z0-9])`, "i");
    return re.test(text);
  }

  const normText = normalizeArabicForGeo(text);
  const normAlias = normalizeArabicForGeo(a).replace(/\s+/g, " ").trim();
  if (!normAlias) return false;

  const words = normAlias.split(" ");
  const firstWord = words[0];
  const restPattern = words.length > 1 ? `\\s+${words.slice(1).map(escapeRegex).join("\\s+")}` : "";

  // If alias already starts with "ال" (e.g., "الرياض"), allow only single-letter proclitics (و، ف، ب، ك، ل)
  // and handle "لل" replacing "ال" (e.g. "للرياض"); otherwise allow standard proclitics including "ال".
  let firstPattern;
  if (firstWord.startsWith("ال") && firstWord.length > 3) {
    const stem = escapeRegex(firstWord.slice(2));
    firstPattern = `(?:(?:[وفبكل])?ال|لل)${stem}`;
  } else {
    firstPattern = `(?:(?:و|ف)?(?:ب|ك|ل)?(?:ال)?|(?:و|ف)?لل)?${escapeRegex(firstWord)}`;
  }

  const reAr = new RegExp(
    `(?<![\\u0600-\\u06FF\\p{L}\\p{N}])${firstPattern}${restPattern}(?![\\u0600-\\u06FF\\p{L}\\p{N}])`,
    "u"
  );
  return reAr.test(normText);
}

const IRAQI_CONTEXT_RE =
  /كتائب\s*حزب\s*الله|الحشد\s*الشعبي|العراقية|العراقي|العراق|بغداد|البصرة|أربيل|\bkataib\s+hezbollah\b|\biraq(?:i)?\b|\bbaghdad\b/i;

const NON_GULF_EASTERN_BORDER_RE =
  /(?:فنلندا|روسيا|أوكرانيا|بولندا|الناتو|البلطيق|أوروبا|أوروبية|finland|russia|ukraine|poland|nato|baltic|europe).{0,55}(?:الحدود\s*الشرقية|eastern\s*border)|(?:الحدود\s*الشرقية|eastern\s*border).{0,55}(?:فنلندا|روسيا|أوكرانيا|بولندا|الناتو|البلطيق|أوروبا|finland|russia|ukraine|poland|nato|baltic|europe)/i;

function isAliasContextBlocked(text, entryId, alias) {
  const normAlias = normalizeArabicForGeo(alias).toLowerCase();
  // Block "حزب الله" / "hezbollah" from mapping to Beirut when the text refers to Iraqi Kataib Hezbollah / Iraq
  if (
    entryId === "beirut" &&
    (normAlias === "حزب الله" || normAlias === "hezbollah") &&
    IRAQI_CONTEXT_RE.test(text) &&
    !matchAliasInText(text, "بيروت") &&
    !matchAliasInText(text, "لبنان") &&
    !matchAliasInText(text, "beirut") &&
    !matchAliasInText(text, "lebanon")
  ) {
    return true;
  }
  // Block Dammam if text mentions Finland/Russia/NATO eastern border without explicit Saudi/Dammam mention
  if (
    entryId === "dammam" &&
    NON_GULF_EASTERN_BORDER_RE.test(text) &&
    !matchAliasInText(text, "الدمام") &&
    !matchAliasInText(text, "السعودية") &&
    !matchAliasInText(text, "dammam")
  ) {
    return true;
  }
  return false;
}

function hasLocativeContext(text, alias) {
  const a = String(alias || "").trim();
  if (!a) return false;
  const isLatin = /^[a-z0-9\s\-'.]+$/i.test(a);
  if (isLatin) {
    const re = new RegExp(
      `\\b(?:in|at|near|off|inside|across|over|behind|on|into|toward|towards|strikes?\\s+on|blast\\s+in|attack\\s+in|hits?|intercepted\\s+over|targets?)\\s+(?:the\\s+)?${escapeRegex(a)}(?![a-z0-9])`,
      "i"
    );
    return re.test(text);
  }
  const normText = normalizeArabicForGeo(text);
  const normAlias = normalizeArabicForGeo(a);
  const reAr = new RegExp(
    `(?:في|قرب|قباله|داخل|وسط|جنوب|شمال|شرق|غرب|ضد|علي|نحو|باتجاه|فوق|سماء)\\s+(?:(?:و|ف)?(?:ب|ك|ل)?(?:ال)?)?${escapeRegex(normAlias)}(?![\\u0600-\\u06FF\\p{L}\\p{N}])`,
    "u"
  );
  return reAr.test(normText);
}

function isDiplomaticSubjectLead(text, alias) {
  const a = String(alias || "").trim();
  if (!a) return false;
  const isLatin = /^[a-z0-9\s\-'.]+$/i.test(a);
  if (isLatin) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegex(a)}\\s+(?:says?|suspects?|warns?|claims?|accuses?|urges?|reports?|believes?|alleges?)\\b`, "i");
    return re.test(text);
  }
  const normText = normalizeArabicForGeo(text);
  const normAlias = normalizeArabicForGeo(a);
  const reAr = new RegExp(
    `(?<![\\u0600-\\u06FF\\p{L}\\p{N}])${escapeRegex(normAlias)}\\s+(?:تشتبه|تقول|تحذر|تتهم|تعلن|تدعو|تزعم|تؤكد)`,
    "u"
  );
  return reAr.test(normText);
}

const ORIGIN_CUE_EN_RE = /\b(?:launched|fired|originating|dispatched|sent|coming|strikes?)\s+from\s+/i;
const ORIGIN_CUE_AR_RE = /(?:أطلق(?:ه|ها|ت)?|انطلق(?:ت)?|إطلاق|منطلق(?:ة|ه)?|شُنّت?|قادم(?:ة|ه)?)\s+(?:من|انطلاقاً\s+من)\s+/u;
const IMPACT_CUE_EN_RE = /\b(?:over|on|into|toward|towards|targeting|targets?|targeted|hits?|hitting|struck|strikes?|intercepted\s+(?:over|near|in)|lands?\s+in|explodes?\s+in|blast\s+in)\s+/i;
const IMPACT_CUE_AR_RE = /(?:باتجاه|نحو|فوق|في\s+سماء|يستهدف|تستهدف|استهدف(?:ت)?|استهداف|ضرب(?:ت)?|قصف(?:ت)?|غار(?:ة|ات)\s+(?:على|في)|اعتراض.{0,28}(?:في|فوق|نحو|باتجاه|سماء))\s+/u;
const KINETIC_EVENT_RE =
  /\b(missile|ballistic|drone|airstrike|strike|struck|attack|intercept(?:ed|ion)?|bomb|shell|explosion|blast|rocket|mine|seized|blockade)\b|صاروخ|باليستي|مسير[ةه]|مسيرات|غار[ةه]|ضرب[ةه]|قصف|استهداف|اعتراض|انفجار|لغم/i;

function findMatchedEntriesInText(text) {
  const entries = getGeoEntries();
  const matched = [];
  for (const entry of entries) {
    const aliases = [entry.name_en, entry.name_ar, ...(entry.aliases || [])].filter(Boolean);
    let bestAlias = null;
    let bestScore = -999;
    for (const alias of aliases) {
      if (isAliasContextBlocked(text, entry.id, alias)) continue;
      if (!matchAliasInText(text, alias)) continue;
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
        bestAlias = alias;
      }
    }
    if (bestAlias) {
      matched.push({ entry, alias: bestAlias, score: bestScore });
    }
  }
  return matched.sort((a, b) => b.score - a.score);
}

function hasDirectionalCueBefore(text, alias, cueRe) {
  const normText = normalizeArabicForGeo(text);
  const normAlias = normalizeArabicForGeo(alias);
  const isLatin = /^[a-z0-9\s\-'.]+$/i.test(alias);
  const idx = isLatin
    ? text.toLowerCase().indexOf(alias.toLowerCase())
    : normText.indexOf(normAlias);
  if (idx < 0) return false;
  const windowText = (isLatin ? text : normText).slice(Math.max(0, idx - 50), idx + 2);
  return cueRe.test(windowText);
}

/**
 * v4.0 Impact-First Geolocation:
 * Separates `origin_location` (e.g., Sanaa) from `impact_location` (e.g., Riyadh).
 * Always anchors hotspot coordinates, label, and Gulf priority boost to `impact_location`.
 */
export function extractOriginAndImpactLocations(headlineText) {
  const text = stripMediaOutletNames(headlineText);
  if (!text) return { origin: null, impact: null, isKinetic: false };
  const matches = findMatchedEntriesInText(text);
  if (!matches.length) return { origin: null, impact: null, isKinetic: KINETIC_EVENT_RE.test(text) };

  const isKinetic = KINETIC_EVENT_RE.test(text);
  let origin = null;
  let impact = null;

  if (matches.length >= 2 && isKinetic) {
    for (const m of matches) {
      const isOrigin =
        hasDirectionalCueBefore(text, m.alias, ORIGIN_CUE_EN_RE) ||
        hasDirectionalCueBefore(text, m.alias, ORIGIN_CUE_AR_RE);
      const isImpact =
        hasDirectionalCueBefore(text, m.alias, IMPACT_CUE_EN_RE) ||
        hasDirectionalCueBefore(text, m.alias, IMPACT_CUE_AR_RE);
      if (isImpact && !impact) impact = m.entry;
      else if (isOrigin && !origin) origin = m.entry;
    }

    // Handle Houthi/Yemen actor launching at Gulf/Saudi/Red Sea target even if "from Sanaa" is implicit
    const houthiMentioned = /\b(houthi|houthis)\b|الحوثي|الحوثيون|الحوثيين/i.test(text);
    const gulfTarget = matches.find(
      (m) => m.entry.id !== "sanaa" && GULF_TERRITORY_LOCATION_IDS.has(m.entry.id)
    );
    const sanaaMatch = matches.find((m) => m.entry.id === "sanaa");
    if (houthiMentioned && gulfTarget) {
      impact = impact || gulfTarget.entry;
      if (sanaaMatch && impact.id !== "sanaa") {
        origin = origin || sanaaMatch.entry;
      }
    }

    // Handle Israeli strike hitting Beirut / Gaza / Damascus / Tehran -> anchor to impact city, NOT Tel Aviv
    const israelMentioned = /\b(israel|israeli|idf)\b|إسرائيل|إسرائيلي|الجيش الإسرائيلي/i.test(text);
    const strikeTarget = matches.find(
      (m) => m.entry.id !== "tel-aviv" && m.entry.id !== "jerusalem" && ["beirut", "gaza", "damascus", "tehran", "hodeidah", "sanaa"].includes(m.entry.id)
    );
    if (israelMentioned && strikeTarget && !impact) {
      impact = strikeTarget.entry;
      const tlv = matches.find((m) => m.entry.id === "tel-aviv");
      if (tlv) origin = origin || tlv.entry;
    }

    // Handle Iraqi Kataib Hezbollah attacking Gulf target -> anchor to Gulf target (or Baghdad if no Gulf target)
    if (IRAQI_CONTEXT_RE.test(text) && gulfTarget && !impact) {
      impact = gulfTarget.entry;
      const baghdad = matches.find((m) => m.entry.id === "baghdad");
      if (baghdad) origin = origin || baghdad.entry;
    }
  }

  if (!impact) {
    impact = matches[0].entry;
  }
  if (origin && origin.id === impact.id) {
    origin = null;
  }

  return { origin, impact, isKinetic };
}

/**
 * Find the strongest verified geographic match strictly from headline/entity text,
 * AFTER stripping publishing/media names ("New York Times", "Washington Post", "London-based", etc.)
 * and applying Impact-First Geolocation.
 */
export function inferVerifiedLocationFromHeadline(headlineText) {
  const { impact } = extractOriginAndImpactLocations(headlineText);
  return impact || null;
}

function degDistance(lat1, lng1, lat2, lng2) {
  return Math.hypot((Number(lat1) || 0) - (Number(lat2) || 0), (Number(lng1) || 0) - (Number(lng2) || 0));
}

function toCompactLocation(entry) {
  if (!entry) return null;
  return {
    id: entry.id,
    name_ar: entry.name_ar,
    name_en: entry.name_en,
    lat: entry.lat,
    lng: entry.lng,
    region: entry.region || "global"
  };
}

/**
 * Deterministic GeoGuard validator (v4.0):
 * - Enforces strict word-boundary Arabic/English geolocation (zero substring collisions).
 * - Applies Impact-First Geolocation (separating origin_location vs impact_location).
 * - Flags Op-Eds / opinion questions (`is_opinion: true`) so they never hijack Top-5 operational hotspots.
 * - Auto-corrects coordinate contradictions or excludes unresolvable pins from the map.
 */
export function validateAndCorrectEventGeo(ev) {
  if (!ev) return ev;
  const headline = [
    ev.title || "",
    ev.title_en || "",
    ev.title_ar || "",
    ev.sources?.[0]?.title || ""
  ]
    .filter(Boolean)
    .join(" | ");

  const isOpinion =
    Boolean(ev.is_opinion) ||
    isOpEdOrOpinionQuestion(ev.title || "") ||
    isOpEdOrOpinionQuestion(ev.title_ar || "") ||
    isOpEdOrOpinionQuestion(ev.title_en || "") ||
    isOpEdOrOpinionQuestion(ev.sources?.[0]?.title || "");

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

  const { origin, impact, isKinetic } = extractOriginAndImpactLocations(headline);

  if (impact) {
    const dist = hasValidCoords ? degDistance(lat, lng, impact.lat, impact.lng) : 999;
    const isStrongContradiction =
      !hasValidCoords ||
      dist > 7.5 ||
      (impact.region && ev.region && impact.region !== ev.region && dist > 4.0) ||
      (origin && ev.location_id === origin.id && impact.id !== origin.id) ||
      (impact.id !== ev.location_id && dist > 2.2);

    const effectiveLoc = isStrongContradiction ? impact : {
      id: ev.location_id || impact.id,
      name_ar: ev.location_ar || impact.name_ar,
      name_en: ev.location_en || impact.name_en,
      lat: hasValidCoords ? lat : impact.lat,
      lng: hasValidCoords ? lng : impact.lng,
      region: ev.region || impact.region,
      is_chokepoint: ev.is_chokepoint !== undefined ? Boolean(ev.is_chokepoint) : Boolean(impact.is_chokepoint)
    };

    const impactObj = toCompactLocation(impact);
    const originObj = origin && origin.id !== effectiveLoc.id ? toCompactLocation(origin) : null;
    const displayAr = originObj
      ? `${effectiveLoc.name_ar} (إطلاق من ${originObj.name_ar})`
      : effectiveLoc.name_ar;
    const displayEn = originObj
      ? `${effectiveLoc.name_en} (launched from ${originObj.name_en})`
      : effectiveLoc.name_en;

    const isGulfImpact = GULF_TERRITORY_LOCATION_IDS.has(String(effectiveLoc.id || "").toLowerCase());

    return {
      ...ev,
      location_id: effectiveLoc.id,
      location_ar: effectiveLoc.name_ar,
      location_en: effectiveLoc.name_en,
      location_display_ar: displayAr,
      location_display_en: displayEn,
      origin_location: originObj,
      impact_location: impactObj,
      is_gulf_impact: isGulfImpact,
      is_kinetic: isKinetic,
      is_opinion: isOpinion,
      lat: effectiveLoc.lat,
      lng: effectiveLoc.lng,
      region: effectiveLoc.region || ev.region,
      is_chokepoint: Boolean(effectiveLoc.is_chokepoint),
      chokepoint_id: effectiveLoc.is_chokepoint ? effectiveLoc.id : null,
      geoValidated: true,
      geoCorrected: isStrongContradiction,
      excludeFromMap: false
    };
  }

  // No explicit entity found in headline: keep valid coords if present, else exclude pin from map
  if (!hasValidCoords || ev.location_id === "global") {
    return {
      ...ev,
      is_kinetic: isKinetic,
      is_opinion: isOpinion,
      geoValidated: false,
      geoCorrected: false,
      excludeFromMap: true
    };
  }

  return {
    ...ev,
    location_display_ar: ev.location_display_ar || ev.location_ar || "دولي",
    location_display_en: ev.location_display_en || ev.location_en || "Global",
    is_gulf_impact: GULF_TERRITORY_LOCATION_IDS.has(String(ev.location_id || "").toLowerCase()),
    is_kinetic: isKinetic,
    is_opinion: isOpinion,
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
  return { events: validated, correctedCount, excludedFromMapCount, excludedCount: excludedFromMapCount };
}

