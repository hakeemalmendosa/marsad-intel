import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = join(__dirname, "..");
export const SITE_DIR = join(ROOT_DIR, "site");
export const SITE_DATA_DIR = join(SITE_DIR, "data");
export const ARCHIVE_DIR = join(SITE_DATA_DIR, "archive");
export const REPORTS_DIR = join(SITE_DIR, "reports");

export const LATEST_JSON_PATH = join(SITE_DATA_DIR, "latest.json");
export const LEGACY_MEMORY_JSON_PATH = join(SITE_DATA_DIR, "memory.json");
export const CUMULATIVE_MEMORY_PATH = join(ARCHIVE_DIR, "cumulative-memory.json");
export const CALIBRATION_MEMORY_PATH = join(ARCHIVE_DIR, "calibration-memory.json");
export const SCHEDULE_STATE_PATH = join(ARCHIVE_DIR, "schedule-state.json");
export const ALERTED_FLASHES_PATH = join(ARCHIVE_DIR, "alerted-flashes.json");
export const RUNS_HISTORY_CSV_PATH = join(ARCHIVE_DIR, "runs_history.csv");
export const EVENTS_LEDGER_CSV_PATH = join(ARCHIVE_DIR, "events_ledger.csv");
export const FORECASTS_LEDGER_CSV_PATH = join(ARCHIVE_DIR, "forecasts_ledger.csv");
export const LATEST_CSV_PATH = join(ARCHIVE_DIR, "latest.csv");
export const CUMULATIVE_XLSX_PATH = join(REPORTS_DIR, "marsad-cumulative-intel.xlsx");
export const LEGACY_XLSX_PATH = join(REPORTS_DIR, "marsad-latest-data.xlsx");
export const MAP_PNG_PATH = join(REPORTS_DIR, "marsad-map.png");
export const BRIEF_PDF_PATH = join(REPORTS_DIR, "marsad-latest-brief.pdf");

export const LIVE_SITE_URL = "https://marsad-intel.pages.dev";
export const DRIVE_FOLDER_ID = "1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A";
export const DRIVE_FOLDER_URL =
  process.env.MARSAD_DRIVE_FOLDER_URL ||
  `https://drive.google.com/drive/folders/${DRIVE_FOLDER_ID}`;
export const LIVE_SHEET_URL =
  process.env.MARSAD_LIVE_SHEET_URL ||
  "https://docs.google.com/spreadsheets/d/1A3ZxO2D4jUfYLSWlLkZ796Vz7JSwdL7DGOcZ8LX1_RY/edit";

/**
 * STRICT GEMINI 4-FAMILY ALLOWLIST ONLY.
 * No legacy non-Gen-4 models or retired variants may ever be invoked.
 */
export const GEMINI_4_ALLOWLIST = Object.freeze([
  "gemini-4-carbon",
  "gemini-4-neon",
  "gemini-helium",
  "gemini-4-hydrogen"
]);

export const GEMINI_4_MODEL_SET = new Set(GEMINI_4_ALLOWLIST);

export const PAID_PASS_PLAN = Object.freeze({
  pass1: { model: "gemini-helium", thinkingLevel: "MEDIUM", fallbacks: ["gemini-4-hydrogen"] },
  pass2: { model: "gemini-4-neon", thinkingLevel: "HIGH", fallbacks: ["gemini-helium", "gemini-4-hydrogen"] },
  pass3: { model: "gemini-4-carbon", thinkingLevel: "MEDIUM", fallbacks: ["gemini-helium", "gemini-4-hydrogen"] }
});

export const FREE_PASS_PLAN = Object.freeze({
  pass1: { model: "gemini-helium", thinkingLevel: "MEDIUM", fallbacks: ["gemini-4-hydrogen"] },
  pass2: { model: "gemini-helium", thinkingLevel: "HIGH", fallbacks: ["gemini-4-hydrogen"] },
  pass3: { model: "gemini-helium", thinkingLevel: "XHIGH", fallbacks: ["gemini-4-hydrogen"], fallbackThinkingLevel: "HIGH" }
});

