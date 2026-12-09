import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchRssFeed, fetchGdeltArticles } from "./lib/rss.mjs";
import { deduplicateAndCluster } from "./lib/dedupe.mjs";
import { loadGazetteer, geocodeText, classifyCategory, estimateSeverity } from "./lib/geo.mjs";
import {
  DEFAULT_FAST_MODEL,
  DEFAULT_DEEP_MODEL,
  runFastTriage,
  runDeepBrief,
  shouldRunDeepBrief
} from "./lib/gemini.mjs";
import { eventsToCsv } from "./lib/csv.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");
const SOURCES_PATH = join(__dirname, "sources.json");
const DATA_DIR = join(ROOT_DIR, "site", "data");
const ARCHIVE_DIR = join(DATA_DIR, "archive");
const LATEST_JSON_PATH = join(DATA_DIR, "latest.json");
const LATEST_CSV_PATH = join(ARCHIVE_DIR, "latest.csv");

const MAX_ACTIVE_EVENTS = 120;

function readExistingLatest() {
  if (!existsSync(LATEST_JSON_PATH)) return null;
  try {
    const parsed = JSON.parse(readFileSync(LATEST_JSON_PATH, "utf8"));
    if (Array.isArray(parsed?.events) && parsed.events.length > 0) {
      return parsed;
    }
  } catch {}
  return null;
}

function deconflictCoordinates(events) {
  const seen = new Map();
  return events.map((ev) => {
    const key = `${ev.lat.toFixed(2)},${ev.lng.toFixed(2)}`;
    const count = seen.get(key) || 0;
    seen.set(key, count + 1);
    if (count === 0) return ev;
    // Gentle deterministic spiral offset so markers at the same capital remain individually clickable
    const angle = count * 2.39996; // golden angle radians
    const radius = Math.min(0.45, 0.11 * Math.sqrt(count));
    const lat = Number((ev.lat + Math.sin(angle) * radius).toFixed(4));
    const lng = Number((ev.lng + Math.cos(angle) * radius).toFixed(4));
    return { ...ev, lat, lng };
  });
}

