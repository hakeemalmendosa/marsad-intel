import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ALERTED_FLASHES_PATH,
  EXECUTION_MODES,
  SCHEDULE_STATE_PATH,
  canonicalizeUrl,
  canonicalSourceKey,
  computeEventFingerprint,
  formatKsaDateTime,
  getScheduledSlotMeta,
  normalizeSourceTier
} from "../schema.mjs";

export const FLASH_COOLDOWN_HOURS = 6;

const FLASH_CRISIS_PATTERNS = [
  // Direct strikes on Saudi / Gulf / Aramco / oil infrastructure
  /\b(strike|missile|drone|attack|explosion|hit|bomb|shell)\b.{0,70}\b(saudi|riyadh|jeddah|jazan|aramco|abqaiq|ras tanura|yanbu|uae|abu dhabi|dubai|fujairah|qatar|doha|bahrain|kuwait|oman|oil facility|refinery|pipeline)\b/i,
  /\b(saudi|riyadh|jeddah|jazan|aramco|abqaiq|ras tanura|uae|abu dhabi|dubai|fujairah|qatar|doha|bahrain|kuwait)\b.{0,70}\b(strike|struck|missile|drone|attacked|explosion|hit|intercepted|bombed)\b/i,
  // Strait of Hormuz / Bab al-Mandab / Red Sea blockade or tanker strike/seizure
  /\b(hormuz|bab[\s-]*el[\s-]*mandeb|bab[\s-]*al[\s-]*mandab|red sea|suez)\b.{0,60}\b(blockade|closed|closure|shut|seized|hijacked|struck|attack|sunk|fire|ablaze|missile|mine)\b/i,
  /\b(missile|strike|drone|attack|explosion|mine)\b.{0,60}\b(tanker|vessel|ship|hormuz|bab[\s-]*el[\s-]*mandeb|red sea)\b/i,
  /\b(tanker|oil tanker|lng tanker|vessel)\b.{0,60}\b(struck|attacked|seized|sunk|ablaze|fire|hit by missile|drone)\b.{0,50}\b(hormuz|gulf|red sea|mandeb|arabian sea)\b/i,
  // Major interstate military escalation / nuclear / direct US-Iran-Israel warfare
  /\b(direct strike|declares war|declaration of war|nuclear facility struck|nuclear site|ballistic missile barrage|invasion|assassinated|supreme leader)\b/i,
  // Sudden energy / OPEC+ / oil price shock
  /\b(oil|brent|crude)\b.{0,40}\b(surges?|spikes?|jumps?)\s+(?:over\s+)?(?:[89]|1\d)%/i,
  /\b(opec\+?)\b.{0,50}\b(emergency cut|emergency meeting|halts? exports|suspends? output)\b/i,
  // Arabic equivalents
  /(استهداف|قصف|ضربة|هجوم|صاروخ|مسيرة).{0,50}(السعودية|الرياض|جازان|جدة|أرامكو|بقيق|رأس تنورة|الإمارات|أبوظبي|دبي|قطر|الكويت|البحرين|منشآت نفطية|مصفاة)/,
  /(إغلاق|حصار|احتجاز|استهداف|اشتعال|غرق).{0,50}(مضيق هرمز|هرمز|باب المندب|ناقلة نفط|ناقلات النفط)/,
  /(إعلان حرب|ضربة مباشرة|منشأة نووية|اغتيال|قفزة حادة في أسعار النفط|اجتماع طارئ لأوبك)/
];