export function isAllowedGemini4Model(modelId) {
  return GEMINI_4_MODEL_SET.has(String(modelId || "").trim());
}

export function assertAllowedGemini4Model(modelId) {
  const clean = String(modelId || "").trim();
  if (!GEMINI_4_MODEL_SET.has(clean)) {
    throw new Error(
      `Disallowed Gemini model "${clean}". Strictly allowed Gen-4 models: ${GEMINI_4_ALLOWLIST.join(", ")}`
    );
  }
  return clean;
}

export const SOURCE_TIERS = Object.freeze(["T1", "T2", "T3"]);
export const FORECAST_STATUSES = Object.freeze([
  "PENDING",
  "VERIFIED",
  "PARTIAL",
  "REFUTED",
  "EXPIRED_UNGRADED"
]);

/**
 * v3.5 Execution Modes:
 * - SCHEDULED_BRIEF: 3 daily KSA strategic briefings (10:00 ص, 03:00 م, 08:00 م = 07:00, 12:00, 17:00 UTC)
 * - WATCHDOG_SILENT: Hourly RSS/GDELT scan with 0 AI calls when no critical flash event triggers
 * - FLASH_CRISIS: Promoted immediately when watchdog confirms a critical Gulf/energy/military event
 */
export const EXECUTION_MODES = Object.freeze({
  SCHEDULED_BRIEF: "SCHEDULED_BRIEF",
  WATCHDOG_SILENT: "WATCHDOG_SILENT",
  FLASH_CRISIS: "FLASH_CRISIS"
});

export const SCHEDULED_KSA_HOURS = Object.freeze([10, 15, 20]);

const RIYADH_PARTS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Riyadh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23"
});

export function getRiyadhParts(isoOrDate) {
  const dt = new Date(isoOrDate || Date.now());
  if (!Number.isFinite(dt.getTime())) return null;
  const parts = {};
  for (const p of RIYADH_PARTS_FMT.formatToParts(dt)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  const h24 = Number(parts.hour) % 24;
  return {
    y: parts.year,
    m: parts.month,
    d: parts.day,
    h24,
    hh24: String(h24).padStart(2, "0"),
    min: parts.minute
  };
}

/**
 * Determine KSA briefing slot metadata for a given UTC/Date timestamp.
 * 07:00 UTC -> 10:00 ص (H10), 12:00 UTC -> 03:00 م (H15), 17:00 UTC -> 08:00 م (H20).
 */
export function getScheduledSlotMeta(isoOrDate = new Date()) {
  const p = getRiyadhParts(isoOrDate);
  if (!p) {
    return {
      ksaDate: "",
      ksaHour: 0,
      slotKey: null,
      isScheduledHour: false,
      labelAr: "قراءة استراتيجية",
      labelEn: "Strategic Briefing"
    };
  }
  const ksaDate = `${p.y}-${p.m}-${p.d}`;
  const h = p.h24;
  const isScheduledHour = SCHEDULED_KSA_HOURS.includes(h);
  let labelAr = "قراءة استراتيجية";
  let labelEn = "Strategic Briefing";
  if (h === 10 || (h >= 6 && h < 13)) {
    labelAr = "قراءة الصباح الاستراتيجية";
    labelEn = "Morning Strategic Brief";
  } else if (h === 15 || (h >= 13 && h < 18)) {
    labelAr = "قراءة العصر الاستراتيجية";
    labelEn = "Afternoon Strategic Brief";
  } else {
    labelAr = "قراءة المساء الاستراتيجية";
    labelEn = "Evening Strategic Brief";
  }
  return {
    ksaDate,
    ksaHour: h,
    slotKey: isScheduledHour ? `${ksaDate}_H${String(h).padStart(2, "0")}` : null,
    isScheduledHour,
    labelAr,
    labelEn
  };
}

/**
 * Format an ISO timestamp in Asia/Riyadh (UTC+3), e.g.:
 * "2026-12-19 02:30 م بتوقيت الرياض"
 */
export function formatKsaDateTime(isoOrDate) {
  const p = getRiyadhParts(isoOrDate);
  if (!p) return "";
  const period = p.h24 < 12 ? "ص" : "م";
  const h12 = String(p.h24 % 12 === 0 ? 12 : p.h24 % 12).padStart(2, "0");
  return `${p.y}-${p.m}-${p.d} ${h12}:${p.min} ${period} بتوقيت الرياض`;
}

/**
 * Compact 24h Riyadh timestamp for badges: "14:30 بتوقيت الرياض"
 */
export function formatKsaShortTime(isoOrDate) {
  const p = getRiyadhParts(isoOrDate);
  if (!p) return "";
  return `${p.hh24}:${p.min} بتوقيت الرياض`;
}

/**
 * Ultra-compact 12h Riyadh time for mobile Telegram source lines: "11:11 ص" / "03:00 م"
 */
export function formatKsaTime12Short(isoOrDate) {
  const p = getRiyadhParts(isoOrDate);
  if (!p) return "";
  const period = p.h24 < 12 ? "ص" : "م";
  const h12 = String(p.h24 % 12 === 0 ? 12 : p.h24 % 12).padStart(2, "0");
  return `${h12}:${p.min} ${period}`;
}

/**
 * ISO-like KSA sortable stamp for CSV/Excel rows: "2026-12-19 14:30 KSA"
 */
export function formatKsaSortable(isoOrDate) {
  const p = getRiyadhParts(isoOrDate);
  if (!p) return "";
  return `${p.y}-${p.m}-${p.d} ${p.hh24}:${p.min} KSA`;
}

export function computeAgeMinutes(publishedAtUtc, nowMs = Date.now()) {
  const ts = new Date(publishedAtUtc || "").getTime();
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.round((nowMs - ts) / 60000));
}

