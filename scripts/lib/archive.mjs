import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ARCHIVE_DIR,
  CALIBRATION_MEMORY_PATH,
  EXECUTION_MODES,
  FORECAST_STATUSES,
  canonicalizeUrl,
  computeEventFingerprint,
  createCalibrationLesson,
  createForecastRecord,
  createRunSnapshot,
  createVerifiedEvent,
  deduplicateCorroboratedSources,
  formatKsaDateTime,
  formatKsaSortable,
  isAllowedGemini4Model,
  normalizeSourceTier
} from "../schema.mjs";
import { UTF8_BOM, sanitizeCsvCell } from "./csv.mjs";

export const MAX_ACTIVE_PENDING_FORECASTS = 8;

const LEGACY_FILLER_FORECAST_PATTERNS = [
  /تستمر الأسواق في تسعير/i,
  /استمرار تسعير الأسواق في/i,
  /تواصل الأسواق تقييم/i,
  /تصاعد التحركات الدبلوماسية والأمنية المرتبطة بتطورات/i,
  /استمرار التوترات في/i,
  /markets (?:in .+ )?continue pricing/i,
  /diplomatic and security activity tied to/i,
  /investors remain cautious/i,
  /سنغافورة.*بروكسل|بروكسل.*سنغافورة|singapore.*brussels/i
];

export function isLegacyFillerForecast(claim = "", claimEn = "") {
  const combined = `${claim} ${claimEn}`.trim();
  if (combined.length < 18) return true;
  return LEGACY_FILLER_FORECAST_PATTERNS.some((re) => re.test(combined));
}

export function enforceForecastCapAndHygiene(forecastsById, nowKsaSortable = "") {
  const stamp = nowKsaSortable || formatKsaSortable(new Date());
  const pendingList = [];

  for (const [fid, rec] of forecastsById.entries()) {
    if (String(rec.status || "").toUpperCase() !== "PENDING") continue;
    if (isLegacyFillerForecast(rec.claim, rec.claim_en)) {
      forecastsById.set(
        fid,
        createForecastRecord({
          ...rec,
          status: "EXPIRED_UNGRADED",
          gradedAtKsa: stamp
        })
      );
      continue;
    }
    pendingList.push(rec);
  }

  if (pendingList.length > MAX_ACTIVE_PENDING_FORECASTS) {
    // Expire incomplete schema rows (missing actor or falsificationCondition) first, then oldest
    pendingList.sort((a, b) => {
      const aComplete = a.actor && a.falsificationCondition ? 1 : 0;
      const bComplete = b.actor && b.falsificationCondition ? 1 : 0;
      if (aComplete !== bComplete) return aComplete - bComplete;
      return new Date(a.createdAtUtc || 0).getTime() - new Date(b.createdAtUtc || 0).getTime();
    });

    const overflow = pendingList.length - MAX_ACTIVE_PENDING_FORECASTS;
    for (let i = 0; i < overflow; i++) {
      const rec = pendingList[i];
      forecastsById.set(
        rec.forecastId,
        createForecastRecord({
          ...rec,
          status: "EXPIRED_UNGRADED",
          gradedAtKsa: stamp
        })
      );
    }
  }
}

export const RUNS_HISTORY_HEADERS = Object.freeze([
  "run_id",
  "timestamp_ksa",
  "timestamp_utc",
  "run_mode",
  "score_status",
  "global_tension",
  "gulf_tension",
  "ma7_global",
  "ma7_gulf",
  "tension_delta",
  "api_tier_mode",
  "models_used",
  "verified_count",
  "dropped_stale_count",
  "new_events_count",
  "top_hotspots",
  "executive_summary_ar"
]);

export const EVENTS_LEDGER_HEADERS = Object.freeze([
  "fingerprint",
  "event_id",
  "published_at_ksa",
  "ingested_at_ksa",
  "region",
  "location_ar",
  "severity",
  "source_tier",
  "source_name",
  "corroboration_count",
  "corroborated_sources",
  "is_new_since_last_run",
  "title_ar",
  "summary_ar",
  "source_url",
  "last_seen_ksa"
]);

export const FORECASTS_LEDGER_HEADERS = Object.freeze([
  "forecast_id",
  "created_at_ksa",
  "created_at_utc",
  "horizon_hours",
  "region",
  "confidence",
  "status",
  "actor",
  "claim",
  "claim_en",
  "falsification_condition",
  "evidence_url",
  "graded_at_ksa"
]);

const T1_SOURCE_IDS = new Set([
  "bbc-world",
  "bbc-ar",
  "guardian-world",
  "france24-en",
  "france24-ar",
  "dw-en",
  "nikkei-asia",
  "tt-csis",
  "tt-atlantic-council",
  "tt-war-on-the-rocks",
  "tt-rand",
  "tt-ecfr",
  "tt-crisisgroup",
  "tt-stimson",
  "tt-lowy"
]);

const T3_SOURCE_IDS = new Set(["gdelt-global"]);

const GULF_LOCATION_IDS = new Set([
  "hormuz",
  "bab-el-mandeb",
  "suez",
  "riyadh",
  "jeddah",
  "dubai",
  "abu-dhabi",
  "doha",
  "manama",
  "kuwait",
  "muscat",
  "tehran",
  "baghdad",
  "aden",
  "sanaa",
  "red-sea",
  "persian-gulf",
  "arabian-sea",
  "gaza",
  "beirut",
  "damascus",
  "amman",
  "jerusalem",
  "tel-aviv"
]);

const GULF_CHOKEPOINTS = new Set(["hormuz", "bab-el-mandeb", "suez"]);

const DAILY_ARCHIVE_RE = /^\d{4}-\d{2}-\d{2}\.json$/;

function tierPriority(tier) {
  const norm = normalizeSourceTier(tier, "T2");
  if (norm === "T1") return 1;
  if (norm === "T2") return 2;
  return 3;
}

function bestTier(a, b) {
  return tierPriority(a) <= tierPriority(b)
    ? normalizeSourceTier(a, "T2")
    : normalizeSourceTier(b, "T2");
}

function unquoteFormulaPrefix(val) {
  if (typeof val !== "string") return "";
  if (val.startsWith("'") && /^[=+\-@\t\r]/.test(val.slice(1))) {
    return val.slice(1);
  }
  return val;
}

/**
 * RFC 4180 CSV parser supporting UTF-8 BOM, quoted fields, embedded newlines, and escaped quotes.
 */
export function parseCsvRows(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "");
  if (!text.trim()) return [];

  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ""));
}

