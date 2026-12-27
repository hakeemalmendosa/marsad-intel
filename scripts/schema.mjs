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
 * v4.0 Free-Tier First & Model-Agnostic Gemini Configuration:
 * - Defaults: Primary `gemini-4-hydrogen`, Fallback `gemini-3.8-flash` (both AI Studio Free Tier).
 * - Fully overridable via `GEMINI_PRIMARY_MODEL` and `GEMINI_FALLBACK_MODEL` env vars so
 *   upgrading to `gemini-4-neon` or `gemini-4-carbon` requires zero code changes.
 * - Retired models (`gemini-4-argon`) are strictly blocked.
 */
export const RETIRED_GEMINI_MODELS = new Set(["gemini-4-argon"]);

export const DEFAULT_PRIMARY_MODEL =
  String(process.env.GEMINI_PRIMARY_MODEL || "").trim() || "gemini-4-hydrogen";
export const DEFAULT_FALLBACK_MODEL =
  String(process.env.GEMINI_FALLBACK_MODEL || "").trim() || "gemini-3.8-flash";

export const GEMINI_4_ALLOWLIST = Object.freeze([
  "gemini-4-carbon",
  "gemini-4-neon",
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-3.8-flash"
]);

export const GEMINI_4_MODEL_SET = new Set(GEMINI_4_ALLOWLIST);

export function isValidGeminiModel(modelId) {
  const clean = String(modelId || "").trim();
  if (!clean) return false;
  if (RETIRED_GEMINI_MODELS.has(clean.toLowerCase())) return false;
  return /^gemini-[a-z0-9][a-z0-9._-]{1,60}$/i.test(clean);
}

export function assertValidGeminiModel(modelId) {
  const clean = String(modelId || "").trim();
  if (!isValidGeminiModel(clean)) {
    throw new Error(
      `Invalid or retired Gemini model "${clean}". Retired models (${[...RETIRED_GEMINI_MODELS].join(", ")}) are blocked.`
    );
  }
  return clean;
}

export function getConfiguredModelChain({
  primaryModel = process.env.GEMINI_PRIMARY_MODEL || "gemini-4-hydrogen",
  fallbackModel = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash"
} = {}) {
  const seen = new Set();
  const chain = [];
  for (const raw of [primaryModel, fallbackModel, "gemini-4-hydrogen", "gemini-3.8-flash"]) {
    const clean = String(raw || "").trim();
    if (!clean || seen.has(clean) || !isValidGeminiModel(clean)) continue;
    seen.add(clean);
    chain.push(clean);
    if (chain.length >= 2 && (raw === fallbackModel || seen.size >= 2)) {
      // Preserve explicit [primary, fallback] 2-model chain when both are valid
      if (chain[0] === String(primaryModel || "").trim() && chain[1] === String(fallbackModel || "").trim()) {
        break;
      }
    }
  }
  return chain.length ? chain : ["gemini-4-hydrogen", "gemini-3.8-flash"];
}

export const PAID_PASS_PLAN = Object.freeze({
  pass1: { model: "gemini-4-hydrogen", thinkingLevel: "MEDIUM", fallbacks: ["gemini-3.8-flash"] },
  pass2: { model: "gemini-4-neon", thinkingLevel: "HIGH", fallbacks: ["gemini-4-hydrogen", "gemini-3.8-flash"] },
  pass3: { model: "gemini-4-carbon", thinkingLevel: "MEDIUM", fallbacks: ["gemini-4-hydrogen", "gemini-3.8-flash"] }
});

export const FREE_PASS_PLAN = Object.freeze({
  pass1: { model: "gemini-4-hydrogen", thinkingLevel: "MEDIUM", fallbacks: ["gemini-3.8-flash"] },
  pass2: { model: "gemini-4-hydrogen", thinkingLevel: "HIGH", fallbacks: ["gemini-3.8-flash"] },
  pass3: { model: "gemini-4-hydrogen", thinkingLevel: "MEDIUM", fallbacks: ["gemini-3.8-flash"], fallbackThinkingLevel: "LOW" }
});

export function isAllowedGemini4Model(modelId) {
  return isValidGeminiModel(modelId);
}