function attachConnectedIds(events, connections) {
  const map = new Map();
  for (const conn of connections) {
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

export async function runIngestion({
  forceDeep = process.env.FORCE_DEEP_BRIEF === "true" || process.argv.includes("--force-deep"),
  apiKey = process.env.GEMINI_API_KEY || "",
  fastModel = process.env.GEMINI_FAST_MODEL || DEFAULT_FAST_MODEL,
  deepModel = process.env.GEMINI_DEEP_MODEL || DEFAULT_DEEP_MODEL
} = {}) {
  const startedAt = new Date();
  const sourcesConfig = JSON.parse(readFileSync(SOURCES_PATH, "utf8"));
  const gazetteer = loadGazetteer();
  const existingLatest = readExistingLatest();

  const fetchOpts = {
    userAgent: sourcesConfig.userAgent,
    timeoutMs: sourcesConfig.timeoutMs || 10000
  };

  console.log(`[Marsad] Fetching ${sourcesConfig.feeds.length} RSS feeds + GDELT 2.0...`);

  const feedPromises = sourcesConfig.feeds.map((feed) => fetchRssFeed(feed, fetchOpts));
  const gdeltPromise = fetchGdeltArticles(sourcesConfig.gdelt, fetchOpts);

  const settled = await Promise.allSettled([...feedPromises, gdeltPromise]);
  const rawItems = [];
  const feedHealth = [];

  for (const res of settled) {
    if (res.status === "fulfilled" && res.value) {
      feedHealth.push(res.value.health);
      if (Array.isArray(res.value.items) && res.value.items.length > 0) {
        rawItems.push(...res.value.items);
      }
    }
  }

  const rssHealth = feedHealth.filter((h) => h.id !== sourcesConfig.gdelt.id);
  const rssHealthyCount = rssHealth.filter((h) => h.status === "ok").length;
  const totalHealthyCount = feedHealth.filter((h) => h.status === "ok").length;

  console.log(
    `[Marsad] Feeds healthy: ${rssHealthyCount}/${rssHealth.length} RSS (${totalHealthyCount}/${feedHealth.length} incl. GDELT), raw items: ${rawItems.length}`
  );

  // Safety Guard: NEVER overwrite valid latest.json if all network fetches failed
  if (rawItems.length === 0) {
    if (existingLatest) {
      console.warn("[Marsad] WARNING: All network fetches returned 0 items. Preserving existing valid latest.json.");
      return { preserved: true, eventsCount: existingLatest.events.length };
    }
    throw new Error("All feeds failed and no existing latest.json is available.");
  }

  // Enrich raw items with deterministic geo + category + severity prior to clustering
  const enrichedRaw = rawItems.map((item) => {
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

  // Deduplicate & cluster multi-source coverage across active 48h window
  const clusters = deduplicateAndCluster(enrichedRaw, {
    similarityThreshold: 0.44,
    maxAgeHours: 48
  });

  // Re-score cluster severity based on multi-source corroboration & prioritize highest-value events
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
      // Prefer precisely geolocated events over fallback hubs
      const geoBoost = cluster.lead.match_precision === "headline" ? 1.5 : cluster.lead.match_precision === "snippet" ? 0.8 : 0;
      const priorityScore = boostedSeverity * 2.5 + cluster.source_count * 1.4 + geoBoost + recencyBoost;

      return {
        ...cluster,
        lead: { ...cluster.lead, severity: boostedSeverity },
        priorityScore
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, MAX_ACTIVE_EVENTS)
    .map((c, i) => ({ ...c, cluster_id: `evt-${i + 1}` }));

  console.log(`[Marsad] Deduplicated into ${scoredClusters.length} active clusters (cap ${MAX_ACTIVE_EVENTS}).`);

  // Tier 1: Fast Triage
  const fastResult = await runFastTriage(scoredClusters, { apiKey, fastModel });
  const positionedEvents = deconflictCoordinates(fastResult.events);

  // Tier 2: Deep Reasoning (conditional)
  const deepDecision = shouldRunDeepBrief({
    forceDeep,
    events: positionedEvents,
    previousDeepAt: existingLatest?.telemetry?.deepUpdatedAt || null,
    now: startedAt
  });

  let deepResult;
  if (deepDecision.run) {
    deepResult = await runDeepBrief(positionedEvents, { apiKey, deepModel });
  } else if (existingLatest?.executive_brief?.length) {
    deepResult = {
      executive_brief: existingLatest.executive_brief,
      connections: existingLatest.connections || [],
      macro_matrix: existingLatest.macro_matrix || [],
      activeDeepModel: existingLatest.telemetry?.activeDeepModel || "heuristic",
      aiMode: existingLatest.telemetry?.aiMode || fastResult.aiMode,
      attempts: []
    };
  } else {
    deepResult = await runDeepBrief(positionedEvents, { apiKey, deepModel });
  }

  const finalEvents = attachConnectedIds(positionedEvents, deepResult.connections);
  const aiMode =
    fastResult.aiMode === "gemini_live" || deepResult.aiMode === "gemini_live"
      ? "gemini_live"
      : "heuristic_fallback";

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
      schema_version: "1.0.0",
      project: "Marsad Intel (مرصد)",
      updated_at: startedAt.toISOString(),
      window_hours: 48,
      events_count: finalEvents.length,
      raw_items_count: rawItems.length,
      sources_total: feedHealth.length,
      sources_healthy: totalHealthyCount,
      rss_total: rssHealth.length,
      rss_healthy: rssHealthyCount
    },
    telemetry: {
      activeFastModel: fastResult.activeFastModel,
      activeDeepModel: deepResult.activeDeepModel,
      configuredFastModel: fastModel,
      configuredDeepModel: deepModel,
      aiMode,
      deepTriggerReason: deepDecision.reason,
      deepUpdatedAt: deepDecision.run
        ? startedAt.toISOString()
        : (existingLatest?.telemetry?.deepUpdatedAt || startedAt.toISOString())
    },
    feed_health: feedHealth,
    chokepoints,
    executive_brief: deepResult.executive_brief,
    macro_matrix: deepResult.macro_matrix,
    connections: deepResult.connections,
    events: finalEvents
  };

  mkdirSync(ARCHIVE_DIR, { recursive: true });
  const dateStamp = startedAt.toISOString().slice(0, 10);
  const archiveJsonPath = join(ARCHIVE_DIR, `${dateStamp}.json`);

  writeFileSync(LATEST_JSON_PATH, JSON.stringify(payload, null, 2), "utf8");
  writeFileSync(archiveJsonPath, JSON.stringify(payload, null, 2), "utf8");
  writeFileSync(LATEST_CSV_PATH, eventsToCsv(finalEvents), "utf8");

  console.log(
    `[Marsad] Wrote ${finalEvents.length} events, ${deepResult.connections.length} AI links, 5-sector macro matrix -> ${LATEST_JSON_PATH}`
  );
  console.log(
    `[Marsad] Telemetry: aiMode=${aiMode} | fast=${fastResult.activeFastModel} | deep=${deepResult.activeDeepModel} | archive=${dateStamp}.json`
  );

  return payload;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runIngestion().catch((err) => {
    console.error("[Marsad] Ingestion failed:", err);
    process.exitCode = 1;
  });
}