export function parseCsv(rawText) {
  const rows = parseCsvRows(rawText);
  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => String(h || "").trim());
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = unquoteFormulaPrefix(r[j] ?? "");
    }
    out.push(obj);
  }
  return out;
}

export function serializeCsv(headers, records) {
  const lines = [headers.map(sanitizeCsvCell).join(",")];
  for (const rec of records || []) {
    const line = headers.map((h) => sanitizeCsvCell(rec?.[h] ?? "")).join(",");
    lines.push(line);
  }
  return UTF8_BOM + lines.join("\r\n") + "\r\n";
}

export function parseKsaSortableToMs(stamp) {
  const raw = String(stamp || "").trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/);
  if (match) {
    const dt = new Date(`${match[1]}T${match[2]}:00+03:00`);
    if (Number.isFinite(dt.getTime())) return dt.getTime();
  }
  const parsed = new Date(raw).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export function inferSourceTierFromEvent(ev = {}) {
  if (ev.sourceTier || ev.source_tier) {
    return normalizeSourceTier(ev.sourceTier || ev.source_tier, "T2");
  }
  const sources = Array.isArray(ev.sources) ? ev.sources : [];
  let best = "T3";
  let sawAny = false;
  for (const src of sources) {
    sawAny = true;
    const explicit = src?.sourceTier || src?.source_tier;
    if (explicit) {
      best = bestTier(best, explicit);
      continue;
    }
    const sid = String(src?.source_id || "").toLowerCase();
    if (T1_SOURCE_IDS.has(sid)) {
      best = bestTier(best, "T1");
    } else if (T3_SOURCE_IDS.has(sid)) {
      best = bestTier(best, "T3");
    } else {
      best = bestTier(best, "T2");
    }
  }
  return sawAny ? best : "T2";
}

export function deriveGulfTension(payload = {}) {
  const explicit =
    payload.gulf_tension ??
    payload.run_snapshot?.gulfTension ??
    payload.tension?.gulf;
  if (explicit !== undefined && explicit !== null && Number.isFinite(Number(explicit))) {
    return Math.max(0, Math.min(100, Math.round(Number(explicit))));
  }

  const events = Array.isArray(payload.events) ? payload.events : [];
  const gulfEvents = events.filter((e) => {
    const region = String(e.region || "").toLowerCase();
    const locId = String(e.location_id || "").toLowerCase();
    const cpId = String(e.chokepoint_id || "").toLowerCase();
    return region === "mena" || GULF_LOCATION_IDS.has(locId) || GULF_CHOKEPOINTS.has(cpId);
  });

  if (gulfEvents.length === 0) {
    return Math.max(0, Math.min(100, Math.round(Number(payload.tension_index ?? payload.global_tension ?? 50))));
  }

  let s5 = 0;
  let s4 = 0;
  let s3 = 0;
  let chokepointHits = 0;
  for (const ev of gulfEvents) {
    const sev = Number(ev.severity) || 2;
    if (sev >= 5) s5++;
    else if (sev === 4) s4++;
    else if (sev === 3) s3++;
    if (ev.is_chokepoint || GULF_CHOKEPOINTS.has(String(ev.chokepoint_id || "").toLowerCase())) {
      chokepointHits++;
    }
  }

  const elevatedGulfCp = (payload.chokepoints || []).filter(
    (cp) => GULF_CHOKEPOINTS.has(String(cp.id || "").toLowerCase()) && cp.alert_level === "elevated"
  ).length;

  const base = 30 + s5 * 10 + s4 * 5 + s3 * 2 + Math.min(3, chokepointHits) * 4 + elevatedGulfCp * 4;
  return Math.max(20, Math.min(100, Math.round(base)));
}

function normalizeHistoricalModels(rawModels = []) {
  const list = Array.isArray(rawModels) ? rawModels : String(rawModels || "").split(/[|,;]/);
  const cleaned = [];
  for (const item of list) {
    const id = String(item || "").trim();
    if (!id) continue;
    if (isAllowedGemini4Model(id)) {
      cleaned.push(id);
    }
  }
  if (cleaned.length > 0) return [...new Set(cleaned)];
  return ["historical_archive"];
}

function selectTopHotspotLabels(events = [], limit = 5) {
  const sorted = [...(events || [])].sort((a, b) => {
    const sevDiff = (Number(b.severity) || 0) - (Number(a.severity) || 0);
    if (sevDiff !== 0) return sevDiff;
    const corrA = Number(a.corroborationCount ?? a.source_count ?? 1) || 1;
    const corrB = Number(b.corroborationCount ?? b.source_count ?? 1) || 1;
    if (corrB !== corrA) return corrB - corrA;
    return tierPriority(inferSourceTierFromEvent(a)) - tierPriority(inferSourceTierFromEvent(b));
  });

  const labels = [];
  const seen = new Set();
  for (const ev of sorted) {
    const loc = String(ev.location_ar || ev.location_en || ev.region || "").trim();
    const label = loc ? `${loc} (S${Number(ev.severity) || 2})` : String(ev.title_ar || "").slice(0, 40);
    if (!label || seen.has(loc || label)) continue;
    seen.add(loc || label);
    labels.push(label);
    if (labels.length >= limit) break;
  }
  return labels;
}

function getArchivePaths(archiveDir = ARCHIVE_DIR) {
  return {
    runsCsvPath: join(archiveDir, "runs_history.csv"),
    eventsCsvPath: join(archiveDir, "events_ledger.csv"),
    forecastsCsvPath: join(archiveDir, "forecasts_ledger.csv"),
    memoryJsonPath: join(archiveDir, "cumulative-memory.json"),
    calibrationJsonPath: archiveDir === ARCHIVE_DIR
      ? CALIBRATION_MEMORY_PATH
      : join(archiveDir, "calibration-memory.json")
  };
}

export function isCorruptedFallbackRun(run = {}) {
  const scoreStatus = String(run.scoreStatus || run.score_status || "").toLowerCase();
  if (scoreStatus === "corrupted" || scoreStatus === "carried_forward" || scoreStatus === "ai_failed") return true;
  const g = Number(run.globalTension ?? run.global_tension);
  const v = Number(run.verifiedCount ?? run.verified_count);
  const tier = String(run.apiTierMode || run.api_tier_mode || "").toLowerCase();
  const modelsStr = Array.isArray(run.modelsUsed) ? run.modelsUsed.join("|") : String(run.models_used || "");
  const summary = String(run.executiveSummaryAr || run.executive_summary_ar || "");
  if (g === 70 && v === 0) return true;
  if (tier === "heuristic_fallback" || tier === "carried_forward" || tier === "ai_failed") return true;
  if (modelsStr.includes("heuristic_fallback") || modelsStr.includes("carried_forward")) return true;
  if (summary.includes("يرصد مرصد حالياً") && (summary.includes("0 بؤر حرجة") || g === 70 || g >= 96)) {
    return true;
  }
  return false;
}

