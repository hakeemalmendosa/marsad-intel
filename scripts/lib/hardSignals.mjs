/**
 * Marsad Intel v5.0 — Hard Signals Ingestion Layer
 * Pulls live keyless public market, maritime chokepoint, war-risk insurance, and
 * prediction-market telemetry with 8s timeouts and graceful partial fallbacks.
 *
 * Public Sources (Zero API keys, Zero cost):
 * - https://straits.live/status
 * - https://straits.live/api/v1/chokepoints
 * - https://straits.live/api/v1/markets?limit=15
 * - https://americasoilwatch.com/api/v1/brent (backup oil feed)
 * - https://americasoilwatch.com/api/v1/wti   (backup oil feed)
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ARCHIVE_DIR, wrapRtlBidi } from "../schema.mjs";

export const HARD_SIGNALS_ENDPOINTS = Object.freeze({
  straitsStatus: "https://straits.live/status",
  straitsChokepoints: "https://straits.live/api/v1/chokepoints",
  straitsMarkets: "https://straits.live/api/v1/markets?limit=15",
  oilWatchBrent: "https://americasoilwatch.com/api/v1/brent",
  oilWatchWti: "https://americasoilwatch.com/api/v1/wti"
});

export const HARD_SIGNALS_HISTORY_PATH = join(ARCHIVE_DIR, "hard-signals-history.json");
const MAX_HISTORY_SNAPSHOTS = 120;
const DEFAULT_TIMEOUT_MS = 8000;

function toFiniteOrNull(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

async function fetchJsonSafe(url, { timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const started = Date.now();
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        "User-Agent": "MarsadIntel/5.0 (+https://marsad-intel.pages.dev)",
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return { ok: false, status: res.status, latencyMs, data: null, error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    return { ok: true, status: res.status, latencyMs, data, error: null };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      data: null,
      error: (err?.name === "TimeoutError" ? `Timeout ${timeoutMs}ms` : err?.message || "Fetch error").slice(0, 140)
    };
  }
}

function normalizeChokepointRow(row) {
  if (!row || typeof row !== "object") return null;
  const nTotal = toFiniteOrNull(row.nTotal);
  const preCrisisBaseline = toFiniteOrNull(row.preCrisisBaselineMedian);
  const trailing30dMedian = toFiniteOrNull(row.baselineMedian);
  // Per IMF PortWatch methodology: only Hormuz uses preCrisisBaselineMedian as a peacetime benchmark
  const isHormuz = String(row.key || "").toLowerCase() === "hormuz";
  const pctOfPeacetime =
    isHormuz && nTotal !== null && preCrisisBaseline && preCrisisBaseline > 0
      ? Number(((nTotal / preCrisisBaseline) * 100).toFixed(1))
      : null;

  return {
    key: String(row.key || "").toLowerCase(),
    label: String(row.label || row.key || ""),
    date: row.date || null,
    nTotal,
    nTanker: toFiniteOrNull(row.nTanker),
    nCargo: toFiniteOrNull(row.nCargo),
    deltaDay: toFiniteOrNull(row.deltaDay),
    preCrisisBaseline: isHormuz ? preCrisisBaseline : null,
    trailing30dMedian,
    pctOfPeacetime
  };
}

function normalizeMarketsList(rawMarkets, limit = 5) {
  const list = Array.isArray(rawMarkets?.markets)
    ? rawMarkets.markets
    : Array.isArray(rawMarkets)
      ? rawMarkets
      : [];

  const relevantRe = /hormuz|iran|oil|brent|strait|gulf|red\s*sea|mandeb|israel|hezbollah|houthi|saudi|war|ceasefire|nuclear/i;

  const filtered = list
    .filter((m) => m && m.excludedFromIndex !== true)
    .filter((m) => {
      const venue = String(m.venue || "").toLowerCase();
      return venue === "polymarket" || venue === "kalshi" || !venue;
    })
    .filter((m) => relevantRe.test(`${m.title || ""} ${m.question || ""}`))
    .map((m) => {
      const prob = toFiniteOrNull(m.probability);
      const vol = toFiniteOrNull(m.volumeUsd) ?? 0;
      return {
        id: String(m.id || ""),
        venue: String(m.venue || "market").toLowerCase(),
        title: String(m.title || m.question || "").trim(),
        probability: prob !== null ? Number(prob.toFixed(4)) : null,
        probabilityPct: prob !== null ? Number((prob * 100).toFixed(1)) : null,
        volumeUsd: Math.round(vol),
        closeAt: m.closeAt || null,
        sourceUrl: m.sourceUrl || ""
      };
    })
    .filter((m) => m.title && m.probability !== null)
    .sort((a, b) => (b.volumeUsd || 0) - (a.volumeUsd || 0));

  return filtered.slice(0, limit);
}

/**
 * Deterministic JS divergence & cross-check flags comparing hard market/maritime
 * telemetry against media claims.
 */