export function assertAllowedGemini4Model(modelId) {
  return assertValidGeminiModel(modelId);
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
 * v4.0 Execution Modes:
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
 * Includes early-fire (15 min before) & cron-delay catch-up window (up to +1h59m)
 * while schedule-state.json guarantees each slot runs at most once per KSA date.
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
  const m = Number(p.min) || 0;

  let matchedSlotHour = null;
  if (h === 10 || h === 11 || (h === 9 && m >= 45)) {
    matchedSlotHour = 10;
  } else if (h === 15 || h === 16 || (h === 14 && m >= 45)) {
    matchedSlotHour = 15;
  } else if (h === 20 || h === 21 || (h === 19 && m >= 45)) {
    matchedSlotHour = 20;
  }

  const isScheduledHour = matchedSlotHour !== null;
  let labelAr = "قراءة استراتيجية";
  let labelEn = "Strategic Briefing";
  if (matchedSlotHour === 10 || (h >= 6 && h < 13)) {
    labelAr = "قراءة الصباح الاستراتيجية";
    labelEn = "Morning Strategic Brief";
  } else if (matchedSlotHour === 15 || (h >= 13 && h < 18)) {
    labelAr = "قراءة العصر الاستراتيجية";
    labelEn = "Afternoon Strategic Brief";
  } else {
    labelAr = "قراءة المساء الاستراتيجية";
    labelEn = "Evening Strategic Brief";
  }
  return {
    ksaDate,
    ksaHour: h,
    slotKey: isScheduledHour ? `${ksaDate}_H${String(matchedSlotHour).padStart(2, "0")}` : null,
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

    // v4.0 Impact-First Geolocation & Editorial Classification
    origin_location: raw.origin_location || null,
    impact_location: raw.impact_location || null,
    location_display_ar: String(raw.location_display_ar || raw.location_ar || "دولي"),
    location_display_en: String(raw.location_display_en || raw.location_en || "Global"),
    is_gulf_impact: Boolean(raw.is_gulf_impact),
    is_kinetic: Boolean(raw.is_kinetic),
    is_opinion: Boolean(raw.is_opinion),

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
 * Shared RunSnapshot contract (v4.0) with MA7 moving averages, runMode, and scoreStatus.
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
    scoreStatus: String(raw.scoreStatus || "deterministic_v4"),
    globalTension,
    gulfTension,
    ma7Global,
    ma7Gulf,
    tensionDelta,
    modelsUsed: Array.isArray(raw.modelsUsed) ? [...new Set(raw.modelsUsed.filter(Boolean))] : [],
    passModels: raw.passModels || { pass1: null, pass2: null, pass3: null },
    passLatencies: raw.passLatencies || { pass1Ms: 0, pass2Ms: 0, pass3Ms: 0 },
    apiTierMode: raw.apiTierMode || "free_v4",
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
 * Shared ForecastRecord contract (v4.0) supporting falsificationCondition & EXPIRED_UNGRADED.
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
    confidence: Math.max(0, Math.min(100, Math.round(Number(raw.confidence) || 65))),
    status,
    evidenceUrl: /^https?:\/\//i.test(raw.evidenceUrl || "") ? raw.evidenceUrl : "",
    gradedAtKsa: raw.gradedAtKsa || (status === "PENDING" ? "" : formatKsaDateTime(new Date()))
  };
}

/**
 * v4.0 CalibrationLesson contract stored in site/data/archive/calibration-memory.json.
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

// ============================================================================
// v4.0 ARABIC GRAMMAR, BIDI ISOLATION, SMART TRIMMING & TITLE GATES
// ============================================================================

/**
 * Proper Arabic grammatical pluralization:
 * - 1 -> "حدث واحد"
 * - 2 -> "حدثان"
 * - 3..10 -> "5 أحداث"
 * - 11+ (mod 100 in 11..99) -> "34 حدثاً"
 * - 100, 200, etc. (mod 100 in 0..2 or 100+) -> "100 حدث"
 */