function runRowToSnapshot(row) {
  const tsUtc = String(row.timestamp_utc || "").trim() || new Date().toISOString();
  const modelsUsed = String(row.models_used || "")
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  const topHotspots = String(row.top_hotspots || "")
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);

  const globalTension = Number(row.global_tension) || 50;
  const gulfTension = Number(row.gulf_tension) || globalTension;

  return createRunSnapshot({
    runId: row.run_id,
    timestampUtc: tsUtc,
    timestampKsa: formatKsaDateTime(tsUtc),
    timestampKsaSortable: row.timestamp_ksa || formatKsaSortable(tsUtc),
    runMode: row.run_mode || EXECUTION_MODES.SCHEDULED_BRIEF,
    scoreStatus: row.score_status || "deterministic_v4",
    globalTension,
    gulfTension,
    ma7Global: Number(row.ma7_global) || globalTension,
    ma7Gulf: Number(row.ma7_gulf) || gulfTension,
    tensionDelta: Number(row.tension_delta) || 0,
    apiTierMode: row.api_tier_mode || "free_v4",
    modelsUsed,
    verifiedCount: Number(row.verified_count) || 0,
    droppedStaleCount: Number(row.dropped_stale_count) || 0,
    newEventsCount: Number(row.new_events_count) || 0,
    topHotspots,
    executiveSummaryAr: row.executive_summary_ar || ""
  });
}

function snapshotToRunRow(snap) {
  return {
    run_id: snap.runId,
    timestamp_ksa: snap.timestampKsaSortable || formatKsaSortable(snap.timestampUtc),
    timestamp_utc: snap.timestampUtc,
    run_mode: snap.runMode || EXECUTION_MODES.SCHEDULED_BRIEF,
    score_status: snap.scoreStatus || "deterministic_v4",
    global_tension: snap.globalTension,
    gulf_tension: snap.gulfTension,
    ma7_global: snap.ma7Global ?? snap.globalTension,
    ma7_gulf: snap.ma7Gulf ?? snap.gulfTension,
    tension_delta: snap.tensionDelta,
    api_tier_mode: snap.apiTierMode || "free_v4",
    models_used: (snap.modelsUsed || []).join(" | "),
    verified_count: snap.verifiedCount,
    dropped_stale_count: snap.droppedStaleCount,
    new_events_count: snap.newEventsCount,
    top_hotspots: (snap.topHotspots || []).join(" | "),
    executive_summary_ar: String(snap.executiveSummaryAr || "").replace(/\s+/g, " ").trim().slice(0, 320)
  };
}

function forecastRowToRecord(row) {
  return createForecastRecord({
    forecastId: row.forecast_id,
    createdAtUtc: row.created_at_utc || new Date().toISOString(),
    createdAtKsa: row.created_at_ksa || "",
    horizonHours: Number(row.horizon_hours) || 48,
    region: row.region || "mena",
    confidence: Number(row.confidence) || 65,
    status: row.status || "PENDING",
    actor: row.actor || "",
    claim: row.claim || "",
    claim_en: row.claim_en || "",
    falsificationCondition: row.falsification_condition || "",
    evidenceUrl: row.evidence_url || "",
    gradedAtKsa: row.graded_at_ksa || ""
  });
}

function forecastRecordToRow(rec) {
  return {
    forecast_id: rec.forecastId,
    created_at_ksa: rec.createdAtKsa || formatKsaSortable(rec.createdAtUtc),
    created_at_utc: rec.createdAtUtc,
    horizon_hours: rec.horizonHours,
    region: rec.region,
    confidence: rec.confidence,
    status: rec.status,
    actor: rec.actor || "",
    claim: rec.claim,
    claim_en: rec.claim_en || "",
    falsification_condition: rec.falsificationCondition || "",
    evidence_url: rec.evidenceUrl || "",
    graded_at_ksa: rec.gradedAtKsa || ""
  };
}

export const STRICT_CALIBRATION_CUTOFF_ISO = "2026-12-20T00:00:00Z";

function computeBrier(gradedList = []) {
  if (!gradedList.length) return null;
  let sumSq = 0;
  for (const f of gradedList) {
    const p = Math.max(0, Math.min(1, (Number(f.confidence) || 65) / 100));
    const st = String(f.status || "").toUpperCase();
    const y = st === "VERIFIED" ? 1 : st === "PARTIAL" ? 0.5 : 0;
    sumSq += (p - y) ** 2;
  }
  return Number((sumSq / gradedList.length).toFixed(3));
}

export function computeForecastStats(forecasts = []) {
  const graded = forecasts.filter((f) =>
    ["VERIFIED", "PARTIAL", "REFUTED"].includes(String(f.status || "").toUpperCase())
  );
  const verified = graded.filter((f) => f.status === "VERIFIED").length;
  const partial = graded.filter((f) => f.status === "PARTIAL").length;
  const refuted = graded.filter((f) => f.status === "REFUTED").length;
  const expired_ungraded = forecasts.filter((f) => String(f.status || "").toUpperCase() === "EXPIRED_UNGRADED").length;
  const open_active = forecasts.filter((f) => String(f.status || "").toUpperCase() === "PENDING").length;
  const forecastAccuracyPct =
    graded.length > 0 ? Math.round(((verified + 0.5 * partial) / graded.length) * 100) : 0;
  const brierScore = computeBrier(graded);

  const cutoffMs = new Date(STRICT_CALIBRATION_CUTOFF_ISO).getTime();
  const v4Graded = graded.filter((f) => {
    const ms = new Date(f.createdAtUtc || 0).getTime();
    return Number.isFinite(ms) && ms >= cutoffMs;
  });
  const legacyGraded = graded.filter((f) => {
    const ms = new Date(f.createdAtUtc || 0).getTime();
    return !Number.isFinite(ms) || ms < cutoffMs;
  });

  const v4Verified = v4Graded.filter((f) => f.status === "VERIFIED").length;
  const v4Partial = v4Graded.filter((f) => f.status === "PARTIAL").length;
  const v4AccuracyPct =
    v4Graded.length > 0 ? Math.round(((v4Verified + 0.5 * v4Partial) / v4Graded.length) * 100) : 0;
  const v4BrierScore = computeBrier(v4Graded);

  const legacyVerified = legacyGraded.filter((f) => f.status === "VERIFIED").length;
  const legacyPartial = legacyGraded.filter((f) => f.status === "PARTIAL").length;
  const legacyAccuracyPct =
    legacyGraded.length > 0 ? Math.round(((legacyVerified + 0.5 * legacyPartial) / legacyGraded.length) * 100) : 0;

  return {
    total: forecasts.length,
    graded: graded.length,
    verified,
    partial,
    refuted,
    open_active,
    expired_ungraded,
    expired: expired_ungraded,
    pending: open_active,
    forecastAccuracyPct,
    accuracyPct: forecastAccuracyPct,
    brierScore,
    v4Graded: v4Graded.length,
    v4GradedCount: v4Graded.length,
    v4AccuracyPct,
    v4BrierScore,
    legacyGraded: legacyGraded.length,
    legacyGradedCount: legacyGraded.length,
    legacyAccuracyPct
  };
}