export function computeHardSignalFlags({ oil, hormuz, insurance, predictionMarkets }) {
  const brent = toFiniteOrNull(oil?.brent);
  const change24hPct = toFiniteOrNull(oil?.change24hPct);
  const throughputPct = toFiniteOrNull(hormuz?.throughputPct);
  const dailyAisPct = toFiniteOrNull(hormuz?.dailyAisPctOfPeacetime);
  const insMultiple = toFiniteOrNull(insurance?.multiple);
  const escProb = toFiniteOrNull(hormuz?.escalationProbability);
  const crisisPressure = toFiniteOrNull(hormuz?.crisisPressure);

  const oilShockFlag = Boolean(
    (brent !== null && brent >= 95) || (change24hPct !== null && Math.abs(change24hPct) >= 3.5)
  );
  const hormuzSevereRestriction = Boolean(
    (throughputPct !== null && throughputPct < 25) ||
      (dailyAisPct !== null && dailyAisPct < 25) ||
      String(hormuz?.status || "").toLowerCase() === "closed"
  );
  const insuranceExtremeFlag = Boolean(insMultiple !== null && insMultiple >= 10);
  const escalationMarketHigh = Boolean(escProb !== null && escProb >= 65);

  const notesAr = [];
  const notesEn = [];

  if (hormuzSevereRestriction) {
    const pctDisplay = throughputPct ?? dailyAisPct ?? 0;
    notesAr.push(`تقييد حاد في مضيق هرمز (العبور عند ${pctDisplay}% من مستوى ما قبل الحرب)`);
    notesEn.push(`Severe Hormuz restriction (throughput at ${pctDisplay}% of pre-war baseline)`);
  }
  if (brent !== null) {
    if (brent >= 95) {
      notesAr.push(`خام برنت في منطقة صدمة سعرية ($${brent.toFixed(2)})`);
      notesEn.push(`Brent in price-shock zone ($${brent.toFixed(2)})`);
    } else if (brent >= 85) {
      notesAr.push(`خام برنت يسعّر علاوة حرب مرتفعة ($${brent.toFixed(2)}) دون انفجار سعري فوق 100 دولار`);
      notesEn.push(`Brent prices elevated war premium ($${brent.toFixed(2)}) without >$100 panic spike`);
    } else {
      notesAr.push(`خام برنت عند $${brent.toFixed(2)} يشير لامتصاص نسبي للمخاطر`);
      notesEn.push(`Brent at $${brent.toFixed(2)} signals partial market absorption`);
    }
  }
  if (insuranceExtremeFlag) {
    notesAr.push(`مضاعف التأمين الحربي عند ${insMultiple}x يعكس كلفة فعلية مرتفعة على الناقلات`);
    notesEn.push(`War-risk insurance at ${insMultiple}x confirms heavy real shipping friction`);
  }
  if (crisisPressure !== null || escProb !== null) {
    notesAr.push(
      `مؤشر هرمز: ضغط الأزمة ${crisisPressure ?? "—"}/100 واحتمال التصعيد ${escProb ?? "—"}%`
    );
    notesEn.push(
      `Hormuz index: crisis pressure ${crisisPressure ?? "—"}/100, escalation probability ${escProb ?? "—"}%`
    );
  }
  if (Array.isArray(predictionMarkets) && predictionMarkets[0]) {
    const topM = predictionMarkets[0];
    notesAr.push(
      `أسواق التوقعات (${topM.venue}): «${topM.title}» عند ${topM.probabilityPct}%`
    );
    notesEn.push(
      `Prediction market (${topM.venue}): "${topM.title}" at ${topM.probabilityPct}%`
    );
  }

  const noteAr = notesAr.join(" • ") || "المؤشرات الصلبة ضمن نطاق الرصد الطبيعي.";
  const noteEn = notesEn.join(" • ") || "Hard market & maritime telemetry within baseline range.";
  return {
    oil_shock_flag: oilShockFlag,
    hormuz_severe_restriction: hormuzSevereRestriction,
    insurance_extreme_flag: insuranceExtremeFlag,
    escalation_market_high: escalationMarketHigh,
    market_vs_media_note: noteAr,
    market_vs_media_note_ar: noteAr,
    market_vs_media_note_en: noteEn
  };
}

