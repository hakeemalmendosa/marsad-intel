import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARCHIVE_DIR,
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  EXECUTION_MODES,
  LATEST_JSON_PATH,
  LEGACY_MEMORY_JSON_PATH,
  LATEST_CSV_PATH,
  computeCanonicalMetrics,
  getConfiguredModelChain,
  isValidGeminiModel,
  formatKsaDateTime,
  formatKsaShortTime,
  formatKsaSortable,
  computeAgeMinutes,
  getFreshnessTag,
  normalizeSourceTier,
  createVerifiedEvent,
  createRunSnapshot,
  createForecastRecord
} from "./schema.mjs";
import {
  fetchRssFeed,
  fetchGdeltArticles,
  filterNoiseItems,
  filterStaleAndUndatedItems,
  isWithinAgeDays,
  MAX_BREAKING_AGE_HOURS,
  MAX_THINK_TANK_AGE_DAYS
} from "./lib/rss.mjs";
import {
  deduplicateAndCluster,
  postAiSemanticDedupe,
  selectDistinctTopHotspots,
  tagDeltaAgainstArchive
} from "./lib/dedupe.mjs";
import { loadGazetteer, geocodeText, classifyCategory, estimateSeverity } from "./lib/geo.mjs";
import { filterRealistRelevance, applyGeoGuard } from "./lib/geoGuard.mjs";
import {
  resolveExecutionDecision,
  recordScheduledSlotRun,
  detectFlashCrisis,
  recordAlertedFlashes
} from "./lib/flashDetector.mjs";
import {
  runThreePassGen4Pipeline,
  enforceUrlGatekeeper,
  updateMemory
} from "./lib/gemini.mjs";
import {
  fetchHardSignals,
  persistHardSignalsHistory
} from "./lib/hardSignals.mjs";
import { loadAllDossiers } from "./lib/dossiers.mjs";
import {
  DEFAULT_GROQ_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  MAX_V5_INPUT_EVENTS,
  MAX_V5_INPUT_TOKENS,
  TARGET_V5_INPUT_TOKENS,
  runUnifiedV5Pipeline
} from "./lib/v5Engine.mjs";
import {
  appendControlTowerIndex,
  appendPerformanceLog,
  formatKsaControlStamp,
  redactSecrets
} from "./sync-drive.mjs";
import {
  loadCalibrationMemory,
  loadCumulativeMemory,
  loadKnownCanonicalUrlHashes,
  readForecastsLedger,
  readRunsHistory,
  updateCalibrationMemory,
  updateCumulativeArchive
} from "./lib/archive.mjs";
import { eventsToCsv } from "./lib/csv.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SOURCES_PATH = join(__dirname, "sources.json");

export const MAX_ACTIVE_EVENTS = 60;
const MAX_THINK_TANK_ITEMS = 24;
const TIER_RANK = { T1: 1, T2: 2, T3: 3 };

export function parseCliMode(argv = process.argv, envMode = process.env.RUN_MODE_INPUT) {
  for (const arg of argv || []) {
    if (String(arg).startsWith("--mode=")) {
      return String(arg).slice("--mode=".length).trim().toLowerCase();
    }
  }
  return String(envMode || "auto").trim().toLowerCase();
}

export function parseDryRunFlag(argv = process.argv, envFlag = process.env.DRY_RUN) {
  if ((argv || []).some((arg) => arg === "--dry-run" || arg === "--dry-run=true")) {
    return true;
  }
  return String(envFlag || "").trim().toLowerCase() === "true";
}

function writeGithubOutput(pairs = {}, { dryRun = false } = {}) {
  const outPath = process.env.GITHUB_OUTPUT;
  if (!outPath) return;
  try {
    const safePairs = dryRun ? { ...pairs, dry_run: "true" } : pairs;
    const lines =
      Object.entries(safePairs)
        .map(([k, v]) => `${k}=${String(v ?? "").replace(/\r?\n/g, " ")}`)
        .join("\n") + "\n";
    appendFileSync(outPath, lines, "utf8");
  } catch (err) {
    console.warn(`[Marsad v5.0] Failed to write GITHUB_OUTPUT: ${err.message}`);
  }
}