export function compute7DayBaselines(runs = []) {
  const cleanRuns = (runs || []).filter((r) => !isCorruptedFallbackRun(r));
  const sourceRuns = cleanRuns.length > 0 ? cleanRuns : (runs || []);
  if (!sourceRuns.length) {
    return { baseline7dGlobal: 55, baseline7dGulf: 55, ma7Global: 55, ma7Gulf: 55 };
  }
  const latestMs = Math.max(
    ...sourceRuns.map((r) => new Date(r.timestampUtc || 0).getTime()).filter(Number.isFinite),
    Date.now()
  );
  const cutoffMs = latestMs - 7 * 24 * 3600 * 1000;
  const recent = sourceRuns.filter((r) => {
    const ms = new Date(r.timestampUtc || 0).getTime();
    return Number.isFinite(ms) && ms >= cutoffMs;
  });
  const pool = recent.length > 0 ? recent : sourceRuns.slice(-7);
  const avgGlobal = pool.reduce((acc, r) => acc + (Number(r.globalTension) || 55), 0) / pool.length;
  const avgGulf = pool.reduce((acc, r) => acc + (Number(r.gulfTension) || 55), 0) / pool.length;
  const ma7Global = Math.round(avgGlobal);
  const ma7Gulf = Math.round(avgGulf);
  return {
    baseline7dGlobal: ma7Global,
    baseline7dGulf: ma7Gulf,
    ma7Global,
    ma7Gulf
  };
}

function extractActiveDossiers(runs = [], eventsRows = []) {
  const counts = new Map();
  const recentEvents = eventsRows.slice(-80);
  for (const ev of recentEvents) {
    const loc = String(ev.location_ar || "").trim();
    if (!loc || loc === "دولي") continue;
    const weight = (Number(ev.severity) || 2) >= 4 ? 3 : 1;
    counts.set(loc, (counts.get(loc) || 0) + weight);
  }
  if (counts.size === 0) {
    for (const run of runs.slice(-5)) {
      for (const hs of run.topHotspots || []) {
        const clean = String(hs).replace(/\s*\(S\d\)\s*$/, "").trim();
        if (clean) counts.set(clean, (counts.get(clean) || 0) + 2);
      }
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label]) => label);
}