export function getFreshnessTag(ageMinutes) {
  if (ageMinutes === null || ageMinutes === undefined || !Number.isFinite(ageMinutes)) {
    return { code: "unknown", ar: "غير مؤرخ", en: "Undated" };
  }
  if (ageMinutes <= 90) return { code: "breaking", ar: "عاجل", en: "Breaking" };
  if (ageMinutes <= 360) return { code: "fresh", ar: "حديث", en: "Fresh" };
  if (ageMinutes <= 1440) return { code: "today", ar: "اليوم", en: "Today" };
  if (ageMinutes <= 2880) return { code: "recent_48h", ar: "خلال 48س", en: "Within 48h" };
  return { code: "stale", ar: "أرشيفي", en: "Stale" };
}

const TRACKING_PARAM_EXACT = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "ref",
  "ref_src",
  "ref_url",
  "ocid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "taid",
  "s",
  "share",
  "feature",
  "src",
  "source",
  "cmpid",
  "smid",
  "partner",
  "ns_mchannel",
  "ns_campaign",
  "ns_source",
  "ns_linkname",
  "at_medium",
  "at_campaign",
  "at_custom1",
  "at_custom2",
  "at_custom3",
  "at_custom4"
]);

/**
 * Canonicalize an article URL so tracking query parameters, trailing slashes,
 * fragments, and www prefixes never create false-new duplicate fingerprints.
 */
export function canonicalizeUrl(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return "";
  try {
    const parsed = new URL(raw);
    const protocol = "https:";
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const cleanPath = (parsed.pathname || "/")
      .replace(/\/{2,}/g, "/")
      .replace(/\/+$/, "") || "/";

    const keptParams = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      const lowerKey = k.toLowerCase();
      if (lowerKey.startsWith("utm_") || TRACKING_PARAM_EXACT.has(lowerKey)) {
        continue;
      }
      keptParams.push([k, v]);
    }
    keptParams.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const qs = keptParams.length
      ? "?" + keptParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")
      : "";

    return `${protocol}//${host}${cleanPath}${qs}`;
  } catch {
    return raw.split("#")[0].replace(/\/+$/, "").toLowerCase();
  }
}