function readJsonSafe(filePath, fallback) {
  if (!filePath || !existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

function resolveSchedulePath(scheduleStatePath, archiveDir) {
  if (scheduleStatePath) return scheduleStatePath;
  if (archiveDir) return join(archiveDir, "schedule-state.json");
  return SCHEDULE_STATE_PATH;
}

function resolveAlertsPath(alertedFlashesPath, archiveDir) {
  if (alertedFlashesPath) return alertedFlashesPath;
  if (archiveDir) return join(archiveDir, "alerted-flashes.json");
  return ALERTED_FLASHES_PATH;
}

/**
 * Decide whether the current run is SCHEDULED_BRIEF, WATCHDOG_SILENT, or FLASH_CRISIS.
 */
export function resolveExecutionDecision({
  cliMode = "auto",
  now = undefined,
  nowMs = undefined,
  archiveDir = undefined,
  scheduleStatePath = undefined
} = {}) {
  const modeNorm = String(cliMode || "auto").toLowerCase().trim();
  const effectiveNow = now !== undefined ? now : (nowMs !== undefined ? new Date(nowMs) : new Date());
  const statePath = resolveSchedulePath(scheduleStatePath, archiveDir);
  const slot = getScheduledSlotMeta(effectiveNow);
  const state = readJsonSafe(statePath, { slots: {} });
  const slotsMap = state && typeof state.slots === "object" ? state.slots : {};

  if (modeNorm === "scheduled" || modeNorm === "scheduled_brief") {
    return {
      mode: EXECUTION_MODES.SCHEDULED_BRIEF,
      reason: "manual_or_forced_scheduled",
      slot,
      alreadyExecutedSlot: false
    };
  }
  if (modeNorm === "flash" || modeNorm === "flash_crisis") {
    return {
      mode: EXECUTION_MODES.FLASH_CRISIS,
      reason: "manual_or_forced_flash",
      slot,
      alreadyExecutedSlot: false
    };
  }
  if (modeNorm === "watchdog" || modeNorm === "watchdog_silent") {
    return {
      mode: EXECUTION_MODES.WATCHDOG_SILENT,
      reason: "forced_watchdog",
      slot,
      alreadyExecutedSlot: false
    };
  }

  // Auto hybrid scheduling: 10:00 ص, 03:00 م, 08:00 م Asia/Riyadh (07:00, 12:00, 17:00 UTC)
  if (slot.isScheduledHour && slot.slotKey) {
    const alreadyRan = Boolean(slotsMap[slot.slotKey]);
    if (!alreadyRan) {
      return {
        mode: EXECUTION_MODES.SCHEDULED_BRIEF,
        reason: `scheduled_ksa_slot_${slot.slotKey}`,
        slot,
        alreadyExecutedSlot: false
      };
    }
    return {
      mode: EXECUTION_MODES.WATCHDOG_SILENT,
      reason: `slot_already_ran_${slot.slotKey}`,
      slot,
      alreadyExecutedSlot: true
    };
  }

  return {
    mode: EXECUTION_MODES.WATCHDOG_SILENT,
    reason: `off_slot_ksa_hour_${slot.ksaHour}`,
    slot,
    alreadyExecutedSlot: false
  };
}

export function recordScheduledSlotRun(
  slotKey,
  {
    runId = "",
    timestampUtc = undefined,
    nowMs = Date.now(),
    archiveDir = undefined,
    scheduleStatePath = undefined
  } = {}
) {
  if (!slotKey) return;
  const tsIso = timestampUtc || new Date(nowMs).toISOString();
  const statePath = resolveSchedulePath(scheduleStatePath, archiveDir);
  const state = readJsonSafe(statePath, { slots: {} });
  const slots = state && typeof state.slots === "object" ? { ...state.slots } : {};
  slots[slotKey] = {
    runId,
    timestampUtc: tsIso,
    timestampKsa: formatKsaDateTime(tsIso)
  };
  const cutoffMs = (new Date(tsIso).getTime() || nowMs) - 14 * 24 * 3600 * 1000;
  for (const [k, v] of Object.entries(slots)) {
    const ts = new Date(v?.timestampUtc || 0).getTime();
    if (Number.isFinite(ts) && ts > 0 && ts < cutoffMs) {
      delete slots[k];
    }
  }
  writeJsonSafe(statePath, {
    updatedAtUtc: tsIso,
    updatedAtKsa: formatKsaDateTime(tsIso),
    slots
  });
}

function meetsFlashCorroboration(cluster) {
  const sources = Array.isArray(cluster?.sources) ? cluster.sources : [];
  const outletMap = new Map();
  for (const s of sources) {
    const key = canonicalSourceKey(s);
    if (!key) continue;
    const tier = normalizeSourceTier(s?.sourceTier || s?.source_tier, "T2");
    const prev = outletMap.get(key);
    if (!prev || (tier === "T1" && prev !== "T1") || (tier === "T2" && prev === "T3")) {
      outletMap.set(key, tier);
    }
  }
  const uniqueCount = sources.length > 0
    ? outletMap.size
    : Number(cluster?.corroborationCount) || 0;
  if (uniqueCount < 2) return false;

  let t1Count = 0;
  let t2Count = 0;
  for (const tier of outletMap.values()) {
    if (tier === "T1") t1Count += 1;
    else if (tier === "T2") t2Count += 1;
  }
  return t1Count >= 1 || t2Count >= 2;
}

function matchesFlashCrisisText(cluster) {
  const combined = [
    cluster?.lead?.title || cluster?.title || "",
    cluster?.lead?.snippet || cluster?.snippet || "",
    ...(cluster?.sources || []).map((s) => `${s?.title || ""} ${s?.snippet || ""}`)
  ].join(" | ");
  return FLASH_CRISIS_PATTERNS.some((re) => re.test(combined));
}

function isClusterAlreadySeen(cluster, seenCanonicalHashes) {
  if (cluster?.isNewSinceLastRun === false) return true;
  if (!seenCanonicalHashes || !seenCanonicalHashes.size) return false;
  if (cluster?.fingerprint && seenCanonicalHashes.has(cluster.fingerprint)) return true;
  for (const s of cluster?.sources || []) {
    const canon = canonicalizeUrl(s?.url);
    if (!canon) continue;
    const fp = computeEventFingerprint({ sourceUrl: canon });
    if (seenCanonicalHashes.has(fp) || seenCanonicalHashes.has(canon)) return true;
  }
  return false;
}

/**
 * Zero-AI Critical Flash Crisis Detector:
 * Supports both detectFlashCrisis(clustersArray, opts) and detectFlashCrisis({ clusters, ... }).
 */
export function detectFlashCrisis(clustersOrOpts = [], maybeOpts = {}) {
  const isArr = Array.isArray(clustersOrOpts);
  const opts = isArr ? (maybeOpts || {}) : (clustersOrOpts || {});
  const clusters = isArr ? clustersOrOpts : (Array.isArray(opts.clusters) ? opts.clusters : []);
  const {
    seenCanonicalHashes = new Set(),
    nowMs = Date.now(),
    archiveDir = undefined,
    alertedFlashesPath = undefined,
    cooldownHours = FLASH_COOLDOWN_HOURS
  } = opts;

  const alertsPath = resolveAlertsPath(alertedFlashesPath, archiveDir);
  const alertedState = readJsonSafe(alertsPath, { alerts: {} });
  const alertsMap = alertedState && typeof alertedState.alerts === "object" ? alertedState.alerts : {};
  const cooldownMs = cooldownHours * 3600 * 1000;

  const isRecentlyAlerted = (fp) => {
    const entry = alertsMap[fp];
    if (!entry) return false;
    const ts = new Date(entry.alertedAtUtc || 0).getTime();
    return Number.isFinite(ts) && nowMs - ts < cooldownMs;
  };

  const flashEvents = [];
  const flashFingerprints = [];
  const reasons = [];

  for (const cluster of clusters || []) {
    const fp =
      cluster.fingerprint ||
      computeEventFingerprint({
        sourceUrl: cluster?.lead?.url || cluster?.sources?.[0]?.url || "",
        title: cluster?.lead?.title || "",
        locationId: cluster?.lead?.location_id || "global",
        publishedAtUtc: cluster?.published_at || ""
      });

    if (isClusterAlreadySeen(cluster, seenCanonicalHashes)) continue;
    if (isRecentlyAlerted(fp)) continue;
    if (!meetsFlashCorroboration(cluster)) continue;
    if (!matchesFlashCrisisText(cluster)) continue;

    flashEvents.push({ ...cluster, fingerprint: fp });
    flashFingerprints.push(fp);
    reasons.push(String(cluster?.lead?.title || fp).slice(0, 80));
  }

  return {
    triggered: flashEvents.length > 0,
    triggeredClusters: flashEvents,
    flashEvents,
    flashFingerprints,
    reasons,
    reason: flashEvents.length > 0
      ? `confirmed_flash_crisis_${flashEvents.length}_incidents`
      : "no_unalerted_flash_crisis"
  };
}

export function recordAlertedFlashes(
  itemsOrFingerprints = [],
  { nowMs = Date.now(), archiveDir = undefined, alertedFlashesPath = undefined } = {}
) {
  const fps = (itemsOrFingerprints || [])
    .map((x) => (typeof x === "string" ? x : x?.fingerprint))
    .filter(Boolean);
  if (!fps.length) return;
  const alertsPath = resolveAlertsPath(alertedFlashesPath, archiveDir);
  const alertedState = readJsonSafe(alertsPath, { alerts: {} });
  const alerts = alertedState && typeof alertedState.alerts === "object" ? { ...alertedState.alerts } : {};
  const nowIso = new Date(nowMs).toISOString();
  const nowKsa = formatKsaDateTime(nowIso);

  for (const fp of fps) {
    alerts[fp] = { alertedAtUtc: nowIso, alertedAtKsa: nowKsa };
  }

  const cutoff = nowMs - 48 * 3600 * 1000;
  for (const [k, v] of Object.entries(alerts)) {
    const ts = new Date(v?.alertedAtUtc || 0).getTime();
    if (Number.isFinite(ts) && ts > 0 && ts < cutoff) {
      delete alerts[k];
    }
  }
  writeJsonSafe(alertsPath, {
    updatedAtUtc: nowIso,
    updatedAtKsa: nowKsa,
    alerts
  });
}
