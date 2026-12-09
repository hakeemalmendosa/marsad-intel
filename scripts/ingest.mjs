import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fetchRssFeed,
  fetchGdeltArticles,
  filterNoiseItems,
  isWithinAgeDays,
  MAX_THINK_TANK_AGE_DAYS
} from "./lib/rss.mjs";
import { deduplicateAndCluster, postAiSemanticDedupe } from "./lib/dedupe.mjs";
import { loadGazetteer, geocodeText, classifyCategory, estimateSeverity } from "./lib/geo.mjs";
import {
  DEFAULT_FAST_MODEL,
  DEFAULT_DEEP_MODEL,
  createModelSession,
  runFastTriage,
  runThinkTankSynthesis,
  runDeepBrief,
  shouldRunDeepBrief,
  updateMemory
} from "./lib/gemini.mjs";
import { eventsToCsv } from "./lib/csv.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");
const SOURCES_PATH = join(__dirname, "sources.json");
const DATA_DIR = join(ROOT_DIR, "site", "data");
const ARCHIVE_DIR = join(DATA_DIR, "archive");
const LATEST_JSON_PATH = join(DATA_DIR, "latest.json");
const MEMORY_JSON_PATH = join(DATA_DIR, "memory.json");
const LATEST_CSV_PATH = join(ARCHIVE_DIR, "latest.csv");

export const MAX_ACTIVE_EVENTS = 60;
const MAX_THINK_TANK_ITEMS = 24;

function readJsonIfValid(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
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
    if (!map.has(conn.from_event_id)) map.set(conn.from_event_id, []);
    if (!map.has(conn.to_event_id)) map.set(conn.to_event_id, []);
    map.get(conn.from_event_id).push(conn.id);
    map.get(conn.to_event_id).push(conn.id);
  }
  return events.map((ev) => ({
    ...ev,
    connection_ids: map.get(ev.id) || []
  }));
}