/**
 * v3.5 Deterministic SHA-256 Event Fingerprint:
 * - PRIMARY: Hashes the canonicalized original sourceUrl so translating/rewording
 *   an Arabic headline across consecutive runs NEVER produces duplicate events.
 * - FALLBACK (only if no valid HTTP(S) URL exists): Hashes normalized title + location + 48h bucket.
 */
export function computeEventFingerprint({
  sourceUrl = "",
  url = "",
  title = "",
  locationId = "",
  publishedAtUtc = ""
} = {}) {
  const canon = canonicalizeUrl(sourceUrl || url);
  if (canon) {
    return createHash("sha256").update(`url:${canon}`).digest("hex").slice(0, 16);
  }

  const normTitle = String(title)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3)
    .slice(0, 8)
    .sort()
    .join("_");

  const dt = new Date(publishedAtUtc || Date.now());
  const dayBucket = Number.isFinite(dt.getTime())
    ? Math.floor(dt.getTime() / (48 * 3600 * 1000))
    : 0;

  const rawKey = `${String(locationId || "global").toLowerCase()}|${dayBucket}|${normTitle}`;
  return createHash("sha256").update(rawKey).digest("hex").slice(0, 16);
}

export function normalizeSourceTier(tier, fallback = "T2") {
  const up = String(tier || "").toUpperCase().trim();
  return SOURCE_TIERS.includes(up) ? up : fallback;
}

