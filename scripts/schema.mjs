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
export const FORECAST_STATUSES = Object.freeze(["PENDING", "VERIFIED", "PARTIAL", "REFUTED"]);

/**
 * Format an ISO timestamp in Asia/Riyadh (UTC+3), e.g.:
 * "2026-12-19 04:15 ص بتوقيت الرياض"
 */
export function formatKsaDateTime(isoOrDate) {
  const dt = new Date(isoOrDate || Date.now());
  if (!Number.isFinite(dt.getTime())) return "";
  const ksa = new Date(dt.getTime() + 3 * 3600 * 1000);
  const y = ksa.getUTCFullYear();
  const m = String(ksa.getUTCMonth() + 1).padStart(2, "0");
  const d = String(ksa.getUTCDate()).padStart(2, "0");
  const h24 = ksa.getUTCHours();
  const period = h24 < 12 ? "ص" : "م";
  const h12 = String(h24 % 12 === 0 ? 12 : h24 % 12).padStart(2, "0");
  const min = String(ksa.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${h12}:${min} ${period} بتوقيت الرياض`;
}

/**
 * Compact 24h Riyadh timestamp for Telegram bullets & badges: "04:15 بتوقيت الرياض"
 */
export function formatKsaShortTime(isoOrDate) {
  const dt = new Date(isoOrDate || Date.now());
  if (!Number.isFinite(dt.getTime())) return "";
  const ksa = new Date(dt.getTime() + 3 * 3600 * 1000);
  const hh = String(ksa.getUTCHours()).padStart(2, "0");
  const mm = String(ksa.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm} بتوقيت الرياض`;
}

/**
 * ISO-like KSA sortable stamp for CSV/Excel rows: "2026-12-19 04:15 KSA"
 */
export function formatKsaSortable(isoOrDate) {
  const dt = new Date(isoOrDate || Date.now());
  if (!Number.isFinite(dt.getTime())) return "";
  const ksa = new Date(dt.getTime() + 3 * 3600 * 1000);
  const y = ksa.getUTCFullYear();
  const m = String(ksa.getUTCMonth() + 1).padStart(2, "0");
  const d = String(ksa.getUTCDate()).padStart(2, "0");
  const hh = String(ksa.getUTCHours()).padStart(2, "0");
  const mm = String(ksa.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm} KSA`;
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

/**
 * Deterministic sha256 fingerprint across normalized title/location/date-bucket
 * so cumulative ledgers deduplicate cleanly across consecutive hourly runs.
 */
export function computeEventFingerprint({
  title = "",
  locationId = "",
  publishedAtUtc = ""
} = {}) {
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

/**
 * Shared VerifiedEvent contract (v3.0) with backward-compatible v2.x dashboard keys.
 */
export function createVerifiedEvent(raw = {}, nowMs = Date.now()) {
  const publishedAtUtc = raw.publishedAtUtc || raw.published_at || new Date(nowMs).toISOString();
  const ingestedAtUtc = raw.ingestedAtUtc || new Date(nowMs).toISOString();
  const ageMinutes =
    raw.ageMinutes !== undefined ? raw.ageMinutes : computeAgeMinutes(publishedAtUtc, nowMs);
  const freshness = raw.freshness || getFreshnessTag(ageMinutes);
  const sources = Array.isArray(raw.sources) ? raw.sources : [];
  const primarySrc = sources[0] || {};
  const corroboratedSources = Array.isArray(raw.corroboratedSources)
    ? raw.corroboratedSources
    : [...new Set(sources.map((s) => s.source_en || s.source_ar || s.name).filter(Boolean))];
  const corroborationCount = Math.max(
    1,
    Number(raw.corroborationCount ?? raw.source_count ?? corroboratedSources.length ?? 1)
  );
  const sourceTier = normalizeSourceTier(
    raw.sourceTier || primarySrc.sourceTier || primarySrc.source_tier,
    "T2"
  );
  const sourceUrl = String(raw.sourceUrl || primarySrc.url || "").trim();
  const sourceName = String(
    raw.sourceName || primarySrc.source_ar || primarySrc.source_en || "مصدر دولي"
  ).trim();
  const titleAr = String(raw.title_ar || raw.title || "").trim();
  const titleEn = String(raw.title_en || raw.title || "").trim();
  const summaryAr = String(raw.summary_ar || raw.summary || "").trim();
  const summaryEn = String(raw.summary_en || raw.summary || "").trim();
  const locationId = String(raw.location_id || "global").trim();
  const fingerprint =
    raw.fingerprint ||
    computeEventFingerprint({
      title: titleEn || titleAr,
      locationId,
      publishedAtUtc
    });
  const eventId = String(raw.eventId || raw.id || `evt-${fingerprint.slice(0, 8)}`);

  return {
    // v3.0 canonical VerifiedEvent contract
    eventId,
    fingerprint,
    title: titleAr || titleEn,
    summary: summaryAr || summaryEn,
    region: String(raw.region || "global"),
    lat: Number(raw.lat) || 0,
    lng: Number(raw.lng) || 0,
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
 * Shared RunSnapshot contract (v3.0) for longitudinal runs_history.csv & cumulative-memory.json.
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

  return {
    runId,
    timestampUtc: tsUtc,
    timestampKsa: tsKsa,
    timestampKsaSortable: raw.timestampKsaSortable || formatKsaSortable(tsUtc),
    globalTension,
    gulfTension,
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
 * Shared ForecastRecord contract (v3.0) for forecasts_ledger.csv & Pass-2 self-calibration.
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
    claim,
    claim_en: String(raw.claim_en || raw.en || "").trim(),
    region: String(raw.region || "mena"),
    confidence: Math.max(0, Math.min(100, Math.round(Number(raw.confidence) || 70))),
    status,
    evidenceUrl: /^https?:\/\//i.test(raw.evidenceUrl || "") ? raw.evidenceUrl : "",
    gradedAtKsa: raw.gradedAtKsa || (status === "PENDING" ? "" : formatKsaDateTime(new Date()))
  };
}