export function formatArabicCount(
  n,
  forms = {
    zero: "لا أحداث",
    one: "حدث واحد",
    two: "حدثان",
    few: "أحداث",
    many: "حدثاً",
    other: "حدث"
  }
) {
  const num = Math.max(0, Math.round(Number(n) || 0));
  if (num === 0) return forms.zero || `0 ${forms.few || "أحداث"}`;
  if (num === 1) return forms.one || "حدث واحد";
  if (num === 2) return forms.two || "حدثان";
  const mod100 = num % 100;
  if (mod100 >= 3 && mod100 <= 10) return `${num} ${forms.few || "أحداث"}`;
  if (mod100 >= 11 && mod100 <= 99) return `${num} ${forms.many || "حدثاً"}`;
  return `${num} ${forms.other || forms.many || "حدث"}`;
}

/**
 * Wrap mixed RTL/numeric parenthesized fragments in Unicode Right-to-Left Isolate
 * (RLI U+2067 ... PDI U+2069) so Telegram & mobile clients never flip parentheses.
 */
export function wrapRtlBidi(text) {
  const s = String(text ?? "");
  if (!s) return "";
  return `\u2067${s}\u2069`;
}

function balanceDelimiters(str) {
  let out = String(str || "").trim();
  // Remove trailing dangling open brackets/quotes left right before end
  out = out.replace(/[(\[«"']+$/g, "").trimEnd();

  const openParens = (out.match(/\(/g) || []).length;
  const closeParens = (out.match(/\)/g) || []).length;
  if (openParens > closeParens) {
    // Prefer closing the unbalanced parenthesis cleanly, or drop dangling tail if tiny
    const lastOpen = out.lastIndexOf("(");
    const tailAfterOpen = out.slice(lastOpen + 1).trim();
    if (tailAfterOpen.length < 3) {
      out = out.slice(0, lastOpen).trimEnd();
    } else {
      out += ")".repeat(openParens - closeParens);
    }
  } else if (closeParens > openParens) {
    // Strip unmatched trailing ')'
    let excess = closeParens - openParens;
    while (excess > 0 && out.endsWith(")")) {
      out = out.slice(0, -1).trimEnd();
      excess -= 1;
    }
  }

  const openGuil = (out.match(/«/g) || []).length;
  const closeGuil = (out.match(/»/g) || []).length;
  if (openGuil > closeGuil) {
    out += "»".repeat(openGuil - closeGuil);
  }
  return out;
}

/**
 * Defensive sentence/word-boundary trimmer (v4.0):
 * - NEVER slices inside a word (eliminates Arabic mid-word cuts like `رئ...` or `علا...`).
 * - Prefers complete sentence boundaries `[.!؟]` when >= 55% of budget fits cleanly.
 * - Auto-balances any open parentheses `(...)` or guillemets `«...»`.
 */
export function smartSentenceTrim(text, maxChars = 140) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const limit = Math.max(12, Math.round(Number(maxChars) || 140));
  if (clean.length <= limit) {
    return balanceDelimiters(clean);
  }

  // 1. Try fitting 1 or more complete sentences within limit
  const sentences = clean.split(/(?<=[.!؟])\s+/).filter(Boolean);
  let built = "";
  for (const s of sentences) {
    const candidate = built ? `${built} ${s}` : s;
    if (candidate.length <= limit) {
      built = candidate;
    } else {
      break;
    }
  }
  if (built && built.length >= Math.floor(limit * 0.5)) {
    return balanceDelimiters(built);
  }

  // 2. Trim strictly at word boundary <= (limit - 1) so no word is ever sliced mid-character
  const hardCut = clean.slice(0, limit - 1);
  const lastSpace = hardCut.lastIndexOf(" ");
  let trimmed = lastSpace >= Math.floor(limit * 0.35) ? hardCut.slice(0, lastSpace) : hardCut;
  trimmed = trimmed.replace(/[،,:;\-–—/\\|]+$/g, "").trimEnd();
  // Remove hanging 1-2 char Arabic conjunctions/prepositions at tail (و، في، من، على، عن، إلى)
  trimmed = trimmed.replace(/\s+(?:و|في|من|على|عن|إلى|الى|مع|بين|بعد|قبل|ضد|نحو|حول|عبر|عند|بـ|لـ)$/u, "").trimEnd();
  trimmed = balanceDelimiters(trimmed);

  // If balancing added a closing paren pushing over limit, step back one word
  while (trimmed.length > limit - 1 && trimmed.includes(" ")) {
    const sp = trimmed.lastIndexOf(" ");
    if (sp < Math.floor(limit * 0.3)) break;
    trimmed = balanceDelimiters(trimmed.slice(0, sp).replace(/[،,:;\-–—/\\|]+$/g, "").trimEnd());
  }

  if (/[.!؟]$/.test(trimmed)) return trimmed;
  return `${trimmed}…`;
}

const STANDARD_LATIN_ACRONYMS_RE =
  /\b(?:T[123]|S[1-5]|NATO|US|USA|UK|UN|EU|OPEC\+?|LNG|LPG|WTI|IMF|ECB|GDP|CPI|AI|IRGC|GCC|IDF|CENTCOM|IAEA|BRICS|WTO|USD|EUR|SAR|AED|KSA|UAE|G7|G20|CEO|FPSO|VLCC|GPS|LNG|F-?16|F-?35|B-?2|Su-?\d+|S-?\d+|MA7|v\d+(?:\.\d+)*)\b/g;

export function computeLatinRatio(text) {
  const raw = String(text || "").replace(STANDARD_LATIN_ACRONYMS_RE, " ");
  const latinChars = (raw.match(/[A-Za-z]/g) || []).length;
  const arabicChars = (raw.match(/[\u0600-\u06FF]/g) || []).length;
  const total = latinChars + arabicChars;
  if (total === 0) return 0;
  return latinChars / total;
}

/**
 * Returns true if > 20% of non-acronym letters in an Arabic title/summary are Latin.
 */
export function isLatinDominantTitle(text, threshold = 0.2) {
  return computeLatinRatio(text) > threshold;
}

/**
 * Strip redundant city/country prefixes (e.g., "تل أبيب: ...", "هافانا — ...", "[الرياض] ...")
 * because the location header is already rendered above the title.
 */
export function stripRedundantCityPrefix(title, locationAr = "", locationEn = "") {
  let out = String(title || "").trim();
  if (!out) return "";
  // Strip bracketed prefixes [Location]
  out = out.replace(/^\s*\[[^\]]{1,40}\]\s*[:\-–—]?\s*/, "").trim();

  const candidates = [locationAr, locationEn]
    .filter(Boolean)
    .map((s) => String(s).trim().replace(/\s*\(.*?\)\s*$/, "").trim())
    .filter((s) => s.length >= 2);

  for (const loc of candidates) {
    const escaped = loc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^\\s*${escaped}\\s*[:\\-–—|]\\s*`, "i");
    if (re.test(out)) {
      out = out.replace(re, "").trim();
    }
  }

  // Also strip generic leading "<CityName>: " pattern for short 1-3 word city prefixes
  const genericCityPrefixRe =
    /^(?:الرياض|جدة|الدمام|جازان|بقيق|أبوظبي|دبي|الدوحة|الكويت|المنامة|مسقط|بيروت|تل أبيب|القدس|غزة|طهران|بغداد|دمشق|صنعاء|عدن|الحديدة|عمّان|عمان|القاهرة|واشنطن|نيويورك|لندن|باريس|برلين|بروكسل|موسكو|كييف|بكين|شنغهاي|تايبيه|طوكيو|سيول|هافانا|كراكاس|بلغراد|جنيف|مضيق هرمز|باب المندب|البحر الأحمر|قناة السويس)\s*[:\-–—]\s*/;
  out = out.replace(genericCityPrefixRe, "").trim();
  return out;
}

// ============================================================================
// v4.0 DETERMINISTIC SINGLE SOURCE OF TRUTH & ANTI-SATURATION SCORING
// ============================================================================

export const GULF_TERRITORY_LOCATION_IDS = new Set([
  "riyadh",
  "jeddah",
  "dammam",
  "dhahran",
  "jazan",
  "abqaiq",
  "neom",
  "dubai",
  "abu-dhabi",
  "fujairah",
  "doha",
  "kuwait",
  "manama",
  "muscat",
  "hormuz",
  "bab-el-mandeb"
]);

const GULF_WIDER_REGION_IDS = new Set([
  ...GULF_TERRITORY_LOCATION_IDS,
  "tehran",
  "isfahan",
  "bandar-abbas",
  "suez",
  "red-sea",
  "aden",
  "sanaa",
  "hodeidah",
  "taiz",
  "baghdad",
  "erbil",
  "beirut",
  "tel-aviv",
  "jerusalem",
  "gaza",
  "damascus",
  "amman",
  "cairo"
]);

const DIRECT_KINETIC_SIGNAL_RE =
  /\b(missile|ballistic|drone|airstrike|strike|struck|attack|attacked|intercept(?:ed|ion)?|bomb(?:ed|ing)?|shell(?:ed|ing)?|explosion|blast|mine|seized|hijacked|blockade|sunk|ablaze|warship|rocket)\b|صاروخ|باليستي|مسير[ةه]|مسيرات|غار[ةه]|ضرب[ةه]|قصف|استهداف|اعتراض|انفجار|لغم|ألغام|حصار|إغلاق مضيق|احتجاز ناقل|اشتعال ناقل/i;

const GULF_INFRA_SIGNAL_RE =
  /\b(aramco|abqaiq|ras tanura|fujairah|yanbu|shaybah|oil facility|refinery|oil terminal|pipeline|tanker|hormuz|bab[\s-]*el[\s-]*mandeb|bab[\s-]*al[\s-]*mandab|saudi|riyadh|jeddah|jazan|dammam|uae|abu dhabi|dubai|qatar|doha|kuwait|bahrain|oman)\b|أرامكو|ارامكو|بقيق|رأس تنورة|الفجيرة|ينبع|مصفاة|منشآت نفطية|منشأة نفطية|ناقل[ةه]|ناقلات|هرمز|باب المندب|السعودية|الرياض|جدة|جازان|الدمام|الإمارات|أبوظبي|دبي|قطر|الدوحة|الكويت|البحرين|عمان/i;

/**
 * Returns true ONLY if an event is a verified direct kinetic/security incident
 * impacting Gulf territory (KSA/UAE/Qatar/Kuwait/Bahrain/Oman), critical energy
 * infrastructure, or Strait of Hormuz / Bab el-Mandeb shipping.
 */
export function isVerifiedGulfKineticEvent(ev) {
  if (!ev || ev.is_opinion) return false;
  const sev = Number(ev.severity) || 1;
  if (sev < 4) return false;
  const corr = Math.max(1, Number(ev.corroborationCount ?? ev.source_count ?? 1));
  const tier = normalizeSourceTier(ev.sourceTier || ev.source_tier, "T2");
  const isVerifiedSource = corr >= 2 || tier === "T1" || sev >= 5;
  if (!isVerifiedSource) return false;

  const impactLocId = String(ev.impact_location?.id || ev.location_id || "").toLowerCase();
  const hay = [
    ev.title_ar,
    ev.title_en,
    ev.summary_ar,
    ev.summary_en,
    ev.location_ar,
    ev.location_en
  ]
    .filter(Boolean)
    .join(" ");

  const hasKinetic = Boolean(ev.is_kinetic) || DIRECT_KINETIC_SIGNAL_RE.test(hay);
  if (!hasKinetic) return false;

  const hitsGulfTerritory =
    Boolean(ev.is_gulf_impact) ||
    GULF_TERRITORY_LOCATION_IDS.has(impactLocId) ||
    GULF_INFRA_SIGNAL_RE.test(`${ev.title_ar || ""} ${ev.title_en || ""}`);

  return hitsGulfTerritory;
}

function classifyTensionLevel(score) {
  if (score >= 85) return { level_ar: "حرج — استنفار قصوى", level_en: "Critical Escalation" };
  if (score >= 75) return { level_ar: "مرتفع — استنفار نشط", level_en: "Elevated Alert" };
  if (score >= 60) return { level_ar: "حذر متقدم — توتر مضبوط", level_en: "Guarded — Managed Tension" };
  return { level_ar: "مستقر نسبياً", level_en: "Moderate / Stable" };
}

/**
 * v4.0 Deterministic Single Source of Truth Metrics & Anti-Saturation Scoring:
 * - Computed strictly in JS AFTER cross-lingual deduplication & GeoGuard verification.
 * - Uses smooth logarithmic/diminishing-returns scaling so normal elevated weeks sit in
 *   the 60–82 range and 90+ is strictly reserved for acute kinetic escalation.
 * - Enforces strict emergency alert gating (`🚨 تنبيه طارئ` vs `⚠️ استنفار مرتفع` vs `📡 الرصد الاستراتيجي الدوري`).
 */
export function computeCanonicalMetrics({
  events = [],
  chokepoints = [],
  runsHistory = [],
  runMode = EXECUTION_MODES.SCHEDULED_BRIEF,
  previousRun = null
} = {}) {
  const activeEvents = (Array.isArray(events) ? events : []).filter((e) => e && e.drop !== true);
  const verified_count = activeEvents.length;
  const critical_count = activeEvents.filter((e) => Number(e.severity) >= 5).length;
  const high_count = activeEvents.filter((e) => Number(e.severity) === 4).length;

  const gulfKineticEvents = activeEvents.filter(isVerifiedGulfKineticEvent);
  const gulf_kinetic_verified = gulfKineticEvents.length > 0;

  // --- Anti-Saturation Global Intensity ---
  let globalIntensity = 0;
  for (const ev of activeEvents) {
    const sev = Number(ev.severity) || 2;
    const corr = Math.max(1, Number(ev.corroborationCount ?? ev.source_count ?? 1));
    const tier = normalizeSourceTier(ev.sourceTier || ev.source_tier, "T2");
    const weight = corr >= 2 || tier === "T1" ? 1.25 : 0.9;
    if (sev >= 5) globalIntensity += 3.2 * weight;
    else if (sev === 4) globalIntensity += 0.72 * weight;
    else if (sev === 3) globalIntensity += 0.18;
  }
  const elevatedChokepoints = (chokepoints || []).filter((cp) => cp?.alert_level === "elevated").length;
  globalIntensity += Math.min(3, elevatedChokepoints) * 2.2;
  if (gulf_kinetic_verified) {
    globalIntensity += Math.min(20, gulfKineticEvents.length * 6.5);
  }

  // Smooth diminishing-returns log scale:
  // quiet -> ~45-58 | normal elevated week -> 60-82 | acute kinetic escalation -> 90+
  let rawGlobalScore = activeEvents.length === 0
    ? 32
    : Math.round(36 + 16.2 * Math.log(1 + globalIntensity / 2.2));
  // Hard anti-saturation guard: cannot reach >= 90 without genuine acute kinetic triggers
  const hasAcuteGlobalKinetic =
    critical_count >= 4 || (critical_count >= 2 && gulf_kinetic_verified) || runMode === EXECUTION_MODES.FLASH_CRISIS;
  if (!hasAcuteGlobalKinetic) {
    rawGlobalScore = Math.min(rawGlobalScore, 84);
  }
  const global_score = Math.max(15, Math.min(98, rawGlobalScore));

  // --- Anti-Saturation Gulf Intensity ---
  const gulfRelevantEvents = activeEvents.filter((e) => {
    const locId = String(e.impact_location?.id || e.location_id || "").toLowerCase();
    return (
      e.is_gulf_impact ||
      e.region === "mena" ||
      GULF_WIDER_REGION_IDS.has(locId) ||
      (e.category === "energy" && Number(e.severity) >= 4)
    );
  });

  let gulfIntensity = 0;
  for (const ev of gulfRelevantEvents) {
    const sev = Number(ev.severity) || 2;
    const isDirectGulf = isVerifiedGulfKineticEvent(ev);
    if (isDirectGulf) {
      gulfIntensity += 7.5;
    } else if (sev >= 5) {
      gulfIntensity += 2.8;
    } else if (sev === 4) {
      gulfIntensity += 0.8;
    } else if (sev === 3) {
      gulfIntensity += 0.22;
    }
  }
  const elevatedGulfCp = (chokepoints || []).filter(
    (cp) =>
      ["hormuz", "bab-el-mandeb", "suez"].includes(String(cp?.id || "").toLowerCase()) &&
      cp?.alert_level === "elevated"
  ).length;
  gulfIntensity += Math.min(3, elevatedGulfCp) * 2.4;

  let rawGulfScore = gulfRelevantEvents.length === 0
    ? 30
    : Math.round(33 + 16.4 * Math.log(1 + gulfIntensity / 2.0));
  const hasAcuteGulfKinetic =
    gulfKineticEvents.length >= 2 ||
    (gulf_kinetic_verified && elevatedGulfCp >= 1) ||
    runMode === EXECUTION_MODES.FLASH_CRISIS;
  if (!hasAcuteGulfKinetic) {
    rawGulfScore = Math.min(rawGulfScore, 84);
  }
  const gulf_score = Math.max(15, Math.min(98, rawGulfScore));

  // --- 7-Day Moving Averages (excluding corrupted/carried_forward rows) ---
  const cleanRuns = (Array.isArray(runsHistory) ? runsHistory : []).filter((r) => {
    if (!r) return false;
    const st = String(r.scoreStatus || r.score_status || "").toLowerCase();
    const tier = String(r.apiTierMode || r.api_tier_mode || "").toLowerCase();
    return st !== "corrupted" && st !== "carried_forward" && st !== "ai_failed" && tier !== "heuristic_fallback" && tier !== "carried_forward";
  });
  const cutoffMs = Date.now() - 7 * 24 * 3600 * 1000;
  const recent7d = cleanRuns.filter((r) => {
    const ms = new Date(r.timestampUtc || r.timestamp_utc || 0).getTime();
    return Number.isFinite(ms) && ms >= cutoffMs;
  });
  const avgPool = recent7d.length > 0 ? recent7d : cleanRuns.slice(-7);

  const global_7d_avg = avgPool.length > 0
    ? Math.round(avgPool.reduce((acc, r) => acc + (Number(r.globalTension ?? r.global_tension) || global_score), 0) / avgPool.length)
    : global_score;
  const gulf_7d_avg = avgPool.length > 0
    ? Math.round(avgPool.reduce((acc, r) => acc + (Number(r.gulfTension ?? r.gulf_tension) || gulf_score), 0) / avgPool.length)
    : gulf_score;

  const global_delta_7d = global_score - global_7d_avg;
  const gulf_delta_7d = gulf_score - gulf_7d_avg;

  const prevRun = previousRun || (cleanRuns.length > 0 ? cleanRuns[cleanRuns.length - 1] : null);
  const tension_delta = prevRun
    ? global_score - Math.round(Number(prevRun.globalTension ?? prevRun.global_tension) || global_score)
    : 0;
  const gulf_tension_delta = prevRun
    ? gulf_score - Math.round(Number(prevRun.gulfTension ?? prevRun.gulf_tension) || gulf_score)
    : 0;

  // --- Strict Emergency Alert Gating ---
  const isEmergency =
    runMode === EXECUTION_MODES.FLASH_CRISIS ||
    gulf_delta_7d >= 6 ||
    global_delta_7d >= 6 ||
    gulf_kinetic_verified;

  let alert_level = "periodic";
  let alert_header_ar = "📡 الرصد الاستراتيجي الدوري";
  let alert_header_en = "Periodic Strategic Monitor";
  if (isEmergency) {
    alert_level = "emergency";
    alert_header_ar = "🚨 تنبيه طارئ";
    alert_header_en = "Emergency Escalation Alert";
  } else if (gulf_score >= 75 || global_score >= 75) {
    alert_level = "elevated";
    alert_header_ar = "⚠️ استنفار مرتفع";
    alert_header_en = "Elevated Readiness";
  }

  const globalLvl = classifyTensionLevel(global_score);
  const gulfLvl = classifyTensionLevel(gulf_score);

  return {
    verified_count,
    critical_count,
    high_count,
    gulf_score,
    global_score,
    gulf_7d_avg,
    global_7d_avg,
    gulf_delta_7d,
    global_delta_7d,
    tension_delta,
    gulf_tension_delta,
    gulf_kinetic_verified,
    gulf_kinetic_count: gulfKineticEvents.length,
    alert_level,
    alert_header_ar,
    alert_header_en,
    tension_level_ar: globalLvl.level_ar,
    tension_level_en: globalLvl.level_en,
    gulf_tension_level_ar: gulfLvl.level_ar,
    gulf_tension_level_en: gulfLvl.level_en
  };
}