const CANONICAL_OUTLET_PATTERNS = Object.freeze([
  { key: "skynewsarabia", re: /(?:skynewsarabia|skynews-(?:ar|en)|sky\s*news\s*arabia|سكاي\s*نيوز\s*عربي[ةه])/i },
  { key: "france24", re: /(?:france24|france\s*24|فرانس\s*24)/i },
  { key: "bbc", re: /(?:bbci\.co\.uk|bbc\.com|bbc\.co\.uk|bbc-world|bbc-ar|\bbbc\b|بي\s*بي\s*سي)/i },
  { key: "arabnews", re: /(?:arabnews|arab\s*news|عرب\s*نيوز)/i },
  { key: "oilprice", re: /(?:oilprice|oil\s*price|أويل\s*برايس|اويل\s*برايس)/i },
  { key: "gcaptain", re: /(?:gcaptain|جي\s*كابتن)/i },
  { key: "cnbc", re: /(?:cnbc|سي\s*إن\s*بي\s*سي|سي\s*ان\s*بي\s*سي)/i },
  { key: "dw", re: /(?:dw\.com|dw-en|\bdw\s*world\b|\bdw\b|دويتشه\s*فيله|دويتشه\s*فيليه)/i },
  { key: "scmp", re: /(?:scmp|south\s*china\s*morning\s*post|ساوث\s*تشاينا\s*مورنينغ)/i },
  { key: "guardian", re: /(?:theguardian|guardian|ذا\s*غارديان|الغارديان)/i },
  { key: "cna", re: /(?:channelnewsasia|cna-asia|channel\s*news\s*asia|\bcna\b|تشانيل\s*نيوز\s*آسيا)/i },
  { key: "aljazeera", re: /(?:aljazeera|al\s*jazeera|الجزيرة)/i },
  { key: "cnn", re: /(?:arabic\.cnn\.com|cnn\.com|cnn-ar|\bcnn\b|سي\s*إن\s*إن|سي\s*ان\s*ان)/i },
  { key: "nikkei", re: /(?:nikkei|نيكي\s*آسيا|نيكي\s*اسيا)/i },
  { key: "arstechnica", re: /(?:arstechnica|ars\s*technica|آرس\s*تكنيكا|ارس\s*تكنيكا)/i },
  { key: "reuters", re: /(?:reuters|رويترز)/i },
  { key: "ap", re: /(?:apnews|associated\s*press|أسوشيتد\s*برس)/i },
  { key: "bloomberg", re: /(?:bloomberg|بلومبرغ|بلومبيرغ)/i },
  { key: "ft", re: /(?:ft\.com|financial\s*times|فايننشال\s*تايمز)/i },
  { key: "nyt", re: /(?:nytimes|new\s*york\s*times|نيويورك\s*تايمز)/i },
  { key: "wsj", re: /(?:wsj\.com|wall\s*street\s*journal|وول\s*ستريت\s*جورنال)/i },
  { key: "gdelt", re: /(?:gdelt|مؤشر\s*gdelt)/i },
  { key: "csis", re: /(?:csis\.org|tt-csis|\bcsis\b)/i },
  { key: "atlanticcouncil", re: /(?:atlanticcouncil|atlantic\s*council|المجلس\s*الأطلسي)/i },
  { key: "warontherocks", re: /(?:warontherocks|war\s*on\s*the\s*rocks|وار\s*أون\s*ذا\s*روكس)/i },
  { key: "rand", re: /(?:rand\.org|tt-rand|rand\s*corporation|مؤسسة\s*راند)/i },
  { key: "ecfr", re: /(?:ecfr\.eu|tt-ecfr|\becfr\b|المجلس\s*الأوروبي\s*للعلاقات)/i },
  { key: "crisisgroup", re: /(?:crisisgroup|crisis\s*group|مجموعة\s*الأزمات)/i },
  { key: "stimson", re: /(?:stimson\.org|tt-stimson|stimson|ستيمسون)/i },
  { key: "lowy", re: /(?:lowyinstitute|tt-lowy|lowy|معهد\s*لوي)/i },
  { key: "arabcenterdc", re: /(?:arabcenterdc|arab\s*center\s*washington|المركز\s*العربي\s*واشنطن)/i },
  { key: "gulfif", re: /(?:gulfif|gulf\s*international\s*forum|منتدى\s*الخليج)/i },
  { key: "sanaacenter", re: /(?:sanaacenter|sana'?a\s*center|مركز\s*صنعاء)/i },
  { key: "dawnmena", re: /(?:dawnmena|dawn\s*mena|دون\s*لدراسات)/i },
  { key: "arabreform", re: /(?:arab-reform|arab\s*reform|مبادرة\s*الإصلاح\s*العربي)/i }
]);

function matchKnownOutletKey(text = "") {
  const raw = String(text || "").trim();
  if (!raw) return "";
  for (const { key, re } of CANONICAL_OUTLET_PATTERNS) {
    if (re.test(raw)) return key;
  }
  return "";
}

/**
 * v3.5.1 Source Canonicalization:
 * Maps every English/Arabic outlet alias, feed source_id, source object, and source URL domain
 * to ONE canonical outlet ID (e.g., "Sky News Arabia" & "سكاي نيوز عربية" -> "skynewsarabia")
 * so the same outlet is NEVER double-counted as 2 independent corroborating sources.
 */
export function canonicalSourceKey(nameOrUrlOrObj = "") {
  if (nameOrUrlOrObj && typeof nameOrUrlOrObj === "object") {
    const candidates = [
      nameOrUrlOrObj.source_en,
      nameOrUrlOrObj.source_ar,
      nameOrUrlOrObj.name,
      nameOrUrlOrObj.url,
      nameOrUrlOrObj.source_id
    ].filter(Boolean);
    for (const c of candidates) {
      const known = matchKnownOutletKey(c);
      if (known) return known;
    }
    for (const c of candidates) {
      const resolved = canonicalSourceKey(c);
      if (resolved) return resolved;
    }
    return "";
  }

  const raw = String(nameOrUrlOrObj || "").trim();
  if (!raw) return "";

  const known = matchKnownOutletKey(raw);
  if (known) return known;

  // Fallback for URLs: extract base domain label (e.g. "https://www.middleeasteye.net/..." -> "middleeasteye")
  if (/^https?:\/\//i.test(raw)) {
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^(?:www|m|feeds|rss|arabic|en|english|search)\./, "");
      const hostKnown = matchKnownOutletKey(host);
      if (hostKnown) return hostKnown;
      const parts = host.split(".").filter(Boolean);
      if (parts.length >= 2) {
        return parts[parts.length - 2].replace(/[^a-z0-9]/g, "");
      }
      return host.replace(/[^a-z0-9]/g, "");
    } catch {
      // fall through
    }
  }

  return raw
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
}