function mergePayloadIntoState(state, payload, { isHistoricalBootstrap = false } = {}) {
  const rawSnap = payload.run_snapshot || {};
  const tsUtc =
    rawSnap.timestampUtc ||
    payload.meta?.updated_at ||
    new Date().toISOString();
  const tsKsaSortable = formatKsaSortable(tsUtc);

  const globalTension = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Number(
          rawSnap.globalTension ??
            payload.global_tension ??
            payload.tension_index ??
            50
        )
      )
    )
  );
  const gulfTension = deriveGulfTension(payload);

  const priorRuns = [...state.runsById.values()].sort(
    (a, b) => new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime()
  );
  const prevRun = priorRuns.length > 0 ? priorRuns[priorRuns.length - 1] : null;
  const computedDelta = prevRun ? globalTension - prevRun.globalTension : 0;
  const tensionDelta =
    rawSnap.tensionDelta !== undefined
      ? Math.round(Number(rawSnap.tensionDelta) || 0)
      : payload.tension_delta !== undefined && payload.tension_delta !== null
        ? Math.round(Number(payload.tension_delta) || 0)
        : computedDelta;

  const rawModels =
    rawSnap.modelsUsed ||
    payload.telemetry?.modelsUsed ||
    [payload.telemetry?.activeDeepModel, payload.telemetry?.activeFastModel].filter(Boolean);
  const modelsUsed = isHistoricalBootstrap
    ? normalizeHistoricalModels(rawModels)
    : (() => {
        const allowed = (Array.isArray(rawModels) ? rawModels : []).filter((m) =>
          isAllowedGemini4Model(m)
        );
        return allowed.length > 0 ? [...new Set(allowed)] : ["carried_forward"];
      })();

  const apiTierMode = isHistoricalBootstrap
    ? "historical_archive"
    : rawSnap.apiTierMode ||
      payload.telemetry?.apiTierMode ||
      (payload.telemetry?.aiMode === "gemini_live" ? "free_gen4" : "carried_forward");

  // Process verified events into events_ledger map using canonical URL fingerprint
  let newEventsCount = 0;
  const events = Array.isArray(payload.events) ? payload.events : [];
  for (const rawEv of events) {
    const inferredTier = inferSourceTierFromEvent(rawEv);
    const ev = createVerifiedEvent(
      {
        ...rawEv,
        sourceTier: rawEv.sourceTier || rawEv.source_tier || inferredTier,
        ingestedAtUtc: rawEv.ingestedAtUtc || tsUtc
      },
      new Date(tsUtc).getTime() || Date.now()
    );

    const canonUrl = canonicalizeUrl(ev.sourceUrl || ev.sources?.[0]?.url || "");
    const fp = canonUrl
      ? computeEventFingerprint({ sourceUrl: canonUrl })
      : ev.fingerprint ||
        computeEventFingerprint({
          title: ev.title_en || ev.title_ar,
          locationId: ev.location_id,
          publishedAtUtc: ev.publishedAtUtc
        });

    const pubKsaSortable = formatKsaSortable(ev.publishedAtUtc || tsUtc);
    const existing = state.eventsByFp.get(fp);

    if (existing) {
      const prevSources = String(existing.corroborated_sources || "")
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      const dedupedMerged = deduplicateCorroboratedSources([
        ...prevSources,
        ...(ev.corroboratedSources || [])
      ]);
      const mergedSources = dedupedMerged.sources;
      const mergedCount =
        dedupedMerged.count > 0
          ? Math.max(1, dedupedMerged.count)
          : Math.max(Number(existing.corroboration_count) || 1, Number(ev.corroborationCount) || 1);
      const mergedSev = Math.max(Number(existing.severity) || 1, Number(ev.severity) || 1);
      const mergedTier = bestTier(existing.source_tier, ev.sourceTier);

      state.eventsByFp.set(fp, {
        ...existing,
        fingerprint: fp,
        severity: mergedSev,
        source_tier: mergedTier,
        source_name: existing.source_name || ev.sourceName,
        corroboration_count: mergedCount,
        corroborated_sources: mergedSources.join(" | "),
        is_new_since_last_run: "false",
        title_ar: ev.title_ar || existing.title_ar,
        summary_ar: ev.summary_ar || existing.summary_ar,
        source_url: existing.source_url || ev.sourceUrl || "",
        last_seen_ksa: tsKsaSortable
      });
    } else {
      newEventsCount++;
      const dedupedNew = deduplicateCorroboratedSources(
        ev.corroboratedSources?.length ? ev.corroboratedSources : [ev.sourceName]
      );
      const newCount =
        ev.corroboratedSources?.length > 0
          ? Math.max(1, dedupedNew.count)
          : Math.max(1, Number(ev.corroborationCount) || 1);
      state.eventsByFp.set(fp, {
        fingerprint: fp,
        event_id: ev.eventId,
        published_at_ksa: pubKsaSortable,
        ingested_at_ksa: tsKsaSortable,
        region: ev.region || "global",
        location_ar: ev.location_ar || "دولي",
        severity: ev.severity,
        source_tier: ev.sourceTier,
        source_name: ev.sourceName,
        corroboration_count: newCount,
        corroborated_sources: dedupedNew.sources.join(" | "),
        is_new_since_last_run: ev.isNewSinceLastRun === false ? "false" : "true",
        title_ar: ev.title_ar || ev.title || "",
        summary_ar: ev.summary_ar || ev.summary || "",
        source_url: ev.sourceUrl || "",
        last_seen_ksa: tsKsaSortable
      });
    }
  }

  // Apply forecast grades (Pass 2 self-calibration)
  const gradeEntries = [
    ...(Array.isArray(payload.forecast_grades) ? payload.forecast_grades : []),
    ...(Array.isArray(payload.calibration_review?.forecast_grades)
      ? payload.calibration_review.forecast_grades
      : [])
  ];
  for (const g of gradeEntries) {
    const fid = String(g?.forecastId || g?.forecast_id || "").trim();
    if (!fid || !state.forecastsById.has(fid)) continue;
    const prev = state.forecastsById.get(fid);
    const nextStatus = String(g.status || prev.status).toUpperCase().trim();
    if (!FORECAST_STATUSES.includes(nextStatus)) continue;
    const evidenceUrl = /^https?:\/\//i.test(String(g.evidenceUrl || g.evidence_url || ""))
      ? String(g.evidenceUrl || g.evidence_url).trim()
      : prev.evidenceUrl;
    state.forecastsById.set(
      fid,
      createForecastRecord({
        ...prev,
        status: nextStatus,
        evidenceUrl,
        gradedAtKsa:
          nextStatus === "PENDING"
            ? ""
            : g.gradedAtKsa || g.graded_at_ksa || prev.gradedAtKsa || tsKsaSortable
      })
    );
  }

  // Append new forecasts (open_forecasts, forecasts, or legacy calibration_review.open_hypotheses)
  const incomingForecasts = [
    ...(Array.isArray(payload.open_forecasts) ? payload.open_forecasts : []),
    ...(Array.isArray(payload.forecasts) ? payload.forecasts : []),
    ...(Array.isArray(payload.calibration_review?.open_hypotheses)
      ? payload.calibration_review.open_hypotheses
      : [])
  ];

  const existingClaims = new Set(
    [...state.forecastsById.values()].map((f) =>
      String(f.claim || "").trim().toLowerCase().replace(/\s+/g, " ")
    )
  );

  for (const rawFc of incomingForecasts) {
    const claim = String(rawFc?.claim || rawFc?.ar || "").trim();
    if (!claim) continue;
    const normClaim = claim.toLowerCase().replace(/\s+/g, " ");
    const rec = createForecastRecord({
      ...rawFc,
      claim,
      claim_en: rawFc?.claim_en || rawFc?.en || "",
      createdAtUtc: rawFc?.createdAtUtc || rawFc?.created_at_utc || tsUtc,
      createdAtKsa: rawFc?.createdAtKsa || rawFc?.created_at_ksa || tsKsaSortable
    });

    // v3.5.1 Strict Forecast Schema Gate on live runs: require non-empty actor & falsificationCondition and reject filler
    if (!isHistoricalBootstrap && rec.status === "PENDING") {
      if (isLegacyFillerForecast(rec.claim, rec.claim_en)) continue;
      if (!rec.actor || !rec.falsificationCondition) continue;
    }

    if (state.forecastsById.has(rec.forecastId)) {
      const existing = state.forecastsById.get(rec.forecastId);
      if (existing.status === "PENDING" && rec.status !== "PENDING") {
        state.forecastsById.set(rec.forecastId, rec);
      }
      continue;
    }
    if (existingClaims.has(normClaim)) continue;
    existingClaims.add(normClaim);
    state.forecastsById.set(rec.forecastId, rec);
  }

  // v3.5.1 Always enforce hard <= 8 active PENDING cap & purge legacy filler AFTER appending
  if (!isHistoricalBootstrap) {
    enforceForecastCapAndHygiene(state.forecastsById, tsKsaSortable);
  }

  // Build and record RunSnapshot (deduped by runId) with MA7 moving averages
  const baselinesWithCurrent = compute7DayBaselines([
    ...priorRuns,
    {
      timestampUtc: tsUtc,
      globalTension,
      gulfTension,
      scoreStatus: rawSnap.scoreStatus || payload.score_status || "live_anchored",
      apiTierMode,
      verifiedCount: rawSnap.verifiedCount ?? events.length
    }
  ]);

  const snapshot = createRunSnapshot({
    runId: rawSnap.runId || payload.meta?.run_id || undefined,
    timestampUtc: tsUtc,
    timestampKsa: rawSnap.timestampKsa || formatKsaDateTime(tsUtc),
    timestampKsaSortable: tsKsaSortable,
    runMode: rawSnap.runMode || payload.meta?.run_mode || EXECUTION_MODES.SCHEDULED_BRIEF,
    slotKey: rawSnap.slotKey || payload.meta?.slot_key || null,
    scoreStatus: rawSnap.scoreStatus || payload.score_status || "live_anchored",
    globalTension,
    gulfTension,
    ma7Global: rawSnap.ma7Global ?? payload.ma7_global ?? baselinesWithCurrent.ma7Global,
    ma7Gulf: rawSnap.ma7Gulf ?? payload.ma7_gulf ?? baselinesWithCurrent.ma7Gulf,
    tensionDelta,
    apiTierMode,
    modelsUsed,
    passModels: rawSnap.passModels || payload.telemetry?.passModels,
    passLatencies: rawSnap.passLatencies || payload.telemetry?.passLatencies,
    verifiedCount: rawSnap.verifiedCount ?? events.length,
    rejectedUrlsCount: rawSnap.rejectedUrlsCount ?? payload.meta?.rejected_urls_count ?? 0,
    droppedStaleCount:
      rawSnap.droppedStaleCount ??
      payload.meta?.dropped_stale_count ??
      payload.meta?.stale_think_tanks_dropped ??
      0,
    newEventsCount: rawSnap.newEventsCount ?? newEventsCount,
    topHotspots:
      Array.isArray(rawSnap.topHotspots) && rawSnap.topHotspots.length > 0
        ? rawSnap.topHotspots
        : selectTopHotspotLabels(events, 5),
    executiveSummaryAr:
      rawSnap.executiveSummaryAr || payload.bluf?.ar || payload.overall_synthesis?.ar || "",
    deltaSummaryAr:
      rawSnap.deltaSummaryAr ||
      payload.what_changed_since_last_run?.ar ||
      payload.calibration_review?.summary_ar ||
      ""
  });

  state.runsById.set(snapshot.runId, snapshot);
  return snapshot;
}

