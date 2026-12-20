import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARCHIVE_DIR,
  EXECUTION_MODES,
  LATEST_JSON_PATH,
  LEGACY_MEMORY_JSON_PATH,
  LATEST_CSV_PATH,
  PAID_PASS_PLAN,
  FREE_PASS_PLAN,
  isAllowedGemini4Model,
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
  loadCalibrationMemory,
  loadCumulativeMemory,
  loadKnownCanonicalUrlHashes,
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

function writeGithubOutput(pairs = {}) {
  const outPath = process.env.GITHUB_OUTPUT;
  if (!outPath) return;
  try {
    const lines = Object.entries(pairs)
      .map(([k, v]) => `${k}=${String(v ?? "").replace(/\r?\n/g, " ")}`)
      .join("\n") + "\n";
    appendFileSync(outPath, lines, "utf8");
  } catch (err) {
    console.warn(`[Marsad v3.5] Failed to write GITHUB_OUTPUT: ${err.message}`);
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
  const sorted = [...(events || [])].sort((a, b) => {
    const sevDiff = (Number(b.severity) || 0) - (Number(a.severity) || 0);
    if (sevDiff !== 0) return sevDiff;
    const corrA = Number(a.corroborationCount ?? a.source_count ?? 1) || 1;
    const corrB = Number(b.corroborationCount ?? b.source_count ?? 1) || 1;
    if (corrB !== corrA) return corrB - corrA;
    return tierRank(a.sourceTier) - tierRank(b.sourceTier);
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
  forceDeep = process.env.FORCE_DEEP_BRIEF === "true" || process.argv.includes("--force-deep"),
  forceReports = process.env.FORCE_REPORTS === "true" || process.argv.includes("--force-reports"),
  apiKey = process.env.GEMINI_API_KEY || "",
  apiTier = process.env.MARSAD_API_TIER || "free",
  archiveDir = ARCHIVE_DIR
} = {}) {
  const startedAt = new Date();
  const nowMs = startedAt.getTime();
  const sourcesConfig = JSON.parse(readFileSync(SOURCES_PATH, "utf8"));
  const gazetteer = loadGazetteer();
  const existingLatest = readJsonIfValid(LATEST_JSON_PATH);
  const previousMemory = readJsonIfValid(LEGACY_MEMORY_JSON_PATH);
  const cumulativeMemory = loadCumulativeMemory(archiveDir);
  const calibrationMemory = loadCalibrationMemory(archiveDir);
  const knownCanonicalHashes = loadKnownCanonicalUrlHashes(archiveDir);

  const decision = resolveExecutionDecision({ cliMode, nowMs, archiveDir });
  let effectiveRunMode = decision.mode;
  const activeSlot = decision.slot || null;

  console.log(
    `[Marsad v3.5] Mode decision: cliMode=${cliMode} -> initialMode=${effectiveRunMode} (reason=${decision.reason}, ksaHour=${activeSlot?.ksaHour ?? "?"}, slot=${activeSlot?.slotKey || "none"})`
  );

  const configuredPlan = apiTier === "paid" ? PAID_PASS_PLAN : FREE_PASS_PLAN;
  const configuredPassModels = {
    pass1: configuredPlan.pass1.model,
    pass2: configuredPlan.pass2.model,
    pass3: configuredPlan.pass3.model
  };

  const fetchOpts = {
    userAgent: sourcesConfig.userAgent,
    timeoutMs: sourcesConfig.timeoutMs || 10000,
    nowMs
  };

  const newsFeeds = sourcesConfig.feeds || [];
  const thinkTankFeeds = sourcesConfig.think_tanks || [];

  console.log(
    `[Marsad v3.5] Fetching ${newsFeeds.length} news RSS + GDELT 2.0 + ${thinkTankFeeds.length} think-tank RSS feeds...`
  );

  const [newsSettled, gdeltSettled, ttSettled] = await Promise.all([
    Promise.allSettled(newsFeeds.map((f) => fetchRssFeed(f, fetchOpts))),
    Promise.allSettled([fetchGdeltArticles(sourcesConfig.gdelt, fetchOpts)]),
    Promise.allSettled(thinkTankFeeds.map((f) => fetchRssFeed(f, fetchOpts)))
  ]);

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
    `[Marsad v3.5] Health: ${rssHealthyCount}/${newsHealth.length} news RSS | ${ttHealthyCount}/${ttHealth.length} think tanks | raw news: ${rawNewsItems.length} | raw think tanks: ${rawThinkTankItems.length}`
  );

  if (rawNewsItems.length === 0) {
    if (existingLatest?.events?.length) {
      console.warn("[Marsad v3.5] WARNING: 0 news items fetched. Preserving existing valid latest.json.");
      writeGithubOutput({
        run_mode: effectiveRunMode,
        skip_full_pipeline: "true",
        SKIP_AI_AND_TELEGRAM: "true"
      });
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
  const cleanNewsItems = relevanceResult.kept.length >= 5
    ? relevanceResult.kept
    : datedNewsItems.slice(0, 15);

  console.log(
    `[Marsad v3.5] Pre-filter: kept ${cleanNewsItems.length}/${rawNewsItems.length} (noise=${noiseDroppedCount}, stale=${droppedStaleCount}, undated=${droppedUndatedCount}, nonStrategic=${relevanceDroppedCount})`
  );

  if (cleanNewsItems.length === 0) {
    if (existingLatest?.events?.length) {
      console.warn("[Marsad v3.5] WARNING: 0 fresh strategic news items remained. Preserving existing latest.json.");
      writeGithubOutput({
        run_mode: effectiveRunMode,
        skip_full_pipeline: "true",
        SKIP_AI_AND_TELEGRAM: "true"
      });
      return { preserved: true, eventsCount: existingLatest.events.length };
    }
    throw new Error("All fetched news items were filtered as noise, stale, or undated.");
  }

  // Step 2: Headline-first geolocation + GeoGuard deterministic sanity validation + severity/category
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

  // Step 3: Canonical-URL deduplication, corroboration, tier promotion & sha256 fingerprinting
  const clusters = deduplicateAndCluster(enrichedRaw, {
    similarityThreshold: 0.48,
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
        Math.max(0, 24 - (nowMs - new Date(cluster.publishedAtUtc || cluster.published_at).getTime()) / 3600000) /
        24;
      const geoBoost =
        cluster.lead.match_precision === "headline"
          ? 1.8
          : cluster.lead.match_precision === "snippet"
            ? 0.6
            : 0;
      const tierBoost = cluster.sourceTier === "T1" ? 1.0 : cluster.sourceTier === "T2" ? 0.4 : 0;
      const priorityScore =
        boostedSeverity * 2.8 +
        (cluster.corroborationCount || cluster.source_count) * 1.5 +
        geoBoost +
        tierBoost +
        recencyBoost;

      return {
        ...cluster,
        lead: { ...cluster.lead, severity: boostedSeverity },
        priorityScore
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, MAX_ACTIVE_EVENTS)
    .map((c, i) => ({ ...c, cluster_id: `evt-${i + 1}` }));

  // Tag delta against canonical URL hashes from events_ledger.csv BEFORE flash check
  const deltaTaggedClusters = tagDeltaAgainstArchive(scoredClusters, knownCanonicalHashes);

  // =========================================================================
  // ZERO-AI CRITICAL FLASH WATCHDOG (runs on non-scheduled hours)
  // =========================================================================
  if (effectiveRunMode === EXECUTION_MODES.WATCHDOG_SILENT) {
    const flashCheck = detectFlashCrisis(deltaTaggedClusters, { nowMs, archiveDir });
    if (!flashCheck.triggered) {
      const newCount = deltaTaggedClusters.filter((c) => c.isNewSinceLastRun).length;
      console.log(
        `[Marsad v3.5 WATCHDOG_SILENT] Heartbeat OK at ${formatKsaDateTime(startedAt)} — scanned ${deltaTaggedClusters.length} strategic clusters (${newCount} new), 0 flash crisis triggers. Exiting cleanly with 0 Gemini calls.`
      );
      writeGithubOutput({
        run_mode: EXECUTION_MODES.WATCHDOG_SILENT,
        skip_full_pipeline: "true",
        SKIP_AI_AND_TELEGRAM: "true",
        slot_key: ""
      });
      return {
        skipped: true,
        runMode: EXECUTION_MODES.WATCHDOG_SILENT,
        skipFullPipeline: true,
        SKIP_AI_AND_TELEGRAM: true,
        scannedClusters: deltaTaggedClusters.length,
        newClusters: newCount,
        flashTriggers: 0
      };
    }

    effectiveRunMode = EXECUTION_MODES.FLASH_CRISIS;
    recordAlertedFlashes(flashCheck.triggeredClusters, { nowMs, archiveDir });
    console.log(
      `[Marsad v3.5 FLASH_CRISIS] CRITICAL FLASH DETECTED (${flashCheck.triggeredClusters.length} corroborated trigger(s): ${flashCheck.reasons.join("; ")}). Promoting immediately to full 3-pass Gen-4 pipeline!`
    );
  }

  // Step 4: Curate fresh (<= 7 days) Western & Arab Think-Tank reports
  const { items: curatedThinkTanks, staleDropped: staleThinkTanksDropped } = curateThinkTankInsights(
    rawThinkTankItems,
    { nowMs, maxAgeDays: MAX_THINK_TANK_AGE_DAYS }
  );
  console.log(
    `[Marsad v3.5] Think Tanks: kept ${curatedThinkTanks.length} fresh pieces (dropped ${staleThinkTanksDropped} items > ${MAX_THINK_TANK_AGE_DAYS}d old or undated).`
  );

  // Step 5: Build exact raw URL whitelist BEFORE any AI pass runs
  const urlWhitelist = new Set(
    [...cleanNewsItems, ...curatedThinkTanks].map((i) => i?.url).filter(Boolean)
  );

  // Step 6: 3-Pass Gen-4 AI Pipeline (Realist Persona, Anchored Anti-Whipsaw, Self-Calibration)
  const pipelineResult = await runThreePassGen4Pipeline({
    clusters: deltaTaggedClusters,
    thinkTankInsights: curatedThinkTanks,
    cumulativeMemory,
    previousMemory,
    calibrationLessons: calibrationMemory.lessons || [],
    runMode: effectiveRunMode,
    urlWhitelist,
    apiKey,
    apiTier,
    forceDeep,
    forceReports,
    previousLatest: existingLatest,
    nowMs
  });

  const finalThinkTanks = Array.isArray(pipelineResult.thinkTankInsights)
    ? pipelineResult.thinkTankInsights
    : Array.isArray(pipelineResult.researchBriefs)
      ? pipelineResult.researchBriefs
      : curatedThinkTanks;

  // Step 7: Post-AI Semantic Deduplication + Post-AI GeoGuard + Coordinate Deconfliction + Canonical Archive Delta Tagging
  const rawAiEvents = Array.isArray(pipelineResult.events) ? pipelineResult.events : [];
  const dedupedEvents = postAiSemanticDedupe(rawAiEvents);
  const postGeoGuard = applyGeoGuard(dedupedEvents);
  const positionedEvents = deconflictCoordinates(postGeoGuard.events);
  const deltaTaggedEvents = tagDeltaAgainstArchive(positionedEvents, knownCanonicalHashes);
  const connectedEvents = attachConnectedIds(deltaTaggedEvents, pipelineResult.connections || []);

  // Normalize every event through the canonical v3.5 VerifiedEvent contract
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

  // Step 8: Deterministic Post-AI URL & Fact Gatekeeper (0 unverified URLs allowed)
  const rawForecastGrades = Array.isArray(pipelineResult.forecast_grades)
    ? pipelineResult.forecast_grades
    : Array.isArray(pipelineResult.forecastGrades)
      ? pipelineResult.forecastGrades
      : [];
  const rawCoreDossiers = Array.isArray(pipelineResult.core_dossiers) ? pipelineResult.core_dossiers : [];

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

  // Step 9: Normalize open forecasts via canonical ForecastRecord contract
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
    .filter((fc) => Boolean(fc.claim));

  // Step 10: Build RunSnapshot & telemetry strictly from Gemini 4-family metadata
  const globalTension = Math.max(
    15,
    Math.min(
      98,
      Math.round(
        Number(
          pipelineResult.global_tension ??
            pipelineResult.tension_index ??
            cumulativeMemory?.ma7Global ??
            55
        )
      )
    )
  );
  const gulfTension = Math.max(
    15,
    Math.min(
      98,
      Math.round(
        Number(
          pipelineResult.gulf_tension ??
            cumulativeMemory?.ma7Gulf ??
            globalTension
        )
      )
    )
  );
  const ma7Global = Math.round(
    Number(pipelineResult.ma7Global ?? cumulativeMemory?.ma7Global ?? globalTension)
  );
  const ma7Gulf = Math.round(
    Number(pipelineResult.ma7Gulf ?? cumulativeMemory?.ma7Gulf ?? gulfTension)
  );
  const tensionDelta = Math.round(Number(pipelineResult.tension_delta) || 0);
  const gulfTensionDelta = Math.round(Number(pipelineResult.gulf_tension_delta) || 0);
  const scoreStatus = String(pipelineResult.scoreStatus || "live_anchored");

  const passModels = {
    pass1: isAllowedGemini4Model(pipelineResult.passModels?.pass1)
      ? pipelineResult.passModels.pass1
      : null,
    pass2: isAllowedGemini4Model(pipelineResult.passModels?.pass2)
      ? pipelineResult.passModels.pass2
      : null,
    pass3: isAllowedGemini4Model(pipelineResult.passModels?.pass3)
      ? pipelineResult.passModels.pass3
      : null
  };
  const passLatencies = {
    pass1Ms: Number(pipelineResult.passLatencies?.pass1Ms) || 0,
    pass2Ms: Number(pipelineResult.passLatencies?.pass2Ms) || 0,
    pass3Ms: Number(pipelineResult.passLatencies?.pass3Ms) || 0
  };
  const rawModelsUsed = Array.isArray(pipelineResult.modelsUsed)
    ? pipelineResult.modelsUsed
    : [passModels.pass1, passModels.pass2, passModels.pass3];
  const modelsUsed = [...new Set(rawModelsUsed.filter((m) => isAllowedGemini4Model(m)))];

  const apiTierMode =
    pipelineResult.apiTierMode ||
    (modelsUsed.length > 0 ? "free_gen4" : "carried_forward");
  const aiMode =
    pipelineResult.aiMode ||
    (modelsUsed.length > 0 ? "gemini_live" : "carried_forward");

  const activeFastModel = passModels.pass1 || modelsUsed[0] || "carried_forward";
  const activeDeepModel = passModels.pass3 || passModels.pass2 || modelsUsed[0] || "carried_forward";
  const newEventsCount = finalEvents.filter((e) => e.isNewSinceLastRun).length;

  const whatChangedSinceLastRun = pipelineResult.what_changed_since_last_run || {
    ar: pipelineResult.calibration_review?.summary_ar || "",
    en: pipelineResult.calibration_review?.summary_en || "",
    bullets_ar: [],
    bullets_en: []
  };

  const completedAt = new Date();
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
    verifiedCount: finalEvents.length,
    rejectedUrlsCount,
    droppedStaleCount: droppedStaleCount + droppedUndatedCount,
    newEventsCount,
    topHotspots: selectTopHotspotLabels(finalEvents.filter((e) => !e.excludeFromMap), 5),
    executiveSummaryAr: pipelineResult.bluf?.ar || pipelineResult.overall_synthesis?.ar || "",
    deltaSummaryAr:
      whatChangedSinceLastRun.ar || pipelineResult.calibration_review?.summary_ar || ""
  });

  // Maintain backward-compatible memory.json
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

  const modelErrors = (Array.isArray(pipelineResult.modelErrors) ? pipelineResult.modelErrors : []).slice(
    0,
    25
  );

  const chokepoints = gazetteer.chokepoints.map((cp) => {
    const related = finalEvents.filter(
      (ev) =>
        !ev.excludeFromMap &&
        (ev.chokepoint_id === cp.id ||
          Math.hypot(ev.lat - cp.lat, ev.lng - cp.lng) < 4.5)
    );
    const maxSev = related.reduce((m, e) => Math.max(m, e.severity), 1);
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

  const payload = {
    meta: {
      schema_version: "3.5.0",
      project: "Marsad Intel (مرصد)",
      run_id: runSnapshot.runId,
      run_mode: effectiveRunMode,
      slot_key: activeSlot?.slotKey || null,
      slot_label_ar: activeSlot?.labelAr || "قراءة استراتيجية",
      started_at: startedAt.toISOString(),
      updated_at: completedAt.toISOString(),
      updated_at_ksa: runSnapshot.timestampKsa,
      updated_time_ksa_short: formatKsaShortTime(completedAt),
      updated_at_ksa_sortable: runSnapshot.timestampKsaSortable,
      window_hours: MAX_BREAKING_AGE_HOURS,
      think_tank_window_days: MAX_THINK_TANK_AGE_DAYS,
      events_count: finalEvents.length,
      new_events_count: newEventsCount,
      raw_items_count: rawNewsItems.length,
      noise_dropped_count: noiseDroppedCount,
      relevance_dropped_count: relevanceDroppedCount,
      geo_corrected_count: (preGeoGuard.correctedCount || 0) + (postGeoGuard.correctedCount || 0),
      geo_excluded_count: postGeoGuard.excludedCount || 0,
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
    telemetry: {
      apiTierRequested: apiTier,
      apiTierMode,
      activeFastModel,
      activeDeepModel,
      configuredFastModel: configuredPassModels.pass1,
      configuredDeepModel: configuredPassModels.pass2,
      configuredAuditModel: configuredPassModels.pass3,
      configuredPassModels,
      passModels,
      passLatencies,
      modelsUsed,
      aiMode,
      scoreStatus,
      aiEnrichedCount: finalEvents.filter((e) => e.ai_enriched).length,
      aiThinkTanksEnriched:
        pipelineResult.aiThinkTanksEnriched ??
        finalThinkTanks.filter((t) => t.ai_enriched).length,
      aiDroppedCount: Number(pipelineResult.aiDroppedCount) || 0,
      chunksProcessed: Number(pipelineResult.chunksProcessed) || 0,
      geminiOperations: Number(pipelineResult.operationsCount ?? pipelineResult.geminiOperations) || 0,
      deepTriggerReason: effectiveRunMode,
      ranDeepThisCycle: true,
      deepUpdatedAt: startedAt.toISOString(),
      memoryCycles: nextMemory?.cycles_count || (cumulativeMemory?.runs?.length || 0) + 1,
      modelErrors
    },
    run_snapshot: runSnapshot,
    score_status: scoreStatus,
    global_tension: globalTension,
    gulf_tension: gulfTension,
    ma7_global: ma7Global,
    ma7_gulf: ma7Gulf,
    tension_index: globalTension,
    tension_delta: tensionDelta,
    gulf_tension_delta: gulfTensionDelta,
    delta_justification_ar: pipelineResult.delta_justification_ar || "",
    tension_level_ar: pipelineResult.tension_level_ar || "مرتفع",
    tension_level_en: pipelineResult.tension_level_en || "Elevated",
    bluf: pipelineResult.bluf || { ar: pipelineResult.overall_synthesis?.ar || "", en: pipelineResult.overall_synthesis?.en || "" },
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

  mkdirSync(archiveDir, { recursive: true });

  // Step 11: Update cumulative append-only ledgers & self-calibration memory
  const archiveUpdate = updateCumulativeArchive(payload, { archiveDir });
  const updatedCalMem = updateCalibrationMemory(pipelineResult.calibration_lessons || [], {
    archiveDir,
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

  writeFileSync(LATEST_JSON_PATH, JSON.stringify(payload, null, 2), "utf8");
  writeFileSync(archiveJsonPath, JSON.stringify(payload, null, 2), "utf8");
  if (nextMemory) {
    writeFileSync(LEGACY_MEMORY_JSON_PATH, JSON.stringify(nextMemory, null, 2), "utf8");
  }
  writeFileSync(LATEST_CSV_PATH, eventsToCsv(finalEvents), "utf8");

  writeGithubOutput({
    run_mode: effectiveRunMode,
    skip_full_pipeline: "false",
    SKIP_AI_AND_TELEGRAM: "false",
    slot_key: activeSlot?.slotKey || ""
  });

  console.log(
    `[Marsad v3.5] Wrote ${finalEvents.length} events (mode=${effectiveRunMode}, new=${newEventsCount}, nonStrategic=${relevanceDroppedCount}, geoFixed=${payload.meta.geo_corrected_count}, rejectedUrls=${rejectedUrlsCount}), global=${globalTension}/100 (MA7=${ma7Global}), gulf=${gulfTension}/100 (MA7=${ma7Gulf}), status=${scoreStatus}, runs=${archiveUpdate.runsCount}, ledger=${archiveUpdate.eventsLedgerCount}, lessons=${updatedCalMem.lessons.length}`
  );
  return payload;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runIngestion().catch((err) => {
    console.error("[Marsad v3.5] Ingestion failed:", err);
    process.exitCode = 1;
  });
}