/**
 * Deduplicate an array of source objects or source names strictly by canonicalSourceKey.
 * Returns { sources: string[], keys: Set<string>, count: number }.
 */
export function deduplicateCorroboratedSources(items = []) {
  const seenKeys = new Map();
  for (const item of items || []) {
    if (!item) continue;
    let label = "";
    let key = "";
    if (typeof item === "string") {
      label = item.trim();
      key = canonicalSourceKey(label);
    } else if (typeof item === "object") {
      label = String(item.source_en || item.source_ar || item.name || item.source_id || "").trim();
      key = canonicalSourceKey(item);
    }
    if (!key) continue;
    if (!seenKeys.has(key)) {
      seenKeys.set(key, label || key);
    } else {
      const existing = seenKeys.get(key);
      if (existing === key && label) {
        seenKeys.set(key, label);
      }
    }
  }
  const deduped = [...seenKeys.values()];
  return {
    sources: deduped,
    keys: new Set(seenKeys.keys()),
    count: deduped.length
  };
}

/**
 * Shared VerifiedEvent contract (v3.5.1) with canonical URL fingerprinting, canonical source dedupe & GeoGuard status.
 */
export function createVerifiedEvent(raw = {}, nowMs = Date.now()) {
  const publishedAtUtc = raw.publishedAtUtc || raw.published_at || new Date(nowMs).toISOString();
  const ingestedAtUtc = raw.ingestedAtUtc || new Date(nowMs).toISOString();
  const ageMinutes =
    raw.ageMinutes !== undefined ? raw.ageMinutes : computeAgeMinutes(publishedAtUtc, nowMs);
  const freshness = raw.freshness || getFreshnessTag(ageMinutes);
  const sources = Array.isArray(raw.sources) ? raw.sources : [];
  const primarySrc = sources[0] || {};
  const rawCorroborated = Array.isArray(raw.corroboratedSources) && raw.corroboratedSources.length
    ? raw.corroboratedSources
    : sources;
  const dedupedCorr = deduplicateCorroboratedSources(rawCorroborated);
  const corroboratedSources = dedupedCorr.sources;
  const corroborationCount =
    dedupedCorr.count > 0
      ? Math.max(1, dedupedCorr.count)
      : Math.max(1, Number(raw.corroborationCount ?? raw.source_count ?? 1));
  const sourceTier = normalizeSourceTier(
    raw.sourceTier || primarySrc.sourceTier || primarySrc.source_tier,
    "T2"
  );
  const sourceUrl = String(raw.sourceUrl || primarySrc.url || "").trim();
  const canonicalUrl = canonicalizeUrl(raw.canonicalUrl || sourceUrl);
  const sourceName = String(
    raw.sourceName || primarySrc.source_ar || primarySrc.source_en || "مصدر دولي"
  ).trim();
  const titleAr = String(raw.title_ar || raw.title || "").trim();
  const titleEn = String(raw.title_en || raw.title || "").trim();
  const summaryAr = String(raw.summary_ar || raw.summary || "").trim();
  const summaryEn = String(raw.summary_en || raw.summary || "").trim();
  const locationId = String(raw.location_id || "global").trim();
  const fingerprint =
    canonicalUrl
      ? computeEventFingerprint({ sourceUrl: canonicalUrl })
      : raw.fingerprint ||
        computeEventFingerprint({
          sourceUrl,
          title: titleEn || titleAr,
          locationId,
          publishedAtUtc
        });
  const eventId = String(raw.eventId || raw.id || `evt-${fingerprint.slice(0, 8)}`);

  return {
    // v3.5 canonical VerifiedEvent contract
    eventId,
    fingerprint,
    canonicalUrl,
    title: titleAr || titleEn,
    summary: summaryAr || summaryEn,
    region: String(raw.region || "global"),
    lat: Number(raw.lat) || 0,
    lng: Number(raw.lng) || 0,
    geoValidated: raw.geoValidated !== undefined ? Boolean(raw.geoValidated) : true,
    excludeFromMap: Boolean(raw.excludeFromMap),
    sourceName,
    sourceTier,
    sourceUrl,
    publishedAtUtc,
    publishedAtKsa: raw.publishedAtKsa || formatKsaDateTime(publishedAtUtc),
    publishedTimeKsaShort: raw.publishedTimeKsaShort || formatKsaShortTime(publishedAtUtc),
    ingestedAtKsa: raw.ingestedAtKsa || formatKsaDateTime(ingestedAtUtc),
    ageMinutes,
    freshness,
    corroborationCount,
    corroboratedSources,
    isNewSinceLastRun: raw.isNewSinceLastRun !== undefined ? Boolean(raw.isNewSinceLastRun) : true,
    deltaStatus: raw.deltaStatus || (raw.isNewSinceLastRun === false ? "updateToExisting" : "new"),
    severity: Math.max(1, Math.min(5, Math.round(Number(raw.severity) || 2))),
    urlVerified: raw.urlVerified !== undefined ? Boolean(raw.urlVerified) : Boolean(sourceUrl),

    // Backward-compatible dashboard & report keys
    id: eventId,
    published_at: publishedAtUtc,
    title_ar: titleAr,
    title_en: titleEn,
    summary_ar: summaryAr,
    summary_en: summaryEn,
    category: String(raw.category || "geopolitics"),
    location_id: locationId,
    location_ar: String(raw.location_ar || "دولي"),
    location_en: String(raw.location_en || "Global"),
    is_chokepoint: Boolean(raw.is_chokepoint),
    chokepoint_id: raw.chokepoint_id || null,
    source_count: corroborationCount,
    perspectives: Array.isArray(raw.perspectives) ? raw.perspectives : [],
    impact_tags: Array.isArray(raw.impact_tags) ? raw.impact_tags : [],
    connected_event_ids: Array.isArray(raw.connected_event_ids) ? raw.connected_event_ids : [],
    ai_enriched: Boolean(raw.ai_enriched),
    lenses_micro: raw.lenses_micro || null,
    framing: raw.framing || { consensus_ar: "", consensus_en: "", perspectives: [] },
    sources
  };
}