function loadRawStateFromDisk(archiveDir = ARCHIVE_DIR) {
  const { runsCsvPath, eventsCsvPath, forecastsCsvPath } = getArchivePaths(archiveDir);
  const runsById = new Map();
  const eventsByFp = new Map();
  const forecastsById = new Map();

  if (existsSync(runsCsvPath)) {
    for (const row of parseCsv(readFileSync(runsCsvPath, "utf8"))) {
      if (!row.run_id) continue;
      runsById.set(row.run_id, runRowToSnapshot(row));
    }
  }

  if (existsSync(eventsCsvPath)) {
    for (const row of parseCsv(readFileSync(eventsCsvPath, "utf8"))) {
      if (!row.fingerprint && !row.source_url) continue;
      const canonUrl = canonicalizeUrl(row.source_url || "");
      const fp = canonUrl
        ? computeEventFingerprint({ sourceUrl: canonUrl })
        : row.fingerprint;
      const prev = eventsByFp.get(fp);
      const rawMergedSources = [
        ...String(prev?.corroborated_sources || "").split("|").map((s) => s.trim()).filter(Boolean),
        ...String(row.corroborated_sources || "").split("|").map((s) => s.trim()).filter(Boolean)
      ];
      const dedupedDisk = deduplicateCorroboratedSources(rawMergedSources);
      const next = {
        fingerprint: fp,
        event_id: row.event_id || prev?.event_id || "",
        published_at_ksa: row.published_at_ksa || prev?.published_at_ksa || "",
        ingested_at_ksa: prev?.ingested_at_ksa || row.ingested_at_ksa || "",
        region: row.region || prev?.region || "global",
        location_ar: row.location_ar || prev?.location_ar || "دولي",
        severity: Math.max(Number(row.severity) || 2, Number(prev?.severity) || 0),
        source_tier: prev ? bestTier(prev.source_tier, row.source_tier) : normalizeSourceTier(row.source_tier, "T2"),
        source_name: row.source_name || prev?.source_name || "",
        corroboration_count:
          dedupedDisk.count > 0
            ? Math.max(1, dedupedDisk.count)
            : Math.max(1, Number(row.corroboration_count) || 1, Number(prev?.corroboration_count) || 1),
        corroborated_sources: dedupedDisk.sources.join(" | "),
        is_new_since_last_run: row.is_new_since_last_run || "false",
        title_ar: row.title_ar || prev?.title_ar || "",
        summary_ar: row.summary_ar || prev?.summary_ar || "",
        source_url: row.source_url || prev?.source_url || "",
        last_seen_ksa: row.last_seen_ksa || row.ingested_at_ksa || prev?.last_seen_ksa || ""
      };
      eventsByFp.set(fp, next);
    }
  }

  if (existsSync(forecastsCsvPath)) {
    for (const row of parseCsv(readFileSync(forecastsCsvPath, "utf8"))) {
      if (!row.forecast_id) continue;
      forecastsById.set(row.forecast_id, forecastRowToRecord(row));
    }
  }

  return { runsById, eventsByFp, forecastsById };
}

function buildMemoryObject(state) {
  const runs = [...state.runsById.values()].sort(
    (a, b) => new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime()
  );
  const eventsRows = [...state.eventsByFp.values()].sort(
    (a, b) =>
      parseKsaSortableToMs(a.published_at_ksa || a.ingested_at_ksa) -
      parseKsaSortableToMs(b.published_at_ksa || b.ingested_at_ksa)
  );
  const allForecasts = [...state.forecastsById.values()].sort(
    (a, b) => new Date(a.createdAtUtc).getTime() - new Date(b.createdAtUtc).getTime()
  );

  const openForecasts = allForecasts.filter((f) => f.status === "PENDING");
  const fcStats = computeForecastStats(allForecasts);
  const { baseline7dGlobal, baseline7dGulf, ma7Global, ma7Gulf } = compute7DayBaselines(runs);
  const seenFingerprints = eventsRows.slice(-600).map((e) => e.fingerprint);
  const activeDossiers = extractActiveDossiers(runs, eventsRows);
  const lastTenRuns = runs.slice(-10);
  const lastFiveRuns = runs.slice(-5);
  const latestTs = runs.length > 0 ? runs[runs.length - 1].timestampUtc : new Date().toISOString();

  return {
    schema_version: "4.0.0",
    updated_at: latestTs,
    updated_at_ksa: formatKsaDateTime(latestTs),
    totalRuns: runs.length,
    runs: lastTenRuns,
    lastFiveRuns,
    openForecasts,
    allForecasts: allForecasts.slice(-60),
    gradedForecastsCount: fcStats.graded,
    forecastAccuracyPct: fcStats.forecastAccuracyPct,
    brierScore: fcStats.brierScore,
    v4GradedCount: fcStats.v4GradedCount,
    v4AccuracyPct: fcStats.v4AccuracyPct,
    v4BrierScore: fcStats.v4BrierScore,
    legacyGradedCount: fcStats.legacyGradedCount,
    legacyAccuracyPct: fcStats.legacyAccuracyPct,
    baseline7dGlobal,
    baseline7dGulf,
    ma7Global,
    ma7Gulf,
    seenFingerprints,
    activeDossiers,
    stats: {
      runsCount: runs.length,
      eventsLedgerCount: eventsRows.length,
      forecastsCount: allForecasts.length,
      gradedForecastsCount: fcStats.graded,
      verifiedForecasts: fcStats.verified,
      partialForecasts: fcStats.partial,
      refutedForecasts: fcStats.refuted,
      open_active: fcStats.open_active,
      expired_ungraded: fcStats.expired_ungraded,
      expiredForecasts: fcStats.expired_ungraded,
      pendingForecasts: fcStats.open_active,
      brierScore: fcStats.brierScore,
      v4AccuracyPct: fcStats.v4AccuracyPct,
      v4BrierScore: fcStats.v4BrierScore
    }
  };
}