/**
 * Fetches and normalizes all v5.0 Hard Signals with graceful partial fallback.
 * Never throws; always returns a valid structured `hard_signals` object.
 */
export async function fetchHardSignals({
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  nowIso = new Date().toISOString()
} = {}) {
  const [statusRes, cpRes, marketsRes] = await Promise.all([
    fetchJsonSafe(HARD_SIGNALS_ENDPOINTS.straitsStatus, { timeoutMs, fetchImpl }),
    fetchJsonSafe(HARD_SIGNALS_ENDPOINTS.straitsChokepoints, { timeoutMs, fetchImpl }),
    fetchJsonSafe(HARD_SIGNALS_ENDPOINTS.straitsMarkets, { timeoutMs, fetchImpl })
  ]);

  const statusData = statusRes.ok && statusRes.data && typeof statusRes.data === "object" ? statusRes.data : null;
  const cpData = cpRes.ok && cpRes.data && typeof cpRes.data === "object" ? cpRes.data : null;
  const marketsData = marketsRes.ok && marketsRes.data && typeof marketsRes.data === "object" ? marketsRes.data : null;

  let brent = toFiniteOrNull(statusData?.brent);
  let wti = toFiniteOrNull(statusData?.wti);
  let change24hPct = toFiniteOrNull(statusData?.change24h);
  let change24hUsd = toFiniteOrNull(statusData?.change24hUsd);
  let oilAsOf = statusData?.oilAsOf || statusData?.asOf || null;
  let oilSource = brent !== null ? "straits.live" : null;
  let oilBackupRes = { brent: null, wti: null };

  // Check staleness (> 96h) or missing oil prices -> pull AmericasOilWatch backup automatically
  const oilAgeHours = oilAsOf ? (new Date(nowIso).getTime() - new Date(oilAsOf).getTime()) / 3600000 : Infinity;
  const needsOilBackup = brent === null || wti === null || !Number.isFinite(oilAgeHours) || oilAgeHours > 96;

  if (needsOilBackup) {
    const [brentBackup, wtiBackup] = await Promise.all([
      fetchJsonSafe(HARD_SIGNALS_ENDPOINTS.oilWatchBrent, { timeoutMs, fetchImpl }),
      fetchJsonSafe(HARD_SIGNALS_ENDPOINTS.oilWatchWti, { timeoutMs, fetchImpl })
    ]);
    oilBackupRes = { brent: brentBackup, wti: wtiBackup };

    if (brentBackup.ok && toFiniteOrNull(brentBackup.data?.priceUsd) !== null) {
      brent = toFiniteOrNull(brentBackup.data.priceUsd);
      change24hPct = toFiniteOrNull(brentBackup.data.changePct) ?? change24hPct;
      change24hUsd = toFiniteOrNull(brentBackup.data.changeUsd) ?? change24hUsd;
      oilAsOf = brentBackup.data.observedAt || brentBackup.data.lastUpdated || oilAsOf;
      oilSource = "americasoilwatch.com";
    }
    if (wtiBackup.ok && toFiniteOrNull(wtiBackup.data?.priceUsd) !== null) {
      wti = toFiniteOrNull(wtiBackup.data.priceUsd);
      if (!oilSource) oilSource = "americasoilwatch.com";
    }
  }

  // Parse chokepoints (Hormuz, Bab el-Mandab, Suez)
  const rawCpRows = Array.isArray(cpData?.chokepoints)
    ? cpData.chokepoints
    : Array.isArray(statusData?.chokepoints)
      ? statusData.chokepoints
      : [];
  const cpMap = new Map();
  for (const r of rawCpRows) {
    const norm = normalizeChokepointRow(r);
    if (norm?.key) cpMap.set(norm.key, norm);
  }

  const cpHormuz = cpMap.get("hormuz") || null;
  const cpMandeb = cpMap.get("bab-el-mandeb") || cpMap.get("bab_el_mandeb") || null;
  const cpSuez = cpMap.get("suez") || null;

  const transits = statusData?.transits || {};
  const insuranceObj = statusData?.insurance || {};
  const hIdx = statusData?.hormuzIndex || {};

  const hormuz = {
    status: String(statusData?.verdict?.status || statusData?.status || "unknown").toLowerCase(),
    verdictShort: String(statusData?.verdict?.short || ""),
    transitsCount: toFiniteOrNull(transits.count),
    transitsBaseline: toFiniteOrNull(transits.baseline),
    throughputPct: toFiniteOrNull(transits.throughputPct),
    cadence: String(transits.cadence || "weekly"),
    basis: String(transits.basis || "ukmto"),
    asOfDate: transits.asOfDate || cpHormuz?.date || null,
    dailyAisCount: cpHormuz?.nTotal ?? null,
    dailyAisBaseline: cpHormuz?.preCrisisBaseline ?? null,
    dailyAisPctOfPeacetime: cpHormuz?.pctOfPeacetime ?? null,
    crisisPressure: toFiniteOrNull(hIdx?.crisisPressure?.value),
    crisisBand: String(hIdx?.crisisPressure?.band || ""),
    escalationProbability: toFiniteOrNull(hIdx?.escalationProbability?.value),
    escalationDelta24h: toFiniteOrNull(hIdx?.escalationProbability?.delta24h)
  };

  const oil = {
    brent,
    wti,
    change24hPct,
    change24hUsd,
    marketClosed: Boolean(statusData?.marketClosed),
    asOf: oilAsOf,
    source: oilSource || "unavailable"
  };

  const insurance = {
    multiple: toFiniteOrNull(insuranceObj.multiple ?? statusData?.insuranceMultiple),
    vlccPremiumLow: toFiniteOrNull(insuranceObj.vlccPremiumLow),
    vlccPremiumHigh: toFiniteOrNull(insuranceObj.vlccPremiumHigh),
    asOf: insuranceObj.updatedAt || null
  };

  const chokepoints = {
    asOf: cpData?.asOf || cpHormuz?.date || null,
    hormuz: cpHormuz,
    bab_el_mandeb: cpMandeb,
    suez: cpSuez
  };

  const predictionMarkets = normalizeMarketsList(marketsData || statusData?.predictionMarkets, 5);
  const divergenceFlags = computeHardSignalFlags({ oil, hormuz, insurance, predictionMarkets });

  const endpointsHealth = {
    straitsStatus: { ok: statusRes.ok, status: statusRes.status, latencyMs: statusRes.latencyMs, error: statusRes.error },
    straitsChokepoints: { ok: cpRes.ok, status: cpRes.status, latencyMs: cpRes.latencyMs, error: cpRes.error },
    straitsMarkets: { ok: marketsRes.ok, status: marketsRes.status, latencyMs: marketsRes.latencyMs, error: marketsRes.error },
    ...(oilBackupRes.brent ? { oilWatchBrent: { ok: oilBackupRes.brent.ok, status: oilBackupRes.brent.status, latencyMs: oilBackupRes.brent.latencyMs } } : {}),
    ...(oilBackupRes.wti ? { oilWatchWti: { ok: oilBackupRes.wti.ok, status: oilBackupRes.wti.status, latencyMs: oilBackupRes.wti.latencyMs } } : {})
  };

  const coreOkCount = [statusRes.ok, cpRes.ok, marketsRes.ok].filter(Boolean).length;
  const overallHealth = coreOkCount === 3 ? "ok" : coreOkCount > 0 || oil.brent !== null ? "partial" : "degraded";

  return {
    schema_version: "5.0.0",
    fetchedAtUtc: nowIso,
    asOf: statusData?.asOf || cpData?.generatedAt || nowIso,
    health: overallHealth,
    endpointsOk: coreOkCount,
    endpointsTotal: 3,
    endpoints: endpointsHealth,
    oil,
    hormuz,
    insurance,
    chokepoints,
    predictionMarkets,
    divergence_flags: divergenceFlags
  };
}