/**
 * Shared RunSnapshot contract (v3.5) with MA7 moving averages, runMode, and scoreStatus.
 */
export function createRunSnapshot(raw = {}) {
  const tsUtc = raw.timestampUtc || new Date().toISOString();
  const tsKsa = raw.timestampKsa || formatKsaDateTime(tsUtc);
  const runId =
    raw.runId ||
    `run-${tsUtc.replace(/[-:T]/g, "").slice(0, 12)}`;
  const globalTension = Math.max(0, Math.min(100, Math.round(Number(raw.globalTension) || 50)));
  const gulfTension = Math.max(
    0,
    Math.min(100, Math.round(Number(raw.gulfTension ?? globalTension) || 50))
  );
  const tensionDelta = Math.round(Number(raw.tensionDelta) || 0);
  const ma7Global = Math.max(
    0,
    Math.min(100, Math.round(Number(raw.ma7Global ?? globalTension) || globalTension))
  );
  const ma7Gulf = Math.max(
    0,
    Math.min(100, Math.round(Number(raw.ma7Gulf ?? gulfTension) || gulfTension))
  );

  return {
    runId,
    timestampUtc: tsUtc,
    timestampKsa: tsKsa,
    timestampKsaSortable: raw.timestampKsaSortable || formatKsaSortable(tsUtc),
    runMode: String(raw.runMode || EXECUTION_MODES.SCHEDULED_BRIEF),
    slotKey: raw.slotKey || null,
    scoreStatus: String(raw.scoreStatus || "live_anchored"),
    globalTension,
    gulfTension,
    ma7Global,
    ma7Gulf,
    tensionDelta,
    modelsUsed: Array.isArray(raw.modelsUsed) ? [...new Set(raw.modelsUsed.filter(Boolean))] : [],
    passModels: raw.passModels || { pass1: null, pass2: null, pass3: null },
    passLatencies: raw.passLatencies || { pass1Ms: 0, pass2Ms: 0, pass3Ms: 0 },
    apiTierMode: raw.apiTierMode || "free_gen4",
    verifiedCount: Math.max(0, Number(raw.verifiedCount) || 0),
    rejectedUrlsCount: Math.max(0, Number(raw.rejectedUrlsCount) || 0),
    droppedStaleCount: Math.max(0, Number(raw.droppedStaleCount) || 0),
    newEventsCount: Math.max(0, Number(raw.newEventsCount) || 0),
    topHotspots: Array.isArray(raw.topHotspots) ? raw.topHotspots.slice(0, 5) : [],
    executiveSummaryAr: String(raw.executiveSummaryAr || "").slice(0, 320),
    deltaSummaryAr: String(raw.deltaSummaryAr || "").slice(0, 320)
  };
}

