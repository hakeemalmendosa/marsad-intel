#!/usr/bin/env node
/**
 * Marsad Intel v3.5 — One-Time Archive Cleanup & Migration
 *
 * 1. Deduplicates events_ledger.csv strictly by canonical URL hash (fixing v3.0 5-9x duplicates).
 * 2. Prunes corrupted fallback whipsaw rows from runs_history.csv and backfills MA7 / run_mode / score_status.
 * 3. Expires ancient stale PENDING forecasts (> horizonHours + 24h) as EXPIRED_UNGRADED and caps active PENDING <= 8.
 * 4. Initializes calibration-memory.json and rebuilds cumulative-memory.json.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARCHIVE_DIR,
  EXECUTION_MODES,
  canonicalizeUrl,
  computeEventFingerprint,
  createCalibrationLesson,
  deduplicateCorroboratedSources,
  formatKsaDateTime,
  formatKsaSortable,
  normalizeSourceTier
} from "./schema.mjs";
import {
  EVENTS_LEDGER_HEADERS,
  FORECASTS_LEDGER_HEADERS,
  RUNS_HISTORY_HEADERS,
  compute7DayBaselines,
  isCorruptedFallbackRun,
  isLegacyFillerForecast,
  loadCalibrationMemory,
  loadCumulativeMemory,
  parseCsv,
  parseKsaSortableToMs,
  serializeCsv,
  updateCalibrationMemory
} from "./lib/archive.mjs";
import { isVagueFillerForecast, MAX_OPEN_FORECASTS } from "./lib/gemini.mjs";

function tierRank(t) {
  const n = normalizeSourceTier(t, "T2");
  return n === "T1" ? 1 : n === "T2" ? 2 : 3;
}

export function migrateV35Archive({
  archiveDir = ARCHIVE_DIR,
  nowMs = Date.now()
} = {}) {
  mkdirSync(archiveDir, { recursive: true });
  const runsPath = join(archiveDir, "runs_history.csv");
  const eventsPath = join(archiveDir, "events_ledger.csv");
  const forecastsPath = join(archiveDir, "forecasts_ledger.csv");
  const memoryPath = join(archiveDir, "cumulative-memory.json");

  const nowIso = new Date(nowMs).toISOString();
  const nowKsaSortable = formatKsaSortable(nowIso);

  // -------------------------------------------------------------------------
  // 1. Deduplicate events_ledger.csv by canonical URL & canonicalize outlets
  // -------------------------------------------------------------------------
  const rawEventRows = existsSync(eventsPath)
    ? parseCsv(readFileSync(eventsPath, "utf8"))
    : [];
  const eventsBefore = rawEventRows.length;
  const dedupedByFp = new Map();
  let outletDoublesFixed = 0;

  for (const row of rawEventRows) {
    const canonUrl = canonicalizeUrl(row.source_url || "");
    const fp = canonUrl
      ? computeEventFingerprint({ sourceUrl: canonUrl })
      : String(row.fingerprint || "").trim() ||
        computeEventFingerprint({
          title: row.title_ar || "",
          locationId: row.location_ar || "global",
          publishedAtUtc: row.published_at_ksa || ""
        });

    const rawRowSources = [
      ...String(row.corroborated_sources || "").split("|").map((s) => s.trim()).filter(Boolean),
      row.source_name ? String(row.source_name).trim() : ""
    ].filter(Boolean);
    const dedupedRowSources = deduplicateCorroboratedSources(rawRowSources);
    if (dedupedRowSources.count < Number(row.corroboration_count || 1)) {
      outletDoublesFixed += 1;
    }

    const prev = dedupedByFp.get(fp);
    if (!prev) {
      dedupedByFp.set(fp, {
        fingerprint: fp,
        event_id: row.event_id || `evt-${fp.slice(0, 8)}`,
        published_at_ksa: row.published_at_ksa || "",
        ingested_at_ksa: row.ingested_at_ksa || "",
        region: row.region || "global",
        location_ar: row.location_ar || "دولي",
        severity: Math.max(1, Math.min(5, Number(row.severity) || 2)),
        source_tier: normalizeSourceTier(row.source_tier, "T2"),
        source_name: row.source_name || "",
        corroboration_count: Math.max(1, dedupedRowSources.count || Number(row.corroboration_count) || 1),
        corroborated_sources: dedupedRowSources.sources.join(" | "),
        is_new_since_last_run: row.is_new_since_last_run || "false",
        title_ar: row.title_ar || "",
        summary_ar: row.summary_ar || "",
        source_url: row.source_url || "",
        last_seen_ksa: row.last_seen_ksa || row.ingested_at_ksa || ""
      });
    } else {
      const mergedDeduped = deduplicateCorroboratedSources([
        ...String(prev.corroborated_sources || "").split("|").map((s) => s.trim()).filter(Boolean),
        ...rawRowSources
      ]);
      const prevIngMs = parseKsaSortableToMs(prev.ingested_at_ksa);
      const curIngMs = parseKsaSortableToMs(row.ingested_at_ksa);
      const prevLastMs = parseKsaSortableToMs(prev.last_seen_ksa);
      const curLastMs = parseKsaSortableToMs(row.last_seen_ksa || row.ingested_at_ksa);

      dedupedByFp.set(fp, {
        ...prev,
        ingested_at_ksa: curIngMs > 0 && (prevIngMs === 0 || curIngMs < prevIngMs) ? row.ingested_at_ksa : prev.ingested_at_ksa,
        last_seen_ksa: curLastMs > prevLastMs ? (row.last_seen_ksa || row.ingested_at_ksa) : prev.last_seen_ksa,
        severity: Math.max(Number(prev.severity) || 2, Number(row.severity) || 2),
        source_tier: tierRank(row.source_tier) < tierRank(prev.source_tier)
          ? normalizeSourceTier(row.source_tier, "T2")
          : prev.source_tier,
        corroboration_count: Math.max(1, mergedDeduped.count || 1),
        corroborated_sources: mergedDeduped.sources.join(" | "),
        title_ar: prev.title_ar || row.title_ar || "",
        summary_ar: (row.summary_ar || "").length > (prev.summary_ar || "").length ? row.summary_ar : prev.summary_ar,
        source_url: prev.source_url || row.source_url || ""
      });
    }
  }

  const cleanEvents = [...dedupedByFp.values()].sort(
    (a, b) =>
      parseKsaSortableToMs(a.published_at_ksa || a.ingested_at_ksa) -
      parseKsaSortableToMs(b.published_at_ksa || b.ingested_at_ksa)
  );
  const eventsAfter = cleanEvents.length;
  const duplicateEventsRemoved = Math.max(0, eventsBefore - eventsAfter);

  writeFileSync(eventsPath, serializeCsv(EVENTS_LEDGER_HEADERS, cleanEvents), "utf8");

  // -------------------------------------------------------------------------
  // 2. Prune corrupted fallback whipsaw rows in runs_history.csv & backfill MA7
  // -------------------------------------------------------------------------
  const rawRunRows = existsSync(runsPath)
    ? parseCsv(readFileSync(runsPath, "utf8"))
    : [];
  const runsBefore = rawRunRows.length;

  const sortedRawRuns = [...rawRunRows]
    .filter((r) => r.run_id)
    .sort((a, b) => new Date(a.timestamp_utc || 0).getTime() - new Date(b.timestamp_utc || 0).getTime());

  const cleanRuns = [];
  let corruptedRunsPruned = 0;
  for (let i = 0; i < sortedRawRuns.length; i++) {
    const row = sortedRawRuns[i];
    const g = Number(row.global_tension);
    const prevClean = cleanRuns.length > 0 ? cleanRuns[cleanRuns.length - 1] : null;
    const isSuddenHeuristic70Drop =
      g === 70 &&
      prevClean &&
      Math.abs(Number(prevClean.global_tension) - 70) >= 15 &&
      (String(row.models_used || "").includes("heuristic") || Number(row.verified_count) === 0);

    if (isCorruptedFallbackRun(row) || isSuddenHeuristic70Drop) {
      corruptedRunsPruned += 1;
      continue;
    }

    const normalizedRow = {
      run_id: row.run_id,
      timestamp_ksa: row.timestamp_ksa || formatKsaSortable(row.timestamp_utc),
      timestamp_utc: row.timestamp_utc || nowIso,
      run_mode: row.run_mode || EXECUTION_MODES.SCHEDULED_BRIEF,
      score_status: row.score_status || "live_anchored",
      global_tension: Number.isFinite(g) ? Math.round(g) : 55,
      gulf_tension: Number.isFinite(Number(row.gulf_tension))
        ? Math.round(Number(row.gulf_tension))
        : (Number.isFinite(g) ? Math.round(g) : 55),
      tension_delta: prevClean ? (Math.round(g) - prevClean.global_tension) : 0,
      api_tier_mode: row.api_tier_mode || "free_gen4",
      models_used: row.models_used || "gemini-helium",
      verified_count: Number(row.verified_count) || 0,
      dropped_stale_count: Number(row.dropped_stale_count) || 0,
      new_events_count: Number(row.new_events_count) || 0,
      top_hotspots: row.top_hotspots || "",
      executive_summary_ar: row.executive_summary_ar || ""
    };

    const windowRuns = [
      ...cleanRuns.map((r) => ({
        timestampUtc: r.timestamp_utc,
        globalTension: r.global_tension,
        gulfTension: r.gulf_tension
      })),
      {
        timestampUtc: normalizedRow.timestamp_utc,
        globalTension: normalizedRow.global_tension,
        gulfTension: normalizedRow.gulf_tension
      }
    ];
    const { ma7Global, ma7Gulf } = compute7DayBaselines(windowRuns);
    normalizedRow.ma7_global = ma7Global;
    normalizedRow.ma7_gulf = ma7Gulf;
    cleanRuns.push(normalizedRow);
  }

  writeFileSync(runsPath, serializeCsv(RUNS_HISTORY_HEADERS, cleanRuns), "utf8");

  // -------------------------------------------------------------------------
  // 3. Expire stale PENDING forecasts (> horizonHours + 24h) & enforce <= 8 cap
  // -------------------------------------------------------------------------
  const rawForecastRows = existsSync(forecastsPath)
    ? parseCsv(readFileSync(forecastsPath, "utf8"))
    : [];
  const forecastsBefore = rawForecastRows.length;
  let staleForecastsExpired = 0;

  const updatedForecasts = rawForecastRows.map((row) => {
    const status = String(row.status || "PENDING").toUpperCase().trim();
    const horizon = Math.max(6, Number(row.horizon_hours) || 48);
    const createdMs = new Date(row.created_at_utc || 0).getTime();
    const isAncientPending =
      status === "PENDING" &&
      Number.isFinite(createdMs) &&
      createdMs > 0 &&
      nowMs > createdMs + (horizon + 24) * 3600 * 1000;

    if (isAncientPending) {
      staleForecastsExpired += 1;
      return {
        forecast_id: row.forecast_id,
        created_at_ksa: row.created_at_ksa || "",
        created_at_utc: row.created_at_utc || "",
        horizon_hours: horizon,
        region: row.region || "mena",
        confidence: Number(row.confidence) || 70,
        status: "EXPIRED_UNGRADED",
        actor: row.actor || "",
        claim: row.claim || "",
        claim_en: row.claim_en || "",
        falsification_condition: row.falsification_condition || "",
        evidence_url: row.evidence_url || "",
        graded_at_ksa: nowKsaSortable
      };
    }

    return {
      forecast_id: row.forecast_id,
      created_at_ksa: row.created_at_ksa || "",
      created_at_utc: row.created_at_utc || "",
      horizon_hours: horizon,
      region: row.region || "mena",
      confidence: Number(row.confidence) || 70,
      status,
      actor: row.actor || "",
      claim: row.claim || "",
      claim_en: row.claim_en || "",
      falsification_condition: row.falsification_condition || "",
      evidence_url: row.evidence_url || "",
      graded_at_ksa: row.graded_at_ksa || ""
    };
  });

  // Also expire vague/legacy filler PENDING rows or overflow above MAX_OPEN_FORECASTS (8)
  const remainingPendingIndices = [];
  for (let i = 0; i < updatedForecasts.length; i++) {
    const fc = updatedForecasts[i];
    if (fc.status !== "PENDING") continue;
    if (isVagueFillerForecast(fc.claim, fc.claim_en) || isLegacyFillerForecast(fc.claim, fc.claim_en)) {
      fc.status = "EXPIRED_UNGRADED";
      fc.graded_at_ksa = nowKsaSortable;
      staleForecastsExpired += 1;
    } else {
      remainingPendingIndices.push(i);
    }
  }
  if (remainingPendingIndices.length > MAX_OPEN_FORECASTS) {
    const overflowCount = remainingPendingIndices.length - MAX_OPEN_FORECASTS;
    for (let k = 0; k < overflowCount; k++) {
      const idx = remainingPendingIndices[k];
      updatedForecasts[idx].status = "EXPIRED_UNGRADED";
      updatedForecasts[idx].graded_at_ksa = nowKsaSortable;
      staleForecastsExpired += 1;
    }
  }

  const pendingAfter = updatedForecasts.filter((f) => f.status === "PENDING").length;
  writeFileSync(forecastsPath, serializeCsv(FORECASTS_LEDGER_HEADERS, updatedForecasts), "utf8");

  // -------------------------------------------------------------------------
  // 4. Rebuild cumulative-memory.json & initialize calibration-memory.json
  // -------------------------------------------------------------------------
  const rebuiltMemory = loadCumulativeMemory(archiveDir);
  const fullMem = {
    schema_version: "3.5.1",
    updated_at: nowIso,
    updated_at_ksa: formatKsaDateTime(nowIso),
    totalRuns: cleanRuns.length,
    ...rebuiltMemory,
    stats: {
      runsCount: cleanRuns.length,
      eventsLedgerCount: eventsAfter,
      forecastsCount: forecastsBefore,
      gradedForecastsCount: rebuiltMemory.gradedForecastsCount,
      pendingForecasts: pendingAfter,
      expiredForecasts: updatedForecasts.filter((f) => f.status === "EXPIRED_UNGRADED").length
    }
  };
  writeFileSync(memoryPath, JSON.stringify(fullMem, null, 2) + "\n", "utf8");

  const existingCal = loadCalibrationMemory(archiveDir);
  const seedLessons = existingCal.lessons.length > 0
    ? []
    : [
        createCalibrationLesson({
          forecastId: "v35-baseline-01",
          outcome: "PARTIAL",
          biasPattern: "تضخم مؤشر التوتر أو هبوطه المفاجئ عند تعثر إحدى مراحل التوليد أو التفاعل مع الضجيج الإعلامي",
          ruleForFutureRuns: "تثبيت التغير الدوري ضمن نطاق مضبوط (±6 في القراءات المجدولة) وربطه بالوقائع الميدانية المزدوجة المصدر فقط.",
          createdAtUtc: nowIso
        }),
        createCalibrationLesson({
          forecastId: "v35-baseline-02",
          outcome: "PARTIAL",
          biasPattern: "إصدار توقعات عامة غير قابلة للتكذيب وتراكم توقعات معلقة بعد انتهاء مهلتها",
          ruleForFutureRuns: "تقييد التوقعات المفتوحة بحد أقصى 8 توقعات محددة الفاعل والعتبة والشرط القابل للتكذيب خلال 24-72 ساعة.",
          createdAtUtc: nowIso
        })
      ];

  const calibrationMem = updateCalibrationMemory(seedLessons, {
    archiveDir,
    forecastAccuracyPct: rebuiltMemory.forecastAccuracyPct,
    nowIso
  });

  return {
    eventsBefore,
    eventsAfter,
    duplicateEventsRemoved,
    outletDoublesFixed,
    runsBefore,
    runsAfter: cleanRuns.length,
    corruptedRunsPruned,
    forecastsBefore,
    staleForecastsExpired,
    pendingAfter,
    ma7Global: rebuiltMemory.ma7Global,
    ma7Gulf: rebuiltMemory.ma7Gulf,
    calibrationLessonsCount: calibrationMem.lessons.length
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const summary = migrateV35Archive();
  console.log("[marsad:migrate-v35] Archive migration complete:", JSON.stringify(summary, null, 2));
}