/**
 * Append-only rolling persistence into site/data/archive/hard-signals-history.json.
 */
export function persistHardSignalsHistory(
  hardSignals,
  { archiveDir = ARCHIVE_DIR, dryRun = false } = {}
) {
  if (!hardSignals || dryRun) return { persisted: false, count: 0 };
  const historyPath = join(archiveDir, "hard-signals-history.json");
  let history = { schema_version: "5.0.0", updatedAtUtc: hardSignals.fetchedAtUtc, snapshots: [] };
  if (existsSync(historyPath)) {
    try {
      const parsed = JSON.parse(readFileSync(historyPath, "utf8"));
      if (Array.isArray(parsed?.snapshots)) history = parsed;
    } catch {}
  }

  const compactSnapshot = {
    fetchedAtUtc: hardSignals.fetchedAtUtc,
    health: hardSignals.health,
    brent: hardSignals.oil?.brent ?? null,
    wti: hardSignals.oil?.wti ?? null,
    change24hPct: hardSignals.oil?.change24hPct ?? null,
    hormuzStatus: hardSignals.hormuz?.status || "unknown",
    hormuzThroughputPct: hardSignals.hormuz?.throughputPct ?? null,
    hormuzDailyAis: hardSignals.hormuz?.dailyAisCount ?? null,
    babElMandebDaily: hardSignals.chokepoints?.bab_el_mandeb?.nTotal ?? null,
    suezDaily: hardSignals.chokepoints?.suez?.nTotal ?? null,
    insuranceMultiple: hardSignals.insurance?.multiple ?? null,
    crisisPressure: hardSignals.hormuz?.crisisPressure ?? null,
    escalationProbability: hardSignals.hormuz?.escalationProbability ?? null,
    oilShockFlag: Boolean(hardSignals.divergence_flags?.oil_shock_flag),
    hormuzSevereRestriction: Boolean(hardSignals.divergence_flags?.hormuz_severe_restriction)
  };

  history.snapshots = [...(history.snapshots || []), compactSnapshot].slice(-MAX_HISTORY_SNAPSHOTS);
  history.updatedAtUtc = hardSignals.fetchedAtUtc;

  mkdirSync(dirname(historyPath), { recursive: true });
  writeFileSync(historyPath, JSON.stringify(history, null, 2), "utf8");
  return { persisted: true, count: history.snapshots.length, path: historyPath };
}