/**
 * Shared ForecastRecord contract (v3.5) supporting falsificationCondition & EXPIRED_UNGRADED.
 */
export function createForecastRecord(raw = {}) {
  const createdAtUtc = raw.createdAtUtc || new Date().toISOString();
  const claim = String(raw.claim || raw.ar || "").trim();
  const claimHash = createHash("sha256").update(claim || "empty").digest("hex").slice(0, 8);
  const statusUp = String(raw.status || "PENDING").toUpperCase().trim();
  const status = FORECAST_STATUSES.includes(statusUp) ? statusUp : "PENDING";

  return {
    forecastId: String(raw.forecastId || `fc-${createdAtUtc.slice(0, 10).replace(/-/g, "")}-${claimHash}`),
    createdAtUtc,
    createdAtKsa: raw.createdAtKsa || formatKsaDateTime(createdAtUtc),
    horizonHours: Math.max(6, Math.min(336, Math.round(Number(raw.horizonHours) || 48))),
    actor: String(raw.actor || "").trim(),
    claim,
    claim_en: String(raw.claim_en || raw.en || "").trim(),
    falsificationCondition: String(raw.falsificationCondition || raw.falsification_condition || "").trim(),
    region: String(raw.region || "mena"),
    confidence: Math.max(0, Math.min(100, Math.round(Number(raw.confidence) || 70))),
    status,
    evidenceUrl: /^https?:\/\//i.test(raw.evidenceUrl || "") ? raw.evidenceUrl : "",
    gradedAtKsa: raw.gradedAtKsa || (status === "PENDING" ? "" : formatKsaDateTime(new Date()))
  };
}

/**
 * v3.5 CalibrationLesson contract stored in site/data/archive/calibration-memory.json.
 */
export function createCalibrationLesson(raw = {}) {
  const createdAtUtc = raw.createdAtUtc || new Date().toISOString();
  const forecastId = String(raw.forecastId || raw.forecast_id || "").trim();
  const ruleForFutureRuns = String(raw.ruleForFutureRuns || raw.rule_for_future_runs || raw.rule || "").trim();
  const hash = createHash("sha256")
    .update(`${forecastId}|${ruleForFutureRuns || raw.biasPattern || ""}`)
    .digest("hex")
    .slice(0, 8);
  const outcomeUp = String(raw.outcome || "PARTIAL").toUpperCase().trim();
  const outcome = FORECAST_STATUSES.includes(outcomeUp) ? outcomeUp : "PARTIAL";

  return {
    lessonId: String(raw.lessonId || `lsn-${createdAtUtc.slice(0, 10).replace(/-/g, "")}-${hash}`),
    createdAtUtc,
    createdAtKsa: raw.createdAtKsa || formatKsaDateTime(createdAtUtc),
    forecastId,
    outcome,
    biasPattern: String(raw.biasPattern || raw.bias_pattern || "تقدير عام يحتاج معايرة").trim(),
    ruleForFutureRuns: ruleForFutureRuns || "تقييد التوقعات بمؤشرات قابلة للتحقق المباشر وربطها بمصدر موثق."
  };
}