function persistStateToDisk(state, archiveDir = ARCHIVE_DIR) {
  mkdirSync(archiveDir, { recursive: true });
  const { runsCsvPath, eventsCsvPath, forecastsCsvPath, memoryJsonPath } =
    getArchivePaths(archiveDir);

  const sortedRuns = [...state.runsById.values()].sort(
    (a, b) => new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime()
  );
  const sortedEvents = [...state.eventsByFp.values()].sort(
    (a, b) =>
      parseKsaSortableToMs(a.published_at_ksa || a.ingested_at_ksa) -
      parseKsaSortableToMs(b.published_at_ksa || b.ingested_at_ksa)
  );
  const sortedForecasts = [...state.forecastsById.values()].sort(
    (a, b) => new Date(a.createdAtUtc).getTime() - new Date(b.createdAtUtc).getTime()
  );

  writeFileSync(
    runsCsvPath,
    serializeCsv(RUNS_HISTORY_HEADERS, sortedRuns.map(snapshotToRunRow)),
    "utf8"
  );
  writeFileSync(
    eventsCsvPath,
    serializeCsv(EVENTS_LEDGER_HEADERS, sortedEvents),
    "utf8"
  );
  writeFileSync(
    forecastsCsvPath,
    serializeCsv(FORECASTS_LEDGER_HEADERS, sortedForecasts.map(forecastRecordToRow)),
    "utf8"
  );

  const memory = buildMemoryObject(state);
  writeFileSync(memoryJsonPath, JSON.stringify(memory, null, 2) + "\n", "utf8");

  return {
    memory,
    runsCount: sortedRuns.length,
    eventsLedgerCount: sortedEvents.length,
    forecastsCount: sortedForecasts.length,
    forecastAccuracyPct: memory.forecastAccuracyPct,
    brierScore: memory.brierScore
  };
}

function bootstrapIfNeeded(archiveDir = ARCHIVE_DIR) {
  const { runsCsvPath, memoryJsonPath } = getArchivePaths(archiveDir);
  if (existsSync(runsCsvPath) && existsSync(memoryJsonPath)) {
    return loadRawStateFromDisk(archiveDir);
  }

  const state = loadRawStateFromDisk(archiveDir);
  if (!existsSync(archiveDir)) {
    return state;
  }

  const dailyFiles = readdirSync(archiveDir)
    .filter((name) => DAILY_ARCHIVE_RE.test(name))
    .sort();

  if (dailyFiles.length === 0) {
    return state;
  }

  for (const filename of dailyFiles) {
    try {
      const payload = JSON.parse(readFileSync(join(archiveDir, filename), "utf8"));
      mergePayloadIntoState(state, payload, { isHistoricalBootstrap: true });
    } catch {
      // Skip malformed legacy archive file rather than aborting bootstrap
    }
  }

  persistStateToDisk(state, archiveDir);
  return state;
}

/**
 * Load all known canonical URL fingerprints from events_ledger.csv BEFORE tagging isNewSinceLastRun.
 */
export function loadKnownCanonicalUrlHashes(archiveDir = ARCHIVE_DIR) {
  const { eventsCsvPath } = getArchivePaths(archiveDir);
  const hashes = new Set();
  if (!existsSync(eventsCsvPath)) return hashes;
  for (const row of parseCsv(readFileSync(eventsCsvPath, "utf8"))) {
    if (row.fingerprint) hashes.add(String(row.fingerprint).trim());
    const canon = canonicalizeUrl(row.source_url || "");
    if (canon) {
      hashes.add(computeEventFingerprint({ sourceUrl: canon }));
    }
  }
  return hashes;
}

/**
 * v4.0 Self-Calibration Memory (site/data/archive/calibration-memory.json).
 */
export function loadCalibrationMemory(archiveDir = ARCHIVE_DIR) {
  const { calibrationJsonPath } = getArchivePaths(archiveDir);
  const empty = {
    schema_version: "4.0.0",
    updated_at: null,
    updated_at_ksa: "",
    forecastAccuracyPct: 0,
    brierScore: null,
    v4AccuracyPct: 0,
    v4BrierScore: null,
    lessons: []
  };
  if (!existsSync(calibrationJsonPath)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(calibrationJsonPath, "utf8"));
    return {
      schema_version: "4.0.0",
      updated_at: parsed.updated_at || null,
      updated_at_ksa: parsed.updated_at_ksa || "",
      forecastAccuracyPct: Number(parsed.forecastAccuracyPct) || 0,
      brierScore: parsed.brierScore ?? null,
      v4AccuracyPct: Number(parsed.v4AccuracyPct) || 0,
      v4BrierScore: parsed.v4BrierScore ?? null,
      lessons: Array.isArray(parsed.lessons) ? parsed.lessons : []
    };
  } catch {
    return empty;
  }
}

/**
 * v4.0 Calibration Integrity Engine:
 * - Strictly deduplicates calibration lessons by `forecastId` (1 canonical lesson per forecast).
 * - Syncs every lesson's `outcome` directly against the canonical verdict in `forecasts_ledger.csv`
 *   so Sheet 04 and Sheet 06 NEVER disagree.
 */