/**
 * Ultra-compact prompt injection block (~95 tokens) so the LLM cross-checks media claims
 * against verified market & maritime hard signals without bloating input tokens.
 */
export function formatHardSignalsForPrompt(hardSignals) {
  if (!hardSignals || hardSignals.health === "degraded") {
    return "HARD SIGNALS: Unavailable (do not fabricate market/transit figures).";
  }
  const o = hardSignals.oil || {};
  const h = hardSignals.hormuz || {};
  const ins = hardSignals.insurance || {};
  const cp = hardSignals.chokepoints || {};
  const aisPct =
    toFiniteOrNull(h.dailyAisPctOfPeacetime) ??
    (toFiniteOrNull(h.dailyAisCount) !== null && toFiniteOrNull(h.dailyAisBaseline) > 0
      ? Math.round((Number(h.dailyAisCount) / Number(h.dailyAisBaseline)) * 100)
      : null);
  const topMarkets = (hardSignals.predictionMarkets || [])
    .slice(0, 3)
    .map((m) => `[${m.venue}] ${String(m.title || "").slice(0, 68)}: ${m.probabilityPct}%`)
    .join(" | ");

  return [
    `HARD SIGNALS (${hardSignals.health}, asOf=${String(hardSignals.asOf || hardSignals.fetchedAtUtc || "").slice(0, 16)}):`,
    `Oil: Brent=${Number.isFinite(o.brent) ? `$${o.brent.toFixed(2)}` : "N/A"} (${Number.isFinite(o.change24hPct) ? `${o.change24hPct > 0 ? "+" : ""}${o.change24hPct}%` : "N/A"}) | WTI=${Number.isFinite(o.wti) ? `$${o.wti.toFixed(2)}` : "N/A"}`,
    `Hormuz(${h.status || "unknown"}): AIS=${h.dailyAisCount ?? "N/A"}/${h.dailyAisBaseline ?? "N/A"}(${aisPct ?? "N/A"}%) | UKMTO_wk=${h.transitsCount ?? "N/A"}/${h.transitsBaseline ?? "N/A"}(${h.throughputPct ?? "N/A"}%) | Crisis=${h.crisisPressure ?? "N/A"}/100 | EscProb=${h.escalationProbability ?? "N/A"}%`,
    `Chokepoints_AIS: Mandeb=${cp.bab_el_mandeb?.nTotal ?? "N/A"} | Suez=${cp.suez?.nTotal ?? "N/A"} | WarRiskIns=${Number.isFinite(ins.multiple) ? `${ins.multiple}x` : "N/A"}`,
    `Flags: oil_shock=${Boolean(hardSignals.divergence_flags?.oil_shock_flag)}, hormuz_severe=${Boolean(hardSignals.divergence_flags?.hormuz_severe_restriction)}, ins_extreme=${Boolean(hardSignals.divergence_flags?.insurance_extreme_flag)}`,
    topMarkets ? `Markets: ${topMarkets}` : ""
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Compact Arabic single-line strip for Telegram header & Map Card (v5.0.1):
 * Strictly separates daily AIS vessel count + AIS % from weekly UKMTO %:
 * `🛢️ برنت: $87.94 | 🚢 هرمز: 3 عبور AIS (4%) • UKMTO: 20% | 🛡️ التأمين: 32x`
 */
export function formatHardSignalsStripAr(hardSignals, { includeMarket = false } = {}) {
  if (!hardSignals || hardSignals.health === "degraded") return "";
  const parts = [];
  const brent = toFiniteOrNull(hardSignals.oil?.brent);
  if (brent !== null) {
    const chg = toFiniteOrNull(hardSignals.oil?.change24hPct);
    const chgTag = chg !== null && chg !== 0 ? ` ${wrapRtlBidi(`(${chg > 0 ? "+" : ""}${chg.toFixed(1)}%)`)}` : "";
    parts.push(`🛢️ برنت: $${brent.toFixed(2)}${chgTag}`);
  }

  const dailyAis = toFiniteOrNull(hardSignals.hormuz?.dailyAisCount);
  const dailyBaseline = toFiniteOrNull(hardSignals.hormuz?.dailyAisBaseline);
  const aisPct =
    toFiniteOrNull(hardSignals.hormuz?.dailyAisPctOfPeacetime) ??
    (dailyAis !== null && dailyBaseline !== null && dailyBaseline > 0
      ? Math.round((dailyAis / dailyBaseline) * 100)
      : null);
  const ukmtoPct = toFiniteOrNull(hardSignals.hormuz?.throughputPct);

  const hormuzBits = [];
  if (dailyAis !== null) {
    const aisPctTag = aisPct !== null ? ` ${wrapRtlBidi(`(${Math.round(aisPct)}%)`)}` : "";
    hormuzBits.push(`${dailyAis} عبور AIS${aisPctTag}`);
  }
  if (ukmtoPct !== null) {
    hormuzBits.push(`UKMTO: ${Math.round(ukmtoPct)}%`);
  }
  if (hormuzBits.length) {
    parts.push(`🚢 هرمز: ${hormuzBits.join(" • ")}`);
  }

  const mult = toFiniteOrNull(hardSignals.insurance?.multiple);
  if (mult !== null) {
    parts.push(`🛡️ التأمين: ${mult}x`);
  }
  if (includeMarket && hardSignals.hormuz?.escalationProbability !== null && hardSignals.hormuz?.escalationProbability !== undefined) {
    parts.push(`📈 التصعيد: ${Math.round(hardSignals.hormuz.escalationProbability)}%`);
  }
  return parts.join(" | ");
}