export function curateThinkTankInsights(rawThinkTankItems, { nowMs = Date.now(), maxAgeDays = MAX_THINK_TANK_AGE_DAYS } = {}) {
  const { kept: cleanTt } = filterNoiseItems(rawThinkTankItems);
  const seenUrls = new Set();
  const deduped = [];
  let staleDropped = 0;

  for (const item of cleanTt) {
    if (!isWithinAgeDays(item.published_at, maxAgeDays, nowMs)) {
      staleDropped++;
      continue;
    }
    const cleanUrl = String(item.url || "").split("#")[0].replace(/\/$/, "");
    if (!cleanUrl || seenUrls.has(cleanUrl)) continue;
    seenUrls.add(cleanUrl);
    deduped.push(item);
  }

  deduped.sort((a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime());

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

  const items = interleaved.map((item, idx) => ({
    id: `tt-${idx + 1}`,
    center_id: item.source_id,
    center_ar: item.source_ar,
    center_en: item.source_en,
    region_bias: item.region_bias,
    lang: item.lang,
    title_ar: item.lang === "ar" ? item.title : `${item.source_ar}: ${item.title}`,
    title_en: item.title,
    snippet: item.snippet || "",
    takeaway_ar: item.lang === "ar" ? (item.snippet || item.title) : `قراءة من ${item.source_ar}: ${item.snippet || item.title}`.slice(0, 210),
    takeaway_en: item.snippet || item.title,
    url: item.url,
    published_at: item.published_at,
    ai_enriched: false
  }));

  return { items, staleDropped };
}

export async function runIngestion({
  forceDeep = process.env.FORCE_DEEP_BRIEF === "true" || process.argv.includes("--force-deep"),
  forceReports = process.env.FORCE_REPORTS === "true" || process.argv.includes("--force-reports"),
  apiKey = process.env.GEMINI_API_KEY || "",
  fastModel = process.env.GEMINI_FAST_MODEL || DEFAULT_FAST_MODEL,
  deepModel = process.env.GEMINI_DEEP_MODEL || DEFAULT_DEEP_MODEL
} = {}) {
  const startedAt = new Date();
  const sourcesConfig = JSON.parse(readFileSync(SOURCES_PATH, "utf8"));
  const gazetteer = loadGazetteer();
  const existingLatest = readJsonIfValid(LATEST_JSON_PATH);
  const previousMemory = readJsonIfValid(MEMORY_JSON_PATH);

  const fetchOpts = {
    userAgent: sourcesConfig.userAgent,
    timeoutMs: sourcesConfig.timeoutMs || 10000
  };

  const newsFeeds = sourcesConfig.feeds || [];
  const thinkTankFeeds = sourcesConfig.think_tanks || [];

  console.log(
    `[Marsad v2.1] Fetching ${newsFeeds.length} news RSS + GDELT 2.0 + ${thinkTankFeeds.length} think-tank RSS feeds...`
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
    `[Marsad v2.1] Health: ${rssHealthyCount}/${newsHealth.length} news RSS | ${ttHealthyCount}/${ttHealth.length} think tanks | raw news: ${rawNewsItems.length} | raw think tanks: ${rawThinkTankItems.length}`
  );

  if (rawNewsItems.length === 0) {
    if (existingLatest?.events?.length) {
      console.warn("[Marsad v2.1] WARNING: 0 news items fetched. Preserving existing valid latest.json.");
      return { preserved: true, eventsCount: existingLatest.events.length };
    }
    throw new Error("All news feeds failed and no existing latest.json is available.");
  }

  // Step 1: Strict pre-ingestion noise filtering
  const { kept: cleanNewsItems, dropped: noiseDroppedCount } = filterNoiseItems(rawNewsItems);
  console.log(
    `[Marsad v2.1] Noise filter: kept ${cleanNewsItems.length}/${rawNewsItems.length} (dropped ${noiseDroppedCount} sports/crime/lifestyle items)`
  );

  // Step 2: Headline-first geolocation + calibrated severity + category
  const enrichedRaw = cleanNewsItems.map((item) => {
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

  // Step 3: Anti-misclustering deduplication & multi-source clustering
  const clusters = deduplicateAndCluster(enrichedRaw, {
    similarityThreshold: 0.48,
    maxAgeHours: 48
  });

  const scoredClusters = clusters
    .map((cluster) => {
      const combinedText = cluster.sources.map((s) => `${s.title} ${s.snippet}`).join(" ");
      const boostedSeverity = estimateSeverity(combinedText, {
        sourceCount: cluster.source_count,
        isChokepoint: cluster.lead.is_chokepoint
      });
      const recencyBoost = Math.max(
        0,
        24 - (Date.now() - new Date(cluster.published_at).getTime()) / 3600000
      ) / 24;
      const geoBoost = cluster.lead.match_precision === "headline" ? 1.8 : cluster.lead.match_precision === "snippet" ? 0.6 : 0;
      const priorityScore = boostedSeverity * 2.8 + cluster.source_count * 1.5 + geoBoost + recencyBoost;

      return {
        ...cluster,
        lead: { ...cluster.lead, severity: boostedSeverity },
        priorityScore
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, MAX_ACTIVE_EVENTS)
    .map((c, i) => ({ ...c, cluster_id: `evt-${i + 1}` }));

  // Step 4: Curate fresh (<= 30 days) Western & Arab Think-Tank insights + dedicated 100% Arabic synthesis
  const { items: curatedThinkTanks, staleDropped: staleThinkTanksDropped } = curateThinkTankInsights(
    rawThinkTankItems,
    { nowMs: startedAt.getTime(), maxAgeDays: MAX_THINK_TANK_AGE_DAYS }
  );
  console.log(
    `[Marsad v2.1] Think Tanks: kept ${curatedThinkTanks.length} fresh pieces (dropped ${staleThinkTanksDropped} items > ${MAX_THINK_TANK_AGE_DAYS}d old).`
  );

  // Step 5: Tier-1 100% Dynamic Chunked Fast Triage + Dedicated Think-Tank Arabic Synthesis (shared model session)
  const modelSession = createModelSession();
  const fastResult = await runFastTriage(scoredClusters, { apiKey, fastModel, session: modelSession });
  const ttResult = await runThinkTankSynthesis(curatedThinkTanks, { apiKey, fastModel, session: modelSession });
  const finalThinkTanks = ttResult.insights;

  // Step 6: Post-AI Semantic Deduplication + stray source pruning
  const dedupedEvents = postAiSemanticDedupe(fastResult.events);
  const positionedEvents = deconflictCoordinates(dedupedEvents);

  console.log(
    `[Marsad v2.2] Post-AI dedupe: ${fastResult.events.length} -> ${positionedEvents.length} unified events | AI events: ${fastResult.aiEnrichedCount}/${fastResult.events.length} | AI think tanks: ${ttResult.enrichedCount}/${finalThinkTanks.length} | Gemini ops: ${modelSession.operationsCount}`
  );

  // Step 7: Tier-2 Deep Reasoning (4-Lens + Think Tanks + Self-Calibrating Memory)
  const deepDecision = shouldRunDeepBrief({
    forceDeep,
    forceReports,
    events: positionedEvents,
    previousDeepAt: existingLatest?.telemetry?.deepUpdatedAt || null,
    now: startedAt
  });

  let deepResult;
  let nextMemory = previousMemory;

  if (deepDecision.run || !existingLatest?.four_lenses) {
    deepResult = await runDeepBrief(positionedEvents, {
      thinkTankInsights: finalThinkTanks,
      previousMemory,
      apiKey,
      deepModel,
      session: modelSession
    });
    nextMemory = updateMemory(previousMemory, deepResult, positionedEvents, startedAt.toISOString());
  } else {
    deepResult = {
      tension_index: existingLatest.tension_index,
      tension_delta: existingLatest.tension_delta || 0,
      tension_level_ar: existingLatest.tension_level_ar,
      tension_level_en: existingLatest.tension_level_en,
      overall_synthesis: existingLatest.overall_synthesis,
      four_lenses: existingLatest.four_lenses,
      calibration_review: existingLatest.calibration_review,
      executive_brief: existingLatest.executive_brief || [],
      connections: existingLatest.connections || [],
      macro_matrix: existingLatest.macro_matrix || [],
      activeDeepModel: existingLatest.telemetry?.activeDeepModel || "heuristic",
      aiMode: existingLatest.telemetry?.aiMode || fastResult.aiMode,
      modelErrors: []
    };
  }

  const finalEvents = attachConnectedIds(positionedEvents, deepResult.connections);
  const aiMode =
    fastResult.aiMode === "gemini_live" || deepResult.aiMode === "gemini_live"
      ? "gemini_live"
      : "heuristic_fallback";

  const modelErrors = [
    ...(fastResult.modelErrors || []),
    ...(ttResult.modelErrors || []),
    ...(deepResult.modelErrors || [])
  ].slice(0, 25);

  const chokepoints = gazetteer.chokepoints.map((cp) => {
    const related = finalEvents.filter(
      (ev) =>
        ev.chokepoint_id === cp.id ||
        Math.hypot(ev.lat - cp.lat, ev.lng - cp.lng) < 4.5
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
      schema_version: "2.2.0",
      project: "Marsad Intel (مرصد)",
      updated_at: startedAt.toISOString(),
      window_hours: 48,
      events_count: finalEvents.length,
      raw_items_count: rawNewsItems.length,
      noise_dropped_count: noiseDroppedCount,
      pre_dedupe_count: cleanNewsItems.length,
      post_dedupe_count: clusters.length,
      post_ai_dedupe_count: finalEvents.length,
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
      activeFastModel: fastResult.activeFastModel,
      activeDeepModel: deepResult.activeDeepModel,
      configuredFastModel: fastModel,
      configuredDeepModel: deepModel,
      aiMode,
      aiEnrichedCount: finalEvents.filter((e) => e.ai_enriched).length,
      aiThinkTanksEnriched: ttResult.enrichedCount,
      aiDroppedCount: fastResult.aiDroppedCount,
      chunksProcessed: fastResult.chunksProcessed,
      geminiOperations: modelSession.operationsCount,
      deepTriggerReason: deepDecision.reason,
      ranDeepThisCycle: deepDecision.run || !existingLatest?.four_lenses,
      deepUpdatedAt: (deepDecision.run || !existingLatest?.four_lenses)
        ? startedAt.toISOString()
        : (existingLatest?.telemetry?.deepUpdatedAt || startedAt.toISOString()),
      memoryCycles: nextMemory?.cycles_count || 1,
      modelErrors
    },
    tension_index: deepResult.tension_index,
    tension_delta: deepResult.tension_delta,
    tension_level_ar: deepResult.tension_level_ar,
    tension_level_en: deepResult.tension_level_en,
    overall_synthesis: deepResult.overall_synthesis,
    four_lenses: deepResult.four_lenses,
    calibration_review: deepResult.calibration_review,
    feed_health: feedHealth,
    chokepoints,
    executive_brief: deepResult.executive_brief,
    macro_matrix: deepResult.macro_matrix,
    connections: deepResult.connections,
    think_tank_insights: finalThinkTanks,
    events: finalEvents
  };

  mkdirSync(ARCHIVE_DIR, { recursive: true });
  const dateStamp = startedAt.toISOString().slice(0, 10);
  const archiveJsonPath = join(ARCHIVE_DIR, `${dateStamp}.json`);

  writeFileSync(LATEST_JSON_PATH, JSON.stringify(payload, null, 2), "utf8");
  writeFileSync(archiveJsonPath, JSON.stringify(payload, null, 2), "utf8");
  if (nextMemory) {
    writeFileSync(MEMORY_JSON_PATH, JSON.stringify(nextMemory, null, 2), "utf8");
  }
  writeFileSync(LATEST_CSV_PATH, eventsToCsv(finalEvents), "utf8");

  console.log(
    `[Marsad v2.1] Wrote ${finalEvents.length} events, ${finalThinkTanks.length} fresh think tanks, tension=${deepResult.tension_index}/100, modelErrors=${modelErrors.length}`
  );
  return payload;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runIngestion().catch((err) => {
    console.error("[Marsad v2.1] Ingestion failed:", err);
    process.exitCode = 1;
  });
}