export function updateCalibrationMemory(
  newLessons = [],
  {
    archiveDir = ARCHIVE_DIR,
    forecastAccuracyPct = null,
    forecastsLedger = null,
    nowIso = new Date().toISOString()
  } = {}
) {
  mkdirSync(archiveDir, { recursive: true });
  const { calibrationJsonPath, forecastsCsvPath } = getArchivePaths(archiveDir);
  const existing = loadCalibrationMemory(archiveDir);

  // Build canonical forecast status map from forecasts_ledger.csv (or passed array)
  const canonicalVerdictById = new Map();
  let ledgerRecords = Array.isArray(forecastsLedger) ? forecastsLedger : [];
  if (!ledgerRecords.length && existsSync(forecastsCsvPath)) {
    ledgerRecords = parseCsv(readFileSync(forecastsCsvPath, "utf8")).map(forecastRowToRecord);
  }
  for (const fc of ledgerRecords) {
    if (fc?.forecastId) {
      canonicalVerdictById.set(String(fc.forecastId).trim(), String(fc.status || "PENDING").toUpperCase());
    }
  }
  const fcStats = ledgerRecords.length ? computeForecastStats(ledgerRecords) : null;

  // Deduplicate strictly by forecastId (keeping latest/most complete lesson per forecastId)
  const byForecastKey = new Map();
  const upsertLesson = (raw, defaultIso) => {
    if (!raw) return;
    const rec = createCalibrationLesson({
      ...raw,
      createdAtUtc: raw.createdAtUtc || defaultIso
    });
    const dedupeKey = rec.forecastId ? `fc:${rec.forecastId}` : `lsn:${rec.lessonId}`;
    // Enforce exact verdict sync with forecasts_ledger.csv whenever forecastId exists there
    if (rec.forecastId && canonicalVerdictById.has(rec.forecastId)) {
      const canonicalStatus = canonicalVerdictById.get(rec.forecastId);
      if (["VERIFIED", "PARTIAL", "REFUTED", "EXPIRED_UNGRADED"].includes(canonicalStatus)) {
        rec.outcome = canonicalStatus;
      }
    }
    const prev = byForecastKey.get(dedupeKey);
    if (!prev) {
      byForecastKey.set(dedupeKey, rec);
    } else {
      const prevTs = new Date(prev.createdAtUtc || 0).getTime();
      const recTs = new Date(rec.createdAtUtc || 0).getTime();
      if (recTs >= prevTs) {
        byForecastKey.set(dedupeKey, rec);
      }
    }
  };

  for (const l of existing.lessons || []) {
    upsertLesson(l, l?.createdAtUtc || nowIso);
  }
  for (const raw of newLessons || []) {
    upsertLesson(raw, nowIso);
  }

  const lessons = [...byForecastKey.values()]
    .sort((a, b) => new Date(a.createdAtUtc || 0).getTime() - new Date(b.createdAtUtc || 0).getTime())
    .slice(-50);

  const payload = {
    schema_version: "4.0.0",
    updated_at: nowIso,
    updated_at_ksa: formatKsaDateTime(nowIso),
    forecastAccuracyPct:
      forecastAccuracyPct !== null && Number.isFinite(Number(forecastAccuracyPct))
        ? Math.round(Number(forecastAccuracyPct))
        : (fcStats ? fcStats.forecastAccuracyPct : existing.forecastAccuracyPct),
    brierScore: fcStats ? fcStats.brierScore : existing.brierScore,
    v4AccuracyPct: fcStats ? fcStats.v4AccuracyPct : existing.v4AccuracyPct,
    v4BrierScore: fcStats ? fcStats.v4BrierScore : existing.v4BrierScore,
    lessons
  };
  writeFileSync(calibrationJsonPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return payload;
}

/**
 * Reconciles calibration-memory.json against forecasts_ledger.csv on disk,
 * removing duplicate forecastId lessons and fixing any verdict mismatches immediately.
 */
export function reconcileCalibrationIntegrity(archiveDir = ARCHIVE_DIR) {
  return updateCalibrationMemory([], { archiveDir });
}

/**
 * Load compact longitudinal memory for Pass 2 & delta detection.
 * Automatically bootstraps historical runs from daily YYYY-MM-DD.json archives if CSVs do not yet exist.
 */
export function loadCumulativeMemory(archiveDir = ARCHIVE_DIR) {
  const state = bootstrapIfNeeded(archiveDir);
  const memory = buildMemoryObject(state);
  return {
    runs: memory.runs,
    lastFiveRuns: memory.lastFiveRuns,
    openForecasts: memory.openForecasts,
    allForecasts: memory.allForecasts,
    forecastAccuracyPct: memory.forecastAccuracyPct,
    brierScore: memory.brierScore,
    v4GradedCount: memory.v4GradedCount,
    v4AccuracyPct: memory.v4AccuracyPct,
    v4BrierScore: memory.v4BrierScore,
    gradedForecastsCount: memory.gradedForecastsCount,
    baseline7dGlobal: memory.baseline7dGlobal,
    baseline7dGulf: memory.baseline7dGulf,
    ma7Global: memory.ma7Global,
    ma7Gulf: memory.ma7Gulf,
    seenFingerprints: memory.seenFingerprints,
    activeDossiers: memory.activeDossiers,
    stats: memory.stats
  };
}

/**
 * True append-only cumulative archive updater. Never wipes existing history.
 * Bootstraps prior daily JSON archives first if ledgers have not yet been initialized.
 */
export function updateCumulativeArchive(latestPayload, { archiveDir = ARCHIVE_DIR } = {}) {
  if (!latestPayload || typeof latestPayload !== "object") {
    throw new Error("updateCumulativeArchive requires a valid latestPayload object.");
  }
  const state = bootstrapIfNeeded(archiveDir);
  mergePayloadIntoState(state, latestPayload, { isHistoricalBootstrap: false });
  return persistStateToDisk(state, archiveDir);
}

export function readRunsHistory(archiveDir = ARCHIVE_DIR) {
  bootstrapIfNeeded(archiveDir);
  const { runsCsvPath } = getArchivePaths(archiveDir);
  if (!existsSync(runsCsvPath)) return [];
  return parseCsv(readFileSync(runsCsvPath, "utf8")).map(runRowToSnapshot);
}

export function readEventsLedger(archiveDir = ARCHIVE_DIR) {
  bootstrapIfNeeded(archiveDir);
  const { eventsCsvPath } = getArchivePaths(archiveDir);
  if (!existsSync(eventsCsvPath)) return [];
  return parseCsv(readFileSync(eventsCsvPath, "utf8")).map((row) => ({
    ...row,
    severity: Number(row.severity) || 2,
    corroboration_count: Math.max(1, Number(row.corroboration_count) || 1),
    source_tier: normalizeSourceTier(row.source_tier, "T2"),
    is_new_since_last_run: String(row.is_new_since_last_run).toLowerCase() === "true"
  }));
}

export function readForecastsLedger(archiveDir = ARCHIVE_DIR) {
  bootstrapIfNeeded(archiveDir);
  const { forecastsCsvPath } = getArchivePaths(archiveDir);
  if (!existsSync(forecastsCsvPath)) return [];
  return parseCsv(readFileSync(forecastsCsvPath, "utf8")).map(forecastRowToRecord);
}
