import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ARCHIVE_DIR,
  FORECAST_STATUSES,
  computeEventFingerprint,
  createForecastRecord,
  createRunSnapshot,
  createVerifiedEvent,
  formatKsaDateTime,
  formatKsaSortable,
  isAllowedGemini4Model,
  normalizeSourceTier
} from "../schema.mjs";
import { UTF8_BOM, sanitizeCsvCell } from "./csv.mjs";

export const RUNS_HISTORY_HEADERS = Object.freeze([
  "run_id",
  "timestamp_ksa",
  "timestamp_utc",
  "global_tension",
  "gulf_tension",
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
  "claim",
  "claim_en",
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
    memoryJsonPath: join(archiveDir, "cumulative-memory.json")
  };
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

  return createRunSnapshot({
    runId: row.run_id,
    timestampUtc: tsUtc,
    timestampKsa: formatKsaDateTime(tsUtc),
    timestampKsaSortable: row.timestamp_ksa || formatKsaSortable(tsUtc),
    globalTension: Number(row.global_tension) || 50,
    gulfTension: Number(row.gulf_tension) || Number(row.global_tension) || 50,
    tensionDelta: Number(row.tension_delta) || 0,
    apiTierMode: row.api_tier_mode || "free_gen4",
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
    global_tension: snap.globalTension,
    gulf_tension: snap.gulfTension,
    tension_delta: snap.tensionDelta,
    api_tier_mode: snap.apiTierMode || "free_gen4",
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
    confidence: Number(row.confidence) || 70,
    status: row.status || "PENDING",
    claim: row.claim || "",
    claim_en: row.claim_en || "",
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
    claim: rec.claim,
    claim_en: rec.claim_en || "",
    evidence_url: rec.evidenceUrl || "",
    graded_at_ksa: rec.gradedAtKsa || ""
  };
}

function computeForecastStats(forecasts = []) {
  const graded = forecasts.filter((f) =>
    ["VERIFIED", "PARTIAL", "REFUTED"].includes(String(f.status || "").toUpperCase())
  );
  const verified = graded.filter((f) => f.status === "VERIFIED").length;
  const partial = graded.filter((f) => f.status === "PARTIAL").length;
  const refuted = graded.filter((f) => f.status === "REFUTED").length;
  const pending = forecasts.length - graded.length;
  const forecastAccuracyPct =
    graded.length > 0 ? Math.round(((verified + 0.5 * partial) / graded.length) * 100) : 0;

  return {
    total: forecasts.length,
    graded: graded.length,
    verified,
    partial,
    refuted,
    pending,
    forecastAccuracyPct
  };
}

function compute7DayBaselines(runs = []) {
  if (!runs.length) {
    return { baseline7dGlobal: 50, baseline7dGulf: 50 };
  }
  const latestMs = Math.max(
    ...runs.map((r) => new Date(r.timestampUtc || 0).getTime()).filter(Number.isFinite),
    Date.now()
  );
  const cutoffMs = latestMs - 7 * 24 * 3600 * 1000;
  const recent = runs.filter((r) => {
    const ms = new Date(r.timestampUtc || 0).getTime();
    return Number.isFinite(ms) && ms >= cutoffMs;
  });
  const pool = recent.length > 0 ? recent : runs.slice(-7);
  const avgGlobal = pool.reduce((acc, r) => acc + (Number(r.globalTension) || 50), 0) / pool.length;
  const avgGulf = pool.reduce((acc, r) => acc + (Number(r.gulfTension) || 50), 0) / pool.length;
  return {
    baseline7dGlobal: Math.round(avgGlobal),
    baseline7dGulf: Math.round(avgGulf)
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
        return allowed.length > 0 ? [...new Set(allowed)] : ["heuristic_fallback"];
      })();

  const apiTierMode = isHistoricalBootstrap
    ? "historical_archive"
    : rawSnap.apiTierMode ||
      payload.telemetry?.apiTierMode ||
      (payload.telemetry?.aiMode === "gemini_live" ? "free_gen4" : "heuristic_fallback");

  // Process verified events into events_ledger map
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

    const fp =
      ev.fingerprint ||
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
      const mergedSources = [...new Set([...prevSources, ...(ev.corroboratedSources || [])])];
      const mergedCount = Math.max(
        Number(existing.corroboration_count) || 1,
        Number(ev.corroborationCount) || 1,
        mergedSources.length || 1
      );
      const mergedSev = Math.max(Number(existing.severity) || 1, Number(ev.severity) || 1);
      const mergedTier = bestTier(existing.source_tier, ev.sourceTier);

      state.eventsByFp.set(fp, {
        ...existing,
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
        corroboration_count: ev.corroborationCount,
        corroborated_sources: (ev.corroboratedSources || []).join(" | "),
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

  // Build and record RunSnapshot (deduped by runId)
  const snapshot = createRunSnapshot({
    runId: rawSnap.runId || payload.meta?.run_id || undefined,
    timestampUtc: tsUtc,
    timestampKsa: rawSnap.timestampKsa || formatKsaDateTime(tsUtc),
    timestampKsaSortable: tsKsaSortable,
    globalTension,
    gulfTension,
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
      rawSnap.executiveSummaryAr || payload.overall_synthesis?.ar || "",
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
      if (!row.fingerprint) continue;
      eventsByFp.set(row.fingerprint, {
        fingerprint: row.fingerprint,
        event_id: row.event_id || "",
        published_at_ksa: row.published_at_ksa || "",
        ingested_at_ksa: row.ingested_at_ksa || "",
        region: row.region || "global",
        location_ar: row.location_ar || "دولي",
        severity: Number(row.severity) || 2,
        source_tier: normalizeSourceTier(row.source_tier, "T2"),
        source_name: row.source_name || "",
        corroboration_count: Math.max(1, Number(row.corroboration_count) || 1),
        corroborated_sources: row.corroborated_sources || "",
        is_new_since_last_run: row.is_new_since_last_run || "false",
        title_ar: row.title_ar || "",
        summary_ar: row.summary_ar || "",
        source_url: row.source_url || "",
        last_seen_ksa: row.last_seen_ksa || row.ingested_at_ksa || ""
      });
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
  const { baseline7dGlobal, baseline7dGulf } = compute7DayBaselines(runs);
  const seenFingerprints = eventsRows.slice(-300).map((e) => e.fingerprint);
  const activeDossiers = extractActiveDossiers(runs, eventsRows);
  const lastTenRuns = runs.slice(-10);
  const lastFiveRuns = runs.slice(-5);
  const latestTs = runs.length > 0 ? runs[runs.length - 1].timestampUtc : new Date().toISOString();

  return {
    schema_version: "3.0.0",
    updated_at: latestTs,
    updated_at_ksa: formatKsaDateTime(latestTs),
    totalRuns: runs.length,
    runs: lastTenRuns,
    lastFiveRuns,
    openForecasts,
    allForecasts: allForecasts.slice(-60),
    gradedForecastsCount: fcStats.graded,
    forecastAccuracyPct: fcStats.forecastAccuracyPct,
    baseline7dGlobal,
    baseline7dGulf,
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
      pendingForecasts: fcStats.pending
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
    forecastAccuracyPct: memory.forecastAccuracyPct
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
    gradedForecastsCount: memory.gradedForecastsCount,
    baseline7dGlobal: memory.baseline7dGlobal,
    baseline7dGulf: memory.baseline7dGulf,
    seenFingerprints: memory.seenFingerprints,
    activeDossiers: memory.activeDossiers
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