export function formatStepSummaryMarkdown({
  status = "success",
  runMode = "",
  dryRun = false,
  modelUsed = "none",
  provider = "none",
  elapsedSec = 0,
  hardSignals = null,
  canonicalMetrics = null,
  dossiersUpdated = [],
  estimatedInputTokens = 0,
  telegramSent = "pending",
  modelErrors = []
} = {}) {
  const brent = hardSignals?.oil?.brent !== null && hardSignals?.oil?.brent !== undefined
    ? `$${Number(hardSignals.oil.brent).toFixed(2)}`
    : "N/A";
  const aisCnt = hardSignals?.hormuz?.dailyAisCount;
  const aisBase = hardSignals?.hormuz?.dailyAisBaseline;
  const aisPct =
    hardSignals?.hormuz?.dailyAisPctOfPeacetime ??
    (Number.isFinite(Number(aisCnt)) && Number(aisBase) > 0
      ? Math.round((Number(aisCnt) / Number(aisBase)) * 100)
      : null);
  const ukmtoPct = hardSignals?.hormuz?.throughputPct;
  const hormuzParts = [];
  if (aisCnt !== null && aisCnt !== undefined) {
    hormuzParts.push(`${aisCnt}/day AIS${aisPct !== null && aisPct !== undefined ? ` (${Math.round(aisPct)}%)` : ""}`);
  }
  if (ukmtoPct !== null && ukmtoPct !== undefined) {
    hormuzParts.push(`UKMTO: ${Math.round(ukmtoPct)}%`);
  }
  const hormuz = hormuzParts.length ? hormuzParts.join(" • ") : "N/A";
  const ins = hardSignals?.insurance?.multiple ? `${hardSignals.insurance.multiple}x` : "N/A";
  const icon = status === "kill_switch" ? "🛑" : status === "watchdog_silent" ? "💤" : "✅";

  const lines = [
    `## ${icon} Marsad Intel v5.0.1 — Run Summary`,
    "",
    "| Field | Value |",
    "|---|---|",
    `| **Status** | \`${status}\` ${dryRun ? "(dry_run)" : ""} |`,
    `| **Run Mode** | \`${runMode}\` |`,
    `| **Model Used** | \`${provider}/${modelUsed}\` |`,
    `| **Duration** | \`${elapsedSec}s\` |`,
    `| **Prompt Budget** | \`${estimatedInputTokens} tokens\` (target <= ${TARGET_V5_INPUT_TOKENS}, ceiling ${MAX_V5_INPUT_TOKENS}; v5.0 baseline: 11,148) |`,
    `| **Hard Signals Health** | \`${hardSignals?.health || "N/A"}\` (Brent: ${brent} • Hormuz: ${hormuz} • Insurance: ${ins}) |`,
    `| **Canonical Tension** | Gulf \`${canonicalMetrics?.gulf_score ?? "—"}\` (7d avg \`${canonicalMetrics?.gulf_7d_avg ?? "—"}\`) • Global \`${canonicalMetrics?.global_score ?? "—"}\` • Verified \`${canonicalMetrics?.verified_count ?? 0}\` |`,
    `| **Dossiers Updated** | ${dossiersUpdated.length ? dossiersUpdated.map((d) => `\`${d}\``).join(", ") : "None (no corroborated structural shift)"} |`,
    `| **Telegram Dispatch** | \`${telegramSent}\` |`
  ];

  if (Array.isArray(modelErrors) && modelErrors.length > 0) {
    lines.push("", "### Model Errors / Failover Trace");
    for (const e of modelErrors.slice(0, 14)) {
      lines.push(`- \`${e.tier || "v5"}\` → \`${e.model}\` (HTTP ${e.status ?? 0}): ${redactSecrets(e.reason || "")}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function appendStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath || !markdown) return;
  try {
    appendFileSync(summaryPath, markdown + "\n", "utf8");
  } catch (err) {
    console.warn(`[Marsad v5.0] Failed to write GITHUB_STEP_SUMMARY: ${err.message}`);
  }
}

function readJsonIfValid(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function tierRank(tier) {
  return TIER_RANK[normalizeSourceTier(tier, "T2")] || 2;
}

function selectTopHotspotLabels(events = [], limit = 5) {
  return selectDistinctTopHotspots(events, limit)
    .map((ev) => {
      const loc = String(ev.location_display_ar || ev.location_ar || ev.location_en || ev.region || "").trim();
      return loc ? `${loc} (S${Number(ev.severity) || 2})` : String(ev.title_ar || "").slice(0, 40);
    })
    .filter(Boolean);
}

function deconflictCoordinates(events) {
  const seen = new Map();
  return events.map((ev) => {
    const key = `${Number(ev.lat).toFixed(2)},${Number(ev.lng).toFixed(2)}`;
    const count = seen.get(key) || 0;
    seen.set(key, count + 1);
    if (count === 0) return ev;
    const angle = count * 2.39996;
    const radius = Math.min(0.42, 0.11 * Math.sqrt(count));
    const lat = Number((ev.lat + Math.sin(angle) * radius).toFixed(4));
    const lng = Number((ev.lng + Math.cos(angle) * radius).toFixed(4));
    return { ...ev, lat, lng };
  });
}

function attachConnectedIds(events, connections) {
  const map = new Map();
  for (const conn of connections || []) {
    if (!conn?.id) continue;
    if (conn.from_event_id) {
      if (!map.has(conn.from_event_id)) map.set(conn.from_event_id, []);
      map.get(conn.from_event_id).push(conn.id);
    }
    if (conn.to_event_id) {
      if (!map.has(conn.to_event_id)) map.set(conn.to_event_id, []);
      map.get(conn.to_event_id).push(conn.id);
    }
  }
  return events.map((ev) => {
    const ids = map.get(ev.id) || map.get(ev.eventId) || [];
    return {
      ...ev,
      connection_ids: ids,
      connected_event_ids: ids
    };
  });
}

function buildChokepointsState(gazetteer, events = []) {
  return (gazetteer?.chokepoints || []).map((cp) => {
    const related = events.filter(
      (ev) =>
        !ev.excludeFromMap &&
        (ev.chokepoint_id === cp.id ||
          ev.impact_location?.id === cp.id ||
          Math.hypot(Number(ev.lat) - cp.lat, Number(ev.lng) - cp.lng) < 4.5)
    );
    const maxSev = related.reduce((m, e) => Math.max(m, Number(e.severity) || 1), 1);
    return {
      id: cp.id,
      name_ar: cp.name_ar,
      name_en: cp.name_en,
      lat: cp.lat,
      lng: cp.lng,
      region: cp.region,
      strategic_flow_ar: cp.strategic_flow_ar,
      strategic_flow_en: cp.strategic_flow_en,
      active_events_count: related.length,
      alert_level: maxSev >= 4 ? "elevated" : related.length > 0 ? "watch" : "normal"
    };
  });
}

function clusterToDeterministicEvent(cluster, nowIso, nowMs) {
  const lead = cluster.lead || {};
  return createVerifiedEvent(
    {
      id: cluster.cluster_id,
      eventId: cluster.cluster_id,
      fingerprint: cluster.fingerprint,
      title: lead.title || "",
      title_ar: lead.lang === "ar" ? lead.title : lead.title || "",
      title_en: lead.title || "",
      summary_ar: lead.lang === "ar" ? lead.snippet || lead.title : lead.snippet || lead.title,
      summary_en: lead.snippet || lead.title || "",
      snippet: lead.snippet || "",
      category: lead.category || "geopolitics",
      severity: Number(lead.severity) || 3,
      region: lead.region || "global",
      location_id: lead.location_id || "global",
      location_ar: lead.location_ar || "دولي",
      location_en: lead.location_en || "Global",
      location_display_ar: lead.location_display_ar || lead.location_ar || "دولي",
      location_display_en: lead.location_display_en || lead.location_en || "Global",
      origin_location: lead.origin_location || null,
      impact_location: lead.impact_location || null,
      is_gulf_impact: Boolean(lead.is_gulf_impact),
      is_kinetic: Boolean(lead.is_kinetic),
      is_opinion: Boolean(lead.is_opinion),
      is_chokepoint: Boolean(lead.is_chokepoint),
      chokepoint_id: lead.chokepoint_id || null,
      lat: lead.lat,
      lng: lead.lng,
      sourceName: lead.source_ar || lead.source_en || "Source",
      sourceTier: cluster.sourceTier || lead.sourceTier || "T2",
      sourceUrl: lead.url || cluster.sources?.[0]?.url || "",
      corroborationCount: cluster.corroborationCount || cluster.source_count || 1,
      corroboratedSources: cluster.corroboratedSources || [],
      sources: cluster.sources || [],
      publishedAtUtc: cluster.publishedAtUtc || cluster.published_at || nowIso,
      ingestedAtUtc: nowIso,
      isNewSinceLastRun: cluster.isNewSinceLastRun,
      deltaStatus: cluster.deltaStatus,
      geoValidated: lead.geoValidated,
      geoCorrected: lead.geoCorrected,
      excludeFromMap: Boolean(lead.excludeFromMap),
      ai_enriched: false
    },
    nowMs
  );
}

export function curateThinkTankInsights(
  rawThinkTankItems,
  { nowMs = Date.now(), maxAgeDays = MAX_THINK_TANK_AGE_DAYS } = {}
) {
  const { kept: cleanTt } = filterNoiseItems(rawThinkTankItems);
  const seenUrls = new Set();
  const deduped = [];
  let staleDropped = 0;

  for (const item of cleanTt) {
    const publishedIso = item.publishedAtUtc ?? item.published_at ?? null;
    if (item.hasValidDate === false || !isWithinAgeDays(publishedIso, maxAgeDays, nowMs)) {
      staleDropped++;
      continue;
    }
    const cleanUrl = String(item.url || "").split("#")[0].replace(/\/$/, "");
    if (!cleanUrl || seenUrls.has(cleanUrl)) continue;
    seenUrls.add(cleanUrl);
    deduped.push({ ...item, publishedAtUtc: publishedIso, published_at: publishedIso });
  }

  deduped.sort(
    (a, b) => new Date(b.publishedAtUtc).getTime() - new Date(a.publishedAtUtc).getTime()
  );

  const perCenter = new Map();
  const western = [];
  const arabicMena = [];

  for (const item of deduped) {
    const count = perCenter.get(item.source_id) || 0;
    if (count >= 3) continue;
    perCenter.set(item.source_id, count + 1);
    if (item.region_bias === "arabic_mena") {
      arabicMena.push(item);
    } else {
      western.push(item);
    }
  }

  const interleaved = [];
  const maxLen = Math.max(western.length, arabicMena.length);
  for (let i = 0; i < maxLen && interleaved.length < MAX_THINK_TANK_ITEMS; i++) {
    if (arabicMena[i] && interleaved.length < MAX_THINK_TANK_ITEMS) interleaved.push(arabicMena[i]);
    if (western[i] && interleaved.length < MAX_THINK_TANK_ITEMS) interleaved.push(western[i]);
  }

  const ingestedAtUtc = new Date(nowMs).toISOString();
  const items = interleaved.map((item, idx) => {
    const ageMinutes =
      item.ageMinutes !== undefined && item.ageMinutes !== null
        ? item.ageMinutes
        : computeAgeMinutes(item.publishedAtUtc, nowMs);
    return {
      id: `tt-${idx + 1}`,
      center_id: item.source_id,
      center_ar: item.source_ar,
      center_en: item.source_en,
      sourceTier: normalizeSourceTier(item.sourceTier || item.source_tier, "T2"),
      region_bias: item.region_bias,
      lang: item.lang,
      title_ar: item.lang === "ar" ? item.title : `${item.source_ar}: ${item.title}`,
      title_en: item.title,
      snippet: item.snippet || "",
      takeaway_ar:
        item.lang === "ar"
          ? item.snippet || item.title
          : `قراءة من ${item.source_ar}: ${item.snippet || item.title}`.slice(0, 210),
      takeaway_en: item.snippet || item.title,
      url: item.url,
      published_at: item.publishedAtUtc,
      publishedAtUtc: item.publishedAtUtc,
      publishedAtKsa: item.publishedAtKsa || formatKsaDateTime(item.publishedAtUtc),
      publishedTimeKsaShort: item.publishedTimeKsaShort || formatKsaShortTime(item.publishedAtUtc),
      ingestedAtKsa: item.ingestedAtKsa || formatKsaDateTime(ingestedAtUtc),
      ageMinutes,
      freshness: item.freshness || getFreshnessTag(ageMinutes),
      ai_enriched: false
    };
  });

  return { items, staleDropped };
}

export async function runIngestion({
  cliMode = parseCliMode(),
  dryRun = parseDryRunFlag(),
  dryRunOutputPath = process.env.DRY_RUN_OUTPUT_PATH || "",
  forceDeep = process.env.FORCE_DEEP_BRIEF === "true" || process.argv.includes("--force-deep"),
  forceReports = process.env.FORCE_REPORTS === "true" || process.argv.includes("--force-reports"),
  apiKey = process.env.GEMINI_API_KEY || "",
  apiTier = process.env.MARSAD_API_TIER || "free",
  primaryModel = process.env.GEMINI_PRIMARY_MODEL || DEFAULT_PRIMARY_MODEL,
  fallbackModel = process.env.GEMINI_FALLBACK_MODEL || DEFAULT_FALLBACK_MODEL,
  fallbackModels = process.env.GEMINI_FALLBACK_MODELS || "",
  openRouterApiKey = process.env.OPENROUTER_API_KEY || "",
  openRouterModel = process.env.OPENROUTER_MODEL || "",
  openRouterModels = process.env.OPENROUTER_MODELS || "",
  groqApiKey = process.env.GROQ_API_KEY || "",
  groqModel = process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL,
  archiveDir = ARCHIVE_DIR,
  latestJsonPath = LATEST_JSON_PATH,
  legacyMemoryPath = LEGACY_MEMORY_JSON_PATH,
  latestCsvPath = LATEST_CSV_PATH,
  fetchImpl = fetch
} = {}) {
  const startedAt = new Date();
  const nowMs = startedAt.getTime();
  const sourcesConfig = JSON.parse(readFileSync(SOURCES_PATH, "utf8"));
  const gazetteer = loadGazetteer();
  const existingLatest = readJsonIfValid(latestJsonPath);
  const previousMemory = readJsonIfValid(legacyMemoryPath);
  const cumulativeMemory = loadCumulativeMemory(archiveDir);
  const calibrationMemory = loadCalibrationMemory(archiveDir);
  const runsHistory = readRunsHistory(archiveDir);
  const knownCanonicalHashes = loadKnownCanonicalUrlHashes(archiveDir);

  const decision = resolveExecutionDecision({ cliMode, nowMs, archiveDir });
  let effectiveRunMode = decision.mode;
  const activeSlot = decision.slot || null;

  // Fast catch-up exit (< 10s, ZERO LLM calls) if triggered by catch-up cron outside an unexecuted slot
  if (
    effectiveRunMode === EXECUTION_MODES.WATCHDOG_SILENT &&
    decision.reason === "slot_already_executed" &&
    process.env.CATCHUP_ONLY === "true"
  ) {
    console.log(
      `[Marsad v5.0] Catch-up slot ${activeSlot?.slotKey || "current"} already completed today — exiting in <1s with 0 LLM calls.`
    );
    writeGithubOutput(
      {
        run_mode: EXECUTION_MODES.WATCHDOG_SILENT,
        skip_full_pipeline: "true",
        SKIP_AI_AND_TELEGRAM: "true",
        ai_failed: "false",
        slot_key: activeSlot?.slotKey || ""
      },
      { dryRun }
    );
    appendStepSummary(
      formatStepSummaryMarkdown({
        status: "watchdog_silent",
        runMode: EXECUTION_MODES.WATCHDOG_SILENT,
        dryRun,
        elapsedSec: Math.round((Date.now() - nowMs) / 1000),
        telegramSent: "skipped (slot already completed)"
      })
    );
    return {
      skipped: true,
      runMode: EXECUTION_MODES.WATCHDOG_SILENT,
      skipFullPipeline: true,
      SKIP_AI_AND_TELEGRAM: true
    };
  }

  const modelChain = getConfiguredModelChain({ primaryModel, fallbackModel });
  const configuredPassModels = {
    pass1: modelChain[0],
    pass2: modelChain[1] || fallbackModel,
    pass3: openRouterApiKey ? openRouterModel : groqApiKey ? groqModel : null
  };

  console.log(
    `[Marsad v5.0] Mode decision: cliMode=${cliMode} -> initialMode=${effectiveRunMode} (reason=${decision.reason}, ksaHour=${activeSlot?.ksaHour ?? "?"}, slot=${activeSlot?.slotKey || "none"}, dryRun=${dryRun}, chain=${modelChain.join(" -> ")})`
  );

  const fetchOpts = {
    userAgent: sourcesConfig.userAgent,
    timeoutMs: sourcesConfig.timeoutMs || 10000,
    nowMs
  };

  const newsFeeds = sourcesConfig.feeds || [];
  const thinkTankFeeds = sourcesConfig.think_tanks || [];

  console.log(
    `[Marsad v5.0] Fetching ${newsFeeds.length} news RSS + GDELT 2.0 + ${thinkTankFeeds.length} think tanks + Hard Signals telemetry...`
  );

  const [newsSettled, gdeltSettled, ttSettled, hardSignals] = await Promise.all([
    Promise.allSettled(newsFeeds.map((f) => fetchRssFeed(f, fetchOpts))),
    Promise.allSettled([fetchGdeltArticles(sourcesConfig.gdelt, fetchOpts)]),
    Promise.allSettled(thinkTankFeeds.map((f) => fetchRssFeed(f, fetchOpts))),
    fetchHardSignals({ timeoutMs: 8000, fetchImpl, nowIso: startedAt.toISOString() })
  ]);

  console.log(
    `[Marsad v5.0 Hard Signals] health=${hardSignals.health} (${hardSignals.endpointsOk}/${hardSignals.endpointsTotal}) | Brent=$${hardSignals.oil?.brent ?? "N/A"} | Hormuz=${hardSignals.hormuz?.dailyAisCount ?? "N/A"}/d (${hardSignals.hormuz?.throughputPct ?? "N/A"}% UKMTO) | Insurance=${hardSignals.insurance?.multiple ?? "N/A"}x`
  );

  const rawNewsItems = [];
  const rawThinkTankItems = [];
  const feedHealth = [];

  for (const res of [...newsSettled, ...gdeltSettled]) {
    if (res.status === "fulfilled" && res.value) {
      feedHealth.push(res.value.health);
      if (Array.isArray(res.value.items)) rawNewsItems.push(...res.value.items);
    }
  }
  for (const res of ttSettled) {
    if (res.status === "fulfilled" && res.value) {
      feedHealth.push(res.value.health);
      if (Array.isArray(res.value.items)) rawThinkTankItems.push(...res.value.items);
    }
  }

  const newsHealth = feedHealth.filter((h) => !h.is_analysis && h.id !== sourcesConfig.gdelt.id);
  const ttHealth = feedHealth.filter((h) => h.is_analysis);
  const rssHealthyCount = newsHealth.filter((h) => h.status === "ok").length;
  const ttHealthyCount = ttHealth.filter((h) => h.status === "ok").length;
  const totalHealthyCount = feedHealth.filter((h) => h.status === "ok").length;

  console.log(
    `[Marsad v5.0] Health: ${rssHealthyCount}/${newsHealth.length} news RSS | ${ttHealthyCount}/${ttHealth.length} think tanks | raw news: ${rawNewsItems.length} | raw think tanks: ${rawThinkTankItems.length}`
  );

  if (rawNewsItems.length === 0) {
    if (existingLatest?.events?.length) {
      console.warn("[Marsad v5.0] WARNING: 0 news items fetched. Preserving existing valid latest.json.");
      writeGithubOutput(
        {
          run_mode: effectiveRunMode,
          skip_full_pipeline: "true",
          SKIP_AI_AND_TELEGRAM: "true",
          ai_failed: "false"
        },
        { dryRun }
      );
      return { preserved: true, eventsCount: existingLatest.events.length };
    }
    throw new Error("All news feeds failed and no existing latest.json is available.");
  }

  // Step 1: Strict pre-ingestion noise, undated, stale (> 48h), and Gulf/Saudi Realist Relevance Gate
  const { kept: noiseCleanNews, dropped: noiseDroppedCount } = filterNoiseItems(rawNewsItems);
  const {
    kept: datedNewsItems,
    droppedStale: droppedStaleCount,
    droppedUndated: droppedUndatedCount
  } = filterStaleAndUndatedItems(noiseCleanNews, {
    maxAgeHours: MAX_BREAKING_AGE_HOURS,
    nowMs
  });

  const relevanceResult = filterRealistRelevance(datedNewsItems);
  const relevanceDroppedCount = relevanceResult.dropped;
  const cleanNewsItems =
    relevanceResult.kept.length >= 5 ? relevanceResult.kept : datedNewsItems.slice(0, 15);

  console.log(
    `[Marsad v5.0] Pre-filter: kept ${cleanNewsItems.length}/${rawNewsItems.length} (noise=${noiseDroppedCount}, stale=${droppedStaleCount}, undated=${droppedUndatedCount}, nonStrategic=${relevanceDroppedCount})`
  );

  if (cleanNewsItems.length === 0) {
    if (existingLatest?.events?.length) {
      console.warn("[Marsad v5.0] WARNING: 0 fresh strategic news items remained. Preserving existing latest.json.");
      writeGithubOutput(
        {
          run_mode: effectiveRunMode,
          skip_full_pipeline: "true",
          SKIP_AI_AND_TELEGRAM: "true",
          ai_failed: "false"
        },
        { dryRun }
      );
      return { preserved: true, eventsCount: existingLatest.events.length };
    }
    throw new Error("All fetched news items were filtered as noise, stale, or undated.");
  }

  // Step 2: Headline-first geolocation + GeoGuard deterministic impact-first validation + severity/category
  const geocodedRaw = cleanNewsItems.map((item) => {
    const geo = geocodeText(item.title, item.snippet, item.region_bias);
    const category = classifyCategory(`${item.title} ${item.snippet}`, item.default_lens);
    const severity = estimateSeverity(`${item.title} ${item.snippet}`, {
      isChokepoint: geo.is_chokepoint
    });
    return {
      ...item,
      ...geo,
      category,
      severity
    };
  });
  const preGeoGuard = applyGeoGuard(geocodedRaw);
  const enrichedRaw = preGeoGuard.events;

  // Step 3: Canonical-URL + cross-lingual 12h clustering BEFORE AI (top 35 highest-signal events)
  const clusters = deduplicateAndCluster(enrichedRaw, {
    similarityThreshold: 0.46,
    maxAgeHours: MAX_BREAKING_AGE_HOURS
  });

  const scoredClusters = clusters
    .map((cluster) => {
      const combinedText = cluster.sources.map((s) => `${s.title} ${s.snippet}`).join(" ");
      const boostedSeverity = estimateSeverity(combinedText, {
        sourceCount: cluster.corroborationCount || cluster.source_count,
        isChokepoint: cluster.lead.is_chokepoint
      });
      const recencyBoost =
        Math.max(
          0,
          24 - (nowMs - new Date(cluster.publishedAtUtc || cluster.published_at).getTime()) / 3600000
        ) / 24;
      const geoBoost =
        cluster.lead.match_precision === "headline"
          ? 1.8
          : cluster.lead.match_precision === "snippet"
            ? 0.6
            : 0;
      const tierBoost = cluster.sourceTier === "T1" ? 1.0 : cluster.sourceTier === "T2" ? 0.4 : 0;
      const gulfBoost = cluster.lead.is_gulf_impact ? 2.2 : 0;
      const priorityScore =
        boostedSeverity * 2.8 +
        (cluster.corroborationCount || cluster.source_count) * 1.5 +
        geoBoost +
        tierBoost +
        gulfBoost +
        recencyBoost;

      return {
        ...cluster,
        lead: { ...cluster.lead, severity: boostedSeverity },
        priorityScore
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, MAX_V5_INPUT_EVENTS)
    .map((c, i) => ({ ...c, cluster_id: `evt-${i + 1}` }));

  // Tag delta against canonical URL hashes BEFORE flash check
  const deltaTaggedClusters = tagDeltaAgainstArchive(scoredClusters, knownCanonicalHashes);

  // =========================================================================
  // ZERO-AI CRITICAL FLASH WATCHDOG (runs on non-scheduled hours)
  // =========================================================================
  if (effectiveRunMode === EXECUTION_MODES.WATCHDOG_SILENT) {
    const flashCheck = detectFlashCrisis(deltaTaggedClusters, { nowMs, archiveDir });
    if (!flashCheck.triggered) {
      const newCount = deltaTaggedClusters.filter((c) => c.isNewSinceLastRun).length;
      console.log(
        `[Marsad v5.0 WATCHDOG_SILENT] Heartbeat OK at ${formatKsaDateTime(startedAt)} — scanned ${deltaTaggedClusters.length} clusters (${newCount} new), 0 flash triggers. Exiting cleanly with 0 LLM calls.`
      );
      writeGithubOutput(
        {
          run_mode: EXECUTION_MODES.WATCHDOG_SILENT,
          skip_full_pipeline: "true",
          SKIP_AI_AND_TELEGRAM: "true",
          ai_failed: "false",
          hard_signals_health: hardSignals.health,
          slot_key: ""
        },
        { dryRun }
      );
      appendStepSummary(
        formatStepSummaryMarkdown({
          status: "watchdog_silent",
          runMode: EXECUTION_MODES.WATCHDOG_SILENT,
          dryRun,
          elapsedSec: Math.round((Date.now() - nowMs) / 1000),
          hardSignals,
          telegramSent: "skipped (watchdog quiet)"
        })
      );
      return {
        skipped: true,
        runMode: EXECUTION_MODES.WATCHDOG_SILENT,
        skipFullPipeline: true,
        SKIP_AI_AND_TELEGRAM: true,
        hardSignals,
        scannedClusters: deltaTaggedClusters.length,
        newClusters: newCount,
        flashTriggers: 0
      };
    }

    effectiveRunMode = EXECUTION_MODES.FLASH_CRISIS;
    if (!dryRun) {
      recordAlertedFlashes(flashCheck.triggeredClusters, { nowMs, archiveDir });
    }
    console.log(
      `[Marsad v5.0 FLASH_CRISIS] CRITICAL FLASH DETECTED (${flashCheck.triggeredClusters.length} corroborated trigger(s): ${flashCheck.reasons.join("; ")}). Promoting immediately to v5.0 pipeline!`
    );
  }

  // Step 4: Curate fresh (<= 7 days) Western & Arab Think-Tank reports
  const { items: curatedThinkTanks, staleDropped: staleThinkTanksDropped } = curateThinkTankInsights(
    rawThinkTankItems,
    { nowMs, maxAgeDays: MAX_THINK_TANK_AGE_DAYS }
  );

  // Step 5: Deterministic Single Source of Truth BEFORE AI call
  const deterministicRawEvents = deltaTaggedClusters.map((c) =>
    clusterToDeterministicEvent(c, startedAt.toISOString(), nowMs)
  );
  const preAiSemanticDeduped = postAiSemanticDedupe(deterministicRawEvents);
  const postGeoGuard = applyGeoGuard(preAiSemanticDeduped);
  const postGeoGuardMeta = {
    correctedCount: postGeoGuard.correctedCount || 0,
    excludedCount: postGeoGuard.excludedCount || 0
  };
  const preAiReadyEvents = tagDeltaAgainstArchive(postGeoGuard.events, knownCanonicalHashes);
  const chokepoints = buildChokepointsState(gazetteer, preAiReadyEvents);
  const canonicalMetrics = computeCanonicalMetrics({
    events: preAiReadyEvents,
    chokepoints,
    runsHistory,
    runMode: effectiveRunMode,
    nowIso: startedAt.toISOString()
  });

  console.log(
    `[Marsad v5.0 SSOT] Deterministic metrics locked BEFORE AI: verified=${canonicalMetrics.verified_count}, critical=${canonicalMetrics.critical_count}, high=${canonicalMetrics.high_count}, gulf=${canonicalMetrics.gulf_score} (7d=${canonicalMetrics.gulf_7d_avg}, Δ7d=${canonicalMetrics.gulf_delta_7d}), global=${canonicalMetrics.global_score} (7d=${canonicalMetrics.global_7d_avg}, Δ7d=${canonicalMetrics.global_delta_7d}), alert=${canonicalMetrics.alert_level}`
  );

  // Build exact raw URL whitelist BEFORE AI runs
  const urlWhitelist = new Set(
    [...cleanNewsItems, ...curatedThinkTanks].map((i) => i?.url).filter(Boolean)
  );

  // Step 6: Run v5.0 Lean 1-Pass Strategic Realism Pipeline with 3-Tier Free Failover
  const pipelineResult = await runUnifiedV5Pipeline({
    events: preAiReadyEvents,
    thinkTankInsights: curatedThinkTanks,
    canonicalMetrics,
    hardSignals,
    cumulativeMemory,
    calibrationLessons: calibrationMemory.lessons || [],
    runMode: effectiveRunMode,
    urlWhitelist,
    apiKey,
    primaryModel,
    fallbackModel,
    fallbackModels,
    openRouterApiKey,
    openRouterModel,
    openRouterModels,
    groqApiKey,
    groqModel,
    dryRun,
    nowMs,
    fetchImpl
  });

  // =========================================================================
  // v5.0 TOTAL-FAILURE KILL-SWITCH (Zero Fake Green Slop)
  // =========================================================================
  if (pipelineResult?.aiFailed) {
    const elapsedSec = Math.round((Date.now() - nowMs) / 1000);
    const diagnostics = {
      timestampUtc: new Date().toISOString(),
      timestampKsa: formatKsaDateTime(new Date()),
      runMode: effectiveRunMode,
      primaryModel,
      fallbackModel,
      hasOpenRouterKey: Boolean(openRouterApiKey),
      hasGroqKey: Boolean(groqApiKey),
      aiFailureReason: pipelineResult.aiFailureReason || "all_3_tiers_failed",
      modelErrors: (pipelineResult.modelErrors || []).slice(0, 15),
      liveDataPreserved: true,
      telegramBlocked: true
    };
    console.error(
      `[Marsad v5.0 KILL-SWITCH] Total AI failure (${elapsedSec}s) — aborting publish cleanly to protect live dashboard & Telegram:\n${JSON.stringify(diagnostics, null, 2)}`
    );
    writeGithubOutput(
      {
        run_mode: effectiveRunMode,
        skip_full_pipeline: "true",
        SKIP_AI_AND_TELEGRAM: "true",
        ai_failed: "true",
        model_used: "none",
        hard_signals_health: hardSignals.health,
        dossiers_updated: "none",
        slot_key: ""
      },
      { dryRun }
    );
    appendStepSummary(
      formatStepSummaryMarkdown({
        status: "kill_switch",
        runMode: effectiveRunMode,
        dryRun,
        modelUsed: "none (Kill-Switch)",
        provider: "failed",
        elapsedSec,
        hardSignals,
        canonicalMetrics,
        dossiersUpdated: [],
        estimatedInputTokens: pipelineResult.estimatedInputTokens || 0,
        telegramSent: "blocked (Kill-Switch)",
        modelErrors: pipelineResult.modelErrors || []
      })
    );
    return {
      aiFailed: true,
      killed: true,
      preserved: true,
      skipFullPipeline: true,
      SKIP_AI_AND_TELEGRAM: true,
      hardSignals,
      diagnostics,
      canonicalMetrics
    };
  }

  const finalThinkTanks = Array.isArray(pipelineResult.thinkTankInsights)
    ? pipelineResult.thinkTankInsights
    : curatedThinkTanks;

  // Step 7: Final coordinate deconfliction & connection attachment
  const rawAiEvents = Array.isArray(pipelineResult.events) ? pipelineResult.events : preAiReadyEvents;
  const positionedEvents = deconflictCoordinates(rawAiEvents);
  const deltaTaggedEvents = tagDeltaAgainstArchive(positionedEvents, knownCanonicalHashes);
  const connectedEvents = attachConnectedIds(deltaTaggedEvents, pipelineResult.connections || []);

  const normalizedEvents = connectedEvents.map((ev) => {
    const verified = createVerifiedEvent(
      {
        ...ev,
        ingestedAtUtc: startedAt.toISOString(),
        connected_event_ids: ev.connected_event_ids || ev.connection_ids || []
      },
      nowMs
    );
    return {
      ...verified,
      connection_ids: ev.connection_ids || verified.connected_event_ids || []
    };
  });

  // Step 8: Final URL Gatekeeper verification
  const rawForecastGrades = Array.isArray(pipelineResult.forecast_grades)
    ? pipelineResult.forecast_grades
    : [];
  const rawCoreDossiers = Array.isArray(pipelineResult.core_dossiers)
    ? pipelineResult.core_dossiers
    : [];

  const gatekeeper = enforceUrlGatekeeper({
    events: normalizedEvents,
    connections: pipelineResult.connections || [],
    forecastGrades: rawForecastGrades,
    coreDossiers: rawCoreDossiers,
    urlWhitelist
  });

  const finalEvents = normalizedEvents.map((ev) => {
    const safePrimaryUrl = ev.sourceUrl && urlWhitelist.has(ev.sourceUrl) ? ev.sourceUrl : "";
    return {
      ...ev,
      sourceUrl: safePrimaryUrl,
      urlVerified: Boolean(safePrimaryUrl && urlWhitelist.has(safePrimaryUrl))
    };
  });
  const finalConnections = pipelineResult.connections || [];
  const finalForecastGrades = rawForecastGrades.map((g) => ({
    ...g,
    evidenceUrl: g?.evidenceUrl && urlWhitelist.has(g.evidenceUrl) ? g.evidenceUrl : ""
  }));
  const finalCoreDossiers = rawCoreDossiers.map((ds) => ({
    ...ds,
    source_url: ds?.source_url && urlWhitelist.has(ds.source_url) ? ds.source_url : ""
  }));

  const verifiedUrlsCount = Number(gatekeeper?.verifiedUrlsCount ?? 0);
  const rejectedUrlsCount = Number(gatekeeper?.rejectedUrlsCount ?? 0);

  // Step 9: Normalize open forecasts
  const rawOpenForecasts = Array.isArray(pipelineResult.open_forecasts)
    ? pipelineResult.open_forecasts
    : [];
  const normalizedOpenForecasts = rawOpenForecasts
    .map((fc) =>
      createForecastRecord({
        ...fc,
        createdAtUtc: fc?.createdAtUtc || startedAt.toISOString(),
        createdAtKsa: fc?.createdAtKsa || formatKsaSortable(startedAt),
        evidenceUrl: fc?.evidenceUrl && urlWhitelist.has(fc.evidenceUrl) ? fc.evidenceUrl : ""
      })
    )
    .filter((fc) => Boolean(fc.claim && fc.actor && fc.falsificationCondition));

  // Step 10: Build RunSnapshot & telemetry strictly from canonicalMetrics
  const globalTension = canonicalMetrics.global_score;
  const gulfTension = canonicalMetrics.gulf_score;
  const ma7Global = canonicalMetrics.global_7d_avg;
  const ma7Gulf = canonicalMetrics.gulf_7d_avg;
  const tensionDelta = canonicalMetrics.global_delta_prev;
  const gulfTensionDelta = canonicalMetrics.gulf_delta_prev;
  const scoreStatus = "deterministic_v5";

  const modelsUsed = [pipelineResult.modelUsed].filter(Boolean);
  const passModels = {
    pass1: pipelineResult.modelUsed || null,
    pass2: pipelineResult.modelUsed || null,
    pass3: null
  };
  const passLatencies = pipelineResult.passLatencies || { pass1Ms: 0, pass2Ms: 0, pass3Ms: 0 };
  const apiTierMode = pipelineResult.apiTierMode || "free_v5_gemini";
  const aiMode = pipelineResult.aiMode || "gemini_live";
  const activeFastModel = pipelineResult.modelUsed || primaryModel;
  const activeDeepModel = pipelineResult.modelUsed || primaryModel;
  const newEventsCount = finalEvents.filter((e) => e.isNewSinceLastRun).length;
  const whatChangedSinceLastRun = pipelineResult.what_changed_since_last_run || {
    ar: "",
    en: "",
    bullets_ar: [],
    bullets_en: []
  };

  const completedAt = new Date();
  const elapsedSec = Math.round((completedAt.getTime() - nowMs) / 1000);
  const runSnapshot = createRunSnapshot({
    timestampUtc: completedAt.toISOString(),
    timestampKsa: formatKsaDateTime(completedAt),
    timestampKsaSortable: formatKsaSortable(completedAt),
    runMode: effectiveRunMode,
    slotKey: activeSlot?.slotKey || null,
    scoreStatus,
    globalTension,
    gulfTension,
    ma7Global,
    ma7Gulf,
    tensionDelta,
    modelsUsed,
    passModels,
    passLatencies,
    apiTierMode,
    verifiedCount: canonicalMetrics.verified_count,
    rejectedUrlsCount,
    droppedStaleCount: droppedStaleCount + droppedUndatedCount,
    newEventsCount,
    topHotspots: selectTopHotspotLabels(finalEvents.filter((e) => !e.excludeFromMap), 5),
    executiveSummaryAr: pipelineResult.bluf?.ar || pipelineResult.overall_synthesis?.ar || "",
    deltaSummaryAr: whatChangedSinceLastRun.ar || ""
  });

  const nextMemory = updateMemory(
    previousMemory,
    {
      tension_index: globalTension,
      gulf_tension: gulfTension,
      tension_delta: tensionDelta,
      overall_synthesis: pipelineResult.overall_synthesis,
      four_lenses: pipelineResult.four_lenses,
      calibration_review: pipelineResult.calibration_review
    },
    finalEvents,
    completedAt.toISOString()
  );

  const modelErrors = (Array.isArray(pipelineResult.modelErrors) ? pipelineResult.modelErrors : []).slice(0, 25);
  const livingDossiers = loadAllDossiers();
  const updatedDossierIds = pipelineResult.dossierUpdates?.updatedDossierIds || [];

  const payload = {
    meta: {
      schema_version: "5.0.0",
      project: "Marsad Intel (مرصد)",
      run_id: runSnapshot.runId,
      run_mode: effectiveRunMode,
      dry_run: Boolean(dryRun),
      slot_key: activeSlot?.slotKey || null,
      slot_label_ar: activeSlot?.labelAr || "الرصد الاستراتيجي الدوري",
      started_at: startedAt.toISOString(),
      updated_at: completedAt.toISOString(),
      updated_at_ksa: runSnapshot.timestampKsa,
      updated_time_ksa_short: formatKsaShortTime(completedAt),
      updated_at_ksa_sortable: runSnapshot.timestampKsaSortable,
      elapsed_sec: elapsedSec,
      window_hours: MAX_BREAKING_AGE_HOURS,
      think_tank_window_days: MAX_THINK_TANK_AGE_DAYS,
      events_count: canonicalMetrics.verified_count,
      new_events_count: newEventsCount,
      raw_items_count: rawNewsItems.length,
      noise_dropped_count: noiseDroppedCount,
      relevance_dropped_count: relevanceDroppedCount,
      geo_corrected_count: (preGeoGuard.correctedCount || 0) + (postGeoGuardMeta.correctedCount || 0),
      geo_excluded_count: postGeoGuardMeta.excludedCount || 0,
      dropped_stale_count: droppedStaleCount,
      dropped_undated_count: droppedUndatedCount,
      pre_dedupe_count: cleanNewsItems.length,
      post_dedupe_count: clusters.length,
      post_ai_dedupe_count: finalEvents.length,
      verified_urls_count: verifiedUrlsCount,
      rejected_urls_count: rejectedUrlsCount,
      sources_total: feedHealth.length,
      sources_healthy: totalHealthyCount,
      rss_total: newsHealth.length,
      rss_healthy: rssHealthyCount,
      think_tanks_total: ttHealth.length,
      think_tanks_healthy: ttHealthyCount,
      think_tank_insights_count: finalThinkTanks.length,
      stale_think_tanks_dropped: staleThinkTanksDropped
    },
    metrics: canonicalMetrics,
    hard_signals: hardSignals,
    dossiers: livingDossiers,
    dossier_updates: pipelineResult.dossierUpdates || { accepted: [], rejected: [], updatedDossierIds: [] },
    telemetry: {
      apiTierRequested: apiTier,
      apiTierMode,
      provider: pipelineResult.provider || "gemini",
      primaryModel,
      fallbackModel,
      activeFastModel,
      activeDeepModel,
      configuredPassModels,
      passModels,
      passLatencies,
      modelsUsed,
      aiMode,
      scoreStatus,
      aiFailed: false,
      estimatedInputTokens: pipelineResult.estimatedInputTokens || 0,
      selectedDossierIds: pipelineResult.selectedDossierIds || [],
      aiEnrichedCount: finalEvents.filter((e) => e.ai_enriched).length,
      aiDroppedCount: Number(pipelineResult.aiDroppedCount) || 0,
      chunksProcessed: 1,
      geminiOperations: 1,
      deepTriggerReason: effectiveRunMode,
      ranDeepThisCycle: true,
      deepUpdatedAt: startedAt.toISOString(),
      memoryCycles: nextMemory?.cycles_count || (cumulativeMemory?.runs?.length || 0) + 1,
      modelErrors
    },
    run_snapshot: runSnapshot,
    ai_failed: false,
    score_status: scoreStatus,
    alert_level: canonicalMetrics.alert_level,
    alert_header_ar: canonicalMetrics.alert_header_ar,
    alert_reason: canonicalMetrics.alert_reason,
    global_tension: globalTension,
    gulf_tension: gulfTension,
    ma7_global: ma7Global,
    ma7_gulf: ma7Gulf,
    tension_index: globalTension,
    tension_delta: tensionDelta,
    gulf_tension_delta: gulfTensionDelta,
    global_delta_7d: canonicalMetrics.global_delta_7d,
    gulf_delta_7d: canonicalMetrics.gulf_delta_7d,
    tension_level_ar: canonicalMetrics.tension_level_ar,
    tension_level_en: canonicalMetrics.tension_level_en,
    bluf: pipelineResult.bluf || { ar: "", en: "" },
    structural_caveat_ar: pipelineResult.structural_caveat_ar || "",
    core_dossiers: finalCoreDossiers,
    signposts_72h: pipelineResult.signposts_72h || [],
    what_changed_since_last_run: whatChangedSinceLastRun,
    overall_synthesis: pipelineResult.overall_synthesis || { ar: "", en: "" },
    four_lenses: pipelineResult.four_lenses || null,
    calibration_review: pipelineResult.calibration_review || null,
    calibration_lessons: pipelineResult.calibration_lessons || [],
    forecast_grades: finalForecastGrades,
    open_forecasts: normalizedOpenForecasts,
    feed_health: feedHealth,
    chokepoints,
    executive_brief: pipelineResult.executive_brief || [],
    macro_matrix: pipelineResult.macro_matrix || [],
    connections: finalConnections,
    think_tank_insights: finalThinkTanks,
    researchBriefs: finalThinkTanks,
    events: finalEvents
  };

  if (dryRun) {
    if (dryRunOutputPath) {
      mkdirSync(dirname(dryRunOutputPath), { recursive: true });
      writeFileSync(dryRunOutputPath, JSON.stringify(payload, null, 2), "utf8");
    }
    writeGithubOutput(
      {
        run_mode: effectiveRunMode,
        skip_full_pipeline: "false",
        SKIP_AI_AND_TELEGRAM: "true",
        ai_failed: "false",
        dry_run: "true",
        model_used: activeDeepModel,
        hard_signals_health: hardSignals.health,
        dossiers_updated: updatedDossierIds.join(",") || "none",
        slot_key: activeSlot?.slotKey || ""
      },
      { dryRun: true }
    );
    appendStepSummary(
      formatStepSummaryMarkdown({
        status: "dry_run_ok",
        runMode: effectiveRunMode,
        dryRun: true,
        modelUsed: activeDeepModel,
        provider: pipelineResult.provider || "gemini",
        elapsedSec,
        hardSignals,
        canonicalMetrics,
        dossiersUpdated: updatedDossierIds,
        estimatedInputTokens: pipelineResult.estimatedInputTokens || 0,
        telegramSent: "skipped (dry_run preview only)",
        modelErrors
      })
    );
    console.log(
      `[Marsad v5.0 DRY-RUN] Completed in ${elapsedSec}s without mutating prod or sending Telegram. model=${activeDeepModel}, tokens=${pipelineResult.estimatedInputTokens}, verified=${canonicalMetrics.verified_count}, gulf=${gulfTension}, global=${globalTension}, hardSignals=${hardSignals.health}`
    );
    return payload;
  }

  mkdirSync(archiveDir, { recursive: true });

  // Step 11: Update cumulative ledgers, hard signals history & self-calibration memory
  persistHardSignalsHistory(hardSignals, { archiveDir, dryRun: false });
  const archiveUpdate = updateCumulativeArchive(payload, { archiveDir });
  const latestForecastsLedger = readForecastsLedger(archiveDir);
  const updatedCalMem = updateCalibrationMemory(pipelineResult.calibration_lessons || [], {
    archiveDir,
    forecastsLedger: latestForecastsLedger,
    forecastAccuracyPct: archiveUpdate.forecastAccuracyPct,
    nowIso: completedAt.toISOString()
  });

  if (effectiveRunMode === EXECUTION_MODES.SCHEDULED_BRIEF && activeSlot?.slotKey) {
    recordScheduledSlotRun(activeSlot.slotKey, { nowMs, archiveDir });
  }

  payload.cumulative_summary = {
    runsCount: archiveUpdate.runsCount,
    eventsLedgerCount: archiveUpdate.eventsLedgerCount,
    forecastsCount: archiveUpdate.forecastsCount,
    forecastAccuracyPct: archiveUpdate.forecastAccuracyPct,
    forecastStats: archiveUpdate.forecastStats || archiveUpdate.memory?.forecastStats || null,
    baseline7dGlobal: archiveUpdate.memory?.ma7Global ?? ma7Global,
    baseline7dGulf: archiveUpdate.memory?.ma7Gulf ?? ma7Gulf,
    ma7Global: archiveUpdate.memory?.ma7Global ?? ma7Global,
    ma7Gulf: archiveUpdate.memory?.ma7Gulf ?? ma7Gulf,
    calibrationLessonsCount: updatedCalMem.lessons.length,
    latestCalibrationLesson: updatedCalMem.lessons[updatedCalMem.lessons.length - 1] || null,
    activeDossiers: archiveUpdate.memory?.activeDossiers || []
  };

  // Step 12: Persist latest.json, daily archive YYYY-MM-DD.json, legacy memory.json, and latest.csv
  const dateStamp = startedAt.toISOString().slice(0, 10);
  const archiveJsonPath = join(archiveDir, `${dateStamp}.json`);

  writeFileSync(latestJsonPath, JSON.stringify(payload, null, 2), "utf8");
  writeFileSync(archiveJsonPath, JSON.stringify(payload, null, 2), "utf8");
  if (nextMemory) {
    writeFileSync(legacyMemoryPath, JSON.stringify(nextMemory, null, 2), "utf8");
  }
  writeFileSync(latestCsvPath, eventsToCsv(finalEvents), "utf8");

  // Step 12b: Append redacted oversight telemetry to Control Tower Index & performance-log.jsonl
  try {
    const oversightDir = join(archiveDir, "oversight");
    const runRef = process.env.GITHUB_RUN_ID ? `CI #${process.env.GITHUB_RUN_NUMBER || process.env.GITHUB_RUN_ID}` : "Local Run";
    const shaRef = String(process.env.GITHUB_SHA || "local").slice(0, 7);
    const brierScore = archiveUpdate.forecastStats?.brierScore ?? null;
    appendControlTowerIndex(
      {
        timestampKsa: formatKsaControlStamp(completedAt),
        phaseOrRun: `${runRef} (${effectiveRunMode})`,
        status: "OK",
        modelAndTokens: `${pipelineResult.provider || "gemini"}/${activeDeepModel} (${pipelineResult.estimatedInputTokens || 0} tok)`,
        keyChanges: `Gulf ${gulfTension}/100, Global ${globalTension}/100, ${finalEvents.length} events, ${updatedDossierIds.length} dossier updates`,
        runtime: `${elapsedSec}s`,
        commitRef: shaRef
      },
      { oversightDir, dryRun: false }
    );
    appendPerformanceLog(
      {
        timestamp_utc: completedAt.toISOString(),
        timestamp_ksa: formatKsaControlStamp(completedAt),
        version: "5.0.1",
        phase_or_run: `${runRef} (${effectiveRunMode})`,
        status: "ok",
        duration_sec: elapsedSec,
        prompt_tokens: pipelineResult.estimatedInputTokens || 0,
        model_used: activeDeepModel,
        provider: pipelineResult.provider || "gemini",
        failover_trace: (modelErrors || []).slice(0, 12),
        hard_signals_health: hardSignals?.health || "unknown",
        brier_score: brierScore,
        commit_ref: shaRef
      },
      { oversightDir, dryRun: false }
    );
  } catch (err) {
    console.warn(`[Marsad v5.0.1] Oversight log append warning: ${err.message}`);
  }

  writeGithubOutput({
    run_mode: effectiveRunMode,
    skip_full_pipeline: "false",
    SKIP_AI_AND_TELEGRAM: "false",
    ai_failed: "false",
    dry_run: "false",
    model_used: activeDeepModel,
    hard_signals_health: hardSignals.health,
    dossiers_updated: updatedDossierIds.join(",") || "none",
    slot_key: activeSlot?.slotKey || ""
  });

  appendStepSummary(
    formatStepSummaryMarkdown({
      status: "success",
      runMode: effectiveRunMode,
      dryRun: false,
      modelUsed: activeDeepModel,
      provider: pipelineResult.provider || "gemini",
      elapsedSec,
      hardSignals,
      canonicalMetrics,
      dossiersUpdated: updatedDossierIds,
      estimatedInputTokens: pipelineResult.estimatedInputTokens || 0,
      telegramSent: "dispatched_next_step",
      modelErrors
    })
  );

  console.log(
    `[Marsad v5.0] Wrote ${finalEvents.length} events in ${elapsedSec}s (model=${activeDeepModel}, mode=${effectiveRunMode}, hardSignals=${hardSignals.health}, dossiersUpdated=${updatedDossierIds.length}), gulf=${gulfTension}/100 (7d=${ma7Gulf}), global=${globalTension}/100 (7d=${ma7Global})`
  );
  return payload;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runIngestion().catch((err) => {
    console.error("[Marsad v5.0] Ingestion failed:", err);
    process.exitCode = 1;
  });
}
