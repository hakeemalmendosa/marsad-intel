import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARCHIVE_DIR,
  BRIEF_PDF_PATH,
  CUMULATIVE_XLSX_PATH,
  EXECUTION_MODES,
  LATEST_JSON_PATH,
  LEGACY_XLSX_PATH,
  LIVE_SITE_URL,
  MAP_PNG_PATH,
  REPORTS_DIR,
  ROOT_DIR,
  formatArabicCount,
  formatKsaDateTime,
  formatKsaShortTime,
  formatKsaSortable,
  getScheduledSlotMeta,
  normalizeSourceTier,
  stripRedundantCityPrefix
} from "./schema.mjs";
import {
  computeForecastStats,
  deriveGulfTension,
  inferSourceTierFromEvent,
  loadCalibrationMemory,
  loadCumulativeMemory,
  parseKsaSortableToMs,
  readEventsLedger,
  readForecastsLedger,
  readRunsHistory,
  updateCumulativeArchive
} from "./lib/archive.mjs";
import { selectDistinctTopHotspots } from "./lib/dedupe.mjs";
import { formatHardSignalsStripAr } from "./lib/hardSignals.mjs";

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NUMERIC_LITERAL_RE = /^-?\d+(\.\d+)?$/;

const REGION_LABELS_AR = Object.freeze({
  mena: "الشرق الأوسط والخليج",
  europe: "أوروبا",
  asia: "آسيا والمحيط الهادئ",
  americas: "الأمريكتان",
  africa: "أفريقيا",
  global: "دولي / متعدد الأقاليم"
});

const FORECAST_STATUS_AR = Object.freeze({
  VERIFIED: "متحقق ✅",
  PARTIAL: "متحقق جزئياً 🟡",
  REFUTED: "غير متحقق ❌",
  PENDING: "قيد المتابعة ⏳",
  EXPIRED_UNGRADED: "منتهي (غير مقيم) ⌛"
});

export function safeExcelValue(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "number") return Number.isFinite(val) ? val : "";
  if (typeof val === "boolean") return val;
  const str = String(val);
  const trimmed = str.trim();
  // Preserve pure negative/positive numeric literals (e.g. -71.0589, -13) while blocking formulas (=CMD, -1+1, @SUM)
  if (FORMULA_PREFIX_RE.test(str.trimStart()) && !NUMERIC_LITERAL_RE.test(trimmed)) {
    return `'${str}`;
  }
  return str;
}

function makeHyperlinkCell(url, label) {
  const cleanUrl = String(url || "").trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return "";
  return {
    text: safeExcelValue(label || cleanUrl),
    hyperlink: cleanUrl
  };
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Deterministic geo-validated, incident-deduplicated hotspot selector (v4.0):
 * Guarantees Top 5 map pins represent 5 distinct real-world incidents matching
 * scripts/notify-report.mjs 1:1 (excluding Op-Eds and boosting Gulf kinetic impacts).
 */
export function selectTopHotspots(events = [], limit = 5) {
  return selectDistinctTopHotspots(events, limit);
}

function resolveExternalModule(pkgNames) {
  const searchBases = [
    process.env.REPORT_DEPS_DIR ? join(process.env.REPORT_DEPS_DIR, "package.json") : null,
    "/tmp/marsad-report-deps/package.json",
    join(ROOT_DIR, "package.json")
  ].filter(Boolean);

  for (const base of searchBases) {
    try {
      const req = createRequire(base);
      for (const name of pkgNames) {
        try {
          return req(name);
        } catch {}
      }
    } catch {}
  }
  throw new Error(
    `Unable to resolve any of [${pkgNames.join(", ")}]. Install in /tmp/marsad-report-deps first.`
  );
}

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

// Simplified clean world continent polygons (lon, lat) projected into our vector tactical SVG
const WORLD_POLYGONS = [
  // North America
  [[-168,66],[-162,70],[-140,70],[-125,71],[-105,69],[-94,68],[-82,63],[-78,52],[-64,59],[-55,52],[-66,44],[-71,41],[-76,35],[-81,25],[-83,30],[-90,29],[-97,26],[-96,19],[-88,21],[-84,10],[-79,8],[-85,11],[-93,15],[-105,20],[-110,24],[-117,32],[-124,42],[-125,49],[-135,58],[-152,60],[-164,55],[-166,62]],
  // Greenland
  [[-52,60],[-42,60],[-34,68],[-20,76],[-22,82],[-42,83],[-60,80],[-68,76],[-55,70],[-53,64]],
  // South America
  [[-78,9],[-72,12],[-62,10],[-50,1],[-35,-6],[-38,-14],[-42,-23],[-52,-33],[-58,-38],[-65,-43],[-68,-54],[-74,-52],[-73,-40],[-71,-30],[-70,-18],[-77,-12],[-81,-5],[-79,1]],
  // Europe (mainland + Scandinavia)
  [[-9,37],[-9,43],[-2,44],[-5,48],[2,51],[7,54],[9,57],[5,60],[10,64],[16,69],[28,71],[32,68],[29,60],[22,60],[18,55],[12,54],[20,55],[24,57],[28,60],[36,64],[44,66],[52,68],[60,68],[60,55],[48,47],[40,45],[36,46],[30,46],[28,41],[24,41],[22,37],[19,40],[15,38],[12,42],[8,44],[3,43],[0,39],[-5,36]],
  // UK & Ireland
  [[-6,50],[-2,50],[1,52],[-2,55],[-4,58],[-6,57],[-5,53]],
  [[-10,52],[-6,52],[-6,55],[-9,55]],
  // Africa
  [[-17,15],[-15,21],[-10,30],[-6,36],[3,37],[11,37],[11,33],[16,32],[25,32],[32,31],[34,27],[38,20],[43,12],[51,12],[49,6],[41,-1],[40,-10],[35,-19],[33,-26],[28,-33],[19,-34],[15,-27],[12,-17],[12,-6],[9,4],[2,6],[-8,5],[-15,11]],
  // Madagascar
  [[44,-25],[47,-25],[50,-15],[49,-12],[45,-16]],
  // Arabian Peninsula + Middle East + Asia mainland
  [[35,31],[36,37],[40,38],[42,41],[49,40],[54,37],[51,46],[60,52],[60,68],[74,73],[98,77],[124,73],[146,72],[170,69],[179,66],[168,60],[162,56],[155,51],[142,54],[140,46],[135,43],[130,35],[126,37],[122,40],[120,35],[122,30],[118,24],[113,22],[108,21],[109,13],[104,10],[100,13],[103,1],[98,8],[95,16],[90,22],[85,20],[80,10],[77,8],[72,21],[67,25],[60,25],[56,26],[59,22],[54,17],[45,13],[43,13],[39,21],[35,28]],
  // Japan
  [[130,32],[136,34],[141,36],[142,41],[145,44],[141,44],[139,39],[135,36],[131,34]],
  // Taiwan
  [[120.2,22.2],[121.9,25.2],[121.2,25.3],[120.0,23.2]],
  // Philippines
  [[120,14],[122,18],[125,13],[126,7],[122,7],[120,12]],
  // Indonesia (Sumatra + Java + Borneo)
  [[95,5],[105,-6],[104,-6],[96,2]],
  [[105,-6],[115,-8],[114,-9],[105,-7]],
  [[109,1],[118,6],[119,-3],[111,-3]],
  // Australia
  [[114,-22],[122,-18],[131,-12],[136,-12],[142,-11],[146,-19],[153,-26],[151,-34],[145,-38],[138,-35],[131,-32],[122,-34],[115,-34],[113,-26]],
  // New Zealand
  [[167,-46],[172,-43],[178,-37],[174,-36],[172,-41],[168,-45]]
];

export function projectPoint(lat, lng, mapX, mapY, mapW, mapH) {
  const minLat = -56;
  const maxLat = 76;
  const x = mapX + ((lng + 180) / 360) * mapW;
  const clampedLat = Math.max(minLat, Math.min(maxLat, lat));
  const y = mapY + ((maxLat - clampedLat) / (maxLat - minLat)) * mapH;
  return [Number(x.toFixed(1)), Number(y.toFixed(1))];
}

/**
 * v4.0 Zero-Drift Pin Placement:
 * Anchors a crisp exact dot on true (origX, origY) and places the numbered badge
 * in nearby open space using short bounded offsets (<= 40px) with a clean SVG
 * leader line so dense theaters (e.g. Beirut #1 & Tel Aviv #2) NEVER drift east
 * into Iraq/Iran.
 */
export function resolvePinPositions(hotspots, mapX, mapY, mapW, mapH) {
  const placed = [];
  // Prefer West / North-West / South-West (open Mediterranean / Red Sea) before East
  const preferredAnglesDeg = [205, 160, 235, 130, 270, 90, 315, 45, 180, 0];
  const radii = [30, 38];
  const MIN_BADGE_SEPARATION = 36;

  for (const ev of hotspots) {
    const [origX, origY] = projectPoint(
      Number(ev.lat) || 0,
      Number(ev.lng) || 0,
      mapX,
      mapY,
      mapW,
      mapH
    );

    const hasCollision = (cx, cy) =>
      placed.some(
        (p) =>
          Math.hypot(p.x - cx, p.y - cy) < MIN_BADGE_SEPARATION ||
          Math.hypot(p.origX - cx, p.origY - cy) < 22
      );

    let x = origX;
    let y = origY;
    let displaced = false;

    if (hasCollision(origX, origY)) {
      let bestCandidate = null;
      let bestScore = -Infinity;

      for (const radius of radii) {
        for (const deg of preferredAnglesDeg) {
          const rad = (deg * Math.PI) / 180;
          const cx = Math.max(mapX + 28, Math.min(mapX + mapW - 28, origX + Math.cos(rad) * radius));
          const cy = Math.max(mapY + 56, Math.min(mapY + mapH - 28, origY + Math.sin(rad) * radius));
          const minDistToBadges = placed.length
            ? Math.min(...placed.map((p) => Math.hypot(p.x - cx, p.y - cy)))
            : 999;
          const minDistToAnchors = placed.length
            ? Math.min(...placed.map((p) => Math.hypot(p.origX - cx, p.origY - cy)))
            : 999;

          if (!hasCollision(cx, cy)) {
            bestCandidate = { cx, cy };
            break;
          }

          // Track least-overlapping fallback within strict <= 40px radius
          const clearanceScore = Math.min(minDistToBadges, minDistToAnchors) - radius * 0.2;
          if (clearanceScore > bestScore) {
            bestScore = clearanceScore;
            bestCandidate = { cx, cy };
          }
        }
        if (bestCandidate && !hasCollision(bestCandidate.cx, bestCandidate.cy)) break;
      }

      if (bestCandidate) {
        x = bestCandidate.cx;
        y = bestCandidate.cy;
        displaced = Math.hypot(x - origX, y - origY) > 3;
      }
    }

    placed.push({
      ev,
      origX,
      origY,
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1)),
      displaced,
      offsetPx: Number(Math.hypot(x - origX, y - origY).toFixed(1))
    });
  }
  return placed;
}

function formatDeltaBadge(delta) {
  const n = Math.round(Number(delta) || 0);
  if (n > 0) return { text: `▲ +${n}`, color: "#f87171", bg: "rgba(239,68,68,0.22)", border: "rgba(248,113,113,0.55)" };
  if (n < 0) return { text: `▼ ${n}`, color: "#34d399", bg: "rgba(16,185,129,0.22)", border: "rgba(52,211,153,0.55)" };
  return { text: "• 0", color: "#94a3b8", bg: "rgba(148,163,184,0.16)", border: "rgba(148,163,184,0.38)" };
}

function tensionPalette(score) {
  const n = Number(score) || 50;
  if (n >= 80) return { color: "#f87171", glow: "rgba(239,68,68,0.26)", border: "#ef4444" };
  if (n >= 65) return { color: "#fbbf24", glow: "rgba(245,158,11,0.24)", border: "#f59e0b" };
  return { color: "#22d3ee", glow: "rgba(6,182,212,0.22)", border: "#06b6d4" };
}

function tierBadgeStyle(tier) {
  const t = normalizeSourceTier(tier, "T2");
  if (t === "T1") return { label: "T1", color: "#34d399", bg: "rgba(16,185,129,0.20)", border: "rgba(52,211,153,0.55)" };
  if (t === "T2") return { label: "T2", color: "#38bdf8", bg: "rgba(14,165,233,0.20)", border: "rgba(56,189,248,0.55)" };
  return { label: "T3", color: "#cbd5e1", bg: "rgba(148,163,184,0.20)", border: "rgba(148,163,184,0.45)" };
}

function resolveCanonicalMapMetrics(data, memory) {
  const m = data?.metrics || null;
  const globalTension = Math.round(
    Number(m?.global_score ?? data?.global_tension ?? data?.tension_index ?? 50)
  );
  const gulfTension = Math.round(
    Number(m?.gulf_score ?? data?.gulf_tension ?? deriveGulfTension(data))
  );
  const ma7Global = Math.round(
    Number(
      m?.global_7d_avg ??
        data?.ma7_global ??
        data?.run_snapshot?.ma7Global ??
        memory?.ma7Global ??
        globalTension
    )
  );
  const ma7Gulf = Math.round(
    Number(
      m?.gulf_7d_avg ??
        data?.ma7_gulf ??
        data?.run_snapshot?.ma7Gulf ??
        memory?.ma7Gulf ??
        gulfTension
    )
  );
  const globalDelta = Math.round(
    Number(m?.global_delta_7d ?? data?.global_delta_7d ?? data?.tension_delta ?? 0)
  );
  const gulfDelta = Math.round(
    Number(m?.gulf_delta_7d ?? data?.gulf_delta_7d ?? data?.gulf_tension_delta ?? 0)
  );
  const verifiedCount = Math.round(
    Number(m?.verified_count ?? data?.meta?.events_count ?? (data?.events || []).length)
  );
  const alertLevel = String(m?.alert_level || data?.alert_level || "periodic");
  const alertHeaderAr = String(m?.alert_header_ar || data?.alert_header_ar || "");
  const tensionLevelAr = String(m?.tension_level_ar || data?.tension_level_ar || "مرتفع");
  return {
    globalTension,
    gulfTension,
    ma7Global,
    ma7Gulf,
    globalDelta,
    gulfDelta,
    verifiedCount,
    alertLevel,
    alertHeaderAr,
    tensionLevelAr
  };
}

/**
 * High-contrast, phone-readable tactical map PNG (1600x900) tailored for Telegram mobile preview:
 * exact coordinate anchor dots + short leader lines to numbered badges 1..5 (zero geographic drift),
 * Gulf/MENA focus halo, canonical Single-Source-of-Truth KPI box, and 5 crisp Arabic cards.
 */
export function buildMapHtml(data, { memory = null } = {}) {
  const W = 1600;
  const H = 900;
  const mapX = 20;
  const mapY = 18;
  const mapW = 976;
  const mapH = 812;

  const landPaths = WORLD_POLYGONS.map((ring) => {
    const pts = ring.map(([lng, lat]) => projectPoint(lat, lng, mapX, mapY, mapW, mapH));
    return `M ${pts.map(([x, y]) => `${x},${y}`).join(" L ")} Z`;
  }).join(" ");

  // Graticule grid
  const gridLines = [];
  for (let lng = -150; lng <= 150; lng += 30) {
    const [x] = projectPoint(0, lng, mapX, mapY, mapW, mapH);
    gridLines.push(
      `<line x1="${x}" y1="${mapY}" x2="${x}" y2="${mapY + mapH}" stroke="#1c2f4a" stroke-width="0.9" stroke-dasharray="4 6" opacity="0.55"/>`
    );
  }
  for (let lat = -30; lat <= 60; lat += 30) {
    const [, y] = projectPoint(lat, 0, mapX, mapY, mapW, mapH);
    gridLines.push(
      `<line x1="${mapX}" y1="${y}" x2="${mapX + mapW}" y2="${y}" stroke="#1c2f4a" stroke-width="0.9" stroke-dasharray="4 6" opacity="0.55"/>`
    );
  }

  // Gulf / MENA tactical radar focus coordinates (centered near Riyadh / Strait of Hormuz / Red Sea)
  const [gulfX, gulfY] = projectPoint(25.5, 49.5, mapX, mapY, mapW, mapH);

  // AI causal arcs
  const arcSvgs = (data.connections || []).map((c) => {
    const [x1, y1] = projectPoint(c.from_lat, c.from_lng, mapX, mapY, mapW, mapH);
    const [x2, y2] = projectPoint(c.to_lat, c.to_lng, mapX, mapY, mapW, mapH);
    const mx = (x1 + x2) / 2;
    const my =
      Math.min(y1, y2) - Math.min(105, Math.max(30, Math.hypot(x2 - x1, y2 - y1) * 0.22));
    return `<path d="M ${x1} ${y1} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${x2} ${y2}" fill="none" stroke="#22d3ee" stroke-width="2.8" stroke-dasharray="8 5" opacity="0.82"/>`;
  }).join("\n");

  // Strategic chokepoints
  const cpSvgs = (data.chokepoints || []).map((cp) => {
    const [x, y] = projectPoint(cp.lat, cp.lng, mapX, mapY, mapW, mapH);
    const elevated = cp.alert_level === "elevated";
    const stroke = elevated ? "#f87171" : "#fbbf24";
    const fill = elevated ? "rgba(239,68,68,0.34)" : "rgba(245,158,11,0.22)";
    return `<g transform="translate(${x},${y})">
      <rect x="-8" y="-8" width="16" height="16" transform="rotate(45)" fill="${fill}" stroke="${stroke}" stroke-width="2.2"/>
    </g>`;
  }).join("\n");

  const events = (Array.isArray(data.events) ? data.events : []).filter((e) => e && !e.excludeFromMap);
  const topHotspots = selectTopHotspots(events, 5);
  const topIds = new Set(topHotspots.map((e) => e.id || e.eventId || e.fingerprint));

  // Subtle dots for remaining active geo-validated events
  const backgroundMarkers = events
    .filter((e) => !topIds.has(e.id || e.eventId || e.fingerprint) && e.geoValidated !== false)
    .map((e) => {
      const [x, y] = projectPoint(Number(e.lat) || 0, Number(e.lng) || 0, mapX, mapY, mapW, mapH);
      const sev = Number(e.severity) || 2;
      const color = sev >= 5 ? "#ef4444" : sev === 4 ? "#f59e0b" : sev === 3 ? "#06b6d4" : "#10b981";
      return `<circle cx="${x}" cy="${y}" r="4.8" fill="${color}" fill-opacity="0.68" stroke="#050a14" stroke-width="1.3"/>`;
    })
    .join("\n");

  // v4.0 Zero-Drift Pins: exact anchor dot at true (origX, origY) + short clean SVG leader line + numbered badge
  const placedPins = resolvePinPositions(topHotspots, mapX, mapY, mapW, mapH);
  const hotspotLeaderLines = placedPins
    .map(({ ev, origX, origY, x, y, displaced }) => {
      const sev = Number(ev.severity) || 3;
      const color = sev >= 5 ? "#ef4444" : sev === 4 ? "#f59e0b" : "#06b6d4";
      const anchorDot = `<circle class="pin-anchor" cx="${origX}" cy="${origY}" r="5.5" fill="${color}" stroke="#ffffff" stroke-width="2"/>`;
      if (!displaced) return anchorDot;
      const leaderLine = `<line class="pin-leader" x1="${origX}" y1="${origY}" x2="${x}" y2="${y}" stroke="${color}" stroke-width="2.4" stroke-opacity="0.92"/>`;
      return `${leaderLine}\n${anchorDot}`;
    })
    .join("\n");

  const hotspotMarkers = placedPins
    .map(({ ev, x, y, displaced }, i) => {
      const sev = Number(ev.severity) || 3;
      const color = sev >= 5 ? "#ef4444" : sev === 4 ? "#f59e0b" : "#06b6d4";
      const outerR = displaced ? 23 : 29;
      const innerR = displaced ? 17 : 19.5;
      return `
        <g class="pin-badge" transform="translate(${x},${y})" filter="url(#pinGlow)">
          <circle r="${outerR}" fill="${color}" fill-opacity="0.18" stroke="${color}" stroke-opacity="0.62" stroke-width="1.8"/>
          <circle r="${innerR}" fill="${color}" stroke="#050a14" stroke-width="3"/>
          <text y="6.8" text-anchor="middle" fill="#ffffff" font-family="JetBrains Mono, DejaVu Sans, monospace" font-size="20" font-weight="800">${i + 1}</text>
        </g>`;
    })
    .join("\n");

  const cm = resolveCanonicalMapMetrics(data, memory);
  const deltaInfo = formatDeltaBadge(cm.globalDelta);
  const gulfDeltaInfo = formatDeltaBadge(cm.gulfDelta);
  const globalPal = tensionPalette(cm.globalTension);
  const gulfPal = tensionPalette(cm.gulfTension);
  const updatedIso = data.meta?.updated_at || new Date().toISOString();
  const ksaStamp = formatKsaDateTime(updatedIso);

  const slotMeta = getScheduledSlotMeta(updatedIso);
  const isEmergency = cm.alertLevel === "emergency";
  const isElevated = cm.alertLevel === "elevated";
  const modeBadgeLabel =
    cm.alertHeaderAr ||
    (isEmergency
      ? "🚨 تنبيه طارئ"
      : isElevated
        ? "⚠️ استنفار مرتفع"
        : `📡 ${slotMeta.labelAr}`);
  const modeBadgeStyle = isEmergency
    ? "color:#fecaca; background:rgba(220,38,38,0.28); border:1px solid rgba(248,113,113,0.65);"
    : isElevated
      ? "color:#fde68a; background:rgba(217,119,6,0.26); border:1px solid rgba(251,191,36,0.6);"
      : "color:#a5f3fc; background:rgba(6,182,212,0.16); border:1px solid rgba(34,211,238,0.45);";

  const sidebarCards = topHotspots
    .map((e, i) => {
      const sev = Number(e.severity) || 3;
      const sevColor = sev >= 5 ? "#ef4444" : sev === 4 ? "#f59e0b" : "#06b6d4";
      const tier = tierBadgeStyle(e.sourceTier || e.source_tier || inferSourceTierFromEvent(e));
      const corr = Number(e.corroborationCount ?? e.source_count ?? 1) || 1;
      const corrLabel = corr >= 2 ? `✓ ${corr} مصادر` : "مصدر واحد";
      const corrColor = corr >= 2 ? "#34d399" : "#fbbf24";
      const locDisplay = e.location_display_ar || e.location_ar || e.location_en || "دولي";
      const cleanTitle = stripRedundantCityPrefix(
        e.title_ar || e.title || "",
        e.location_ar || "",
        e.location_en || ""
      );
      return `
        <div class="hs-card" style="border-right: 4px solid ${sevColor};">
          <div class="hs-num" style="background:${sevColor}; box-shadow: 0 0 16px ${sevColor}66;">${i + 1}</div>
          <div class="hs-body">
            <div class="hs-top">
              <span class="hs-loc">${escapeHtml(locDisplay)}</span>
              <div class="hs-badges">
                <span class="badge mono" style="color:${tier.color}; background:${tier.bg}; border-color:${tier.border};">${tier.label}</span>
                <span class="badge mono" style="color:#ffffff; background:${sevColor}; border-color:${sevColor};">S${sev}</span>
                <span class="badge" style="color:${corrColor}; background:rgba(15,23,42,0.8); border-color:${corrColor}66;">${corrLabel}</span>
              </div>
            </div>
            <div class="hs-title">${escapeHtml(cleanTitle)}</div>
          </div>
        </div>`;
    })
    .join("\n");

  const verifiedCountLabel = formatArabicCount(cm.verifiedCount, {
    one: "حدث واحد موثق",
    two: "حدثان موثقان",
    few: "أحداث موثقة",
    many: "حدثاً موثقاً",
    zero: "0 أحداث موثقة"
  });

  const hardSignalsStrip = formatHardSignalsStripAr(data?.hard_signals, { includeMarket: true });

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@500;600;700&family=JetBrains+Mono:wght@600;700;800&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: ${W}px; height: ${H}px; overflow: hidden;
      background: #050a14; color: #f8fafc;
      font-family: "IBM Plex Sans Arabic", "DejaVu Sans", sans-serif;
      position: relative;
    }
    .mono { font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace; }
    .map-svg { position: absolute; top: 0; left: 0; }

    /* Top-left floating brand stamp over map */
    .map-brand {
      position: absolute; top: 32px; left: 36px; z-index: 4;
      display: flex; align-items: center; gap: 12px;
      padding: 10px 18px; border-radius: 12px;
      background: rgba(7, 13, 25, 0.88);
      border: 1.5px solid rgba(34, 211, 238, 0.42);
      box-shadow: 0 8px 26px rgba(0, 0, 0, 0.45);
      direction: ltr;
    }
    .brand-dot {
      width: 14px; height: 14px; border-radius: 50%;
      background: #22d3ee; box-shadow: 0 0 16px #22d3ee;
    }
    .brand-title { font-size: 20px; font-weight: 800; letter-spacing: 0.06em; color: #f8fafc; }
    .brand-ver {
      font-size: 14px; font-weight: 700; color: #22d3ee;
      background: rgba(34, 211, 238, 0.14); padding: 3px 9px; border-radius: 999px;
      border: 1px solid rgba(34, 211, 238, 0.38);
    }
    .map-mode-pill {
      position: absolute; top: 32px; right: 620px; z-index: 4;
      padding: 9px 16px; border-radius: 12px;
      font-size: 15.5px; font-weight: 700; white-space: nowrap;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
    }
    .map-focus-tag {
      position: absolute; bottom: 86px; left: 36px; z-index: 4;
      padding: 8px 16px; border-radius: 10px;
      background: rgba(7, 13, 25, 0.90);
      border: 1px solid rgba(245, 158, 11, 0.45);
      color: #fde68a; font-size: 15px; font-weight: 700;
      display: flex; flex-direction: column; gap: 4px;
    }
    .map-hard-signals {
      font-size: 14.5px; font-weight: 700; color: #67e8f9;
      padding-top: 4px; border-top: 1px solid rgba(148, 163, 184, 0.22);
    }

    /* Right Command Column: Top-Right Legend Box + 5 Large Arabic Hotspot Cards */
    .right-rail {
      position: absolute; top: 18px; right: 20px; width: 568px; height: 812px;
      display: flex; flex-direction: column; gap: 12px; z-index: 5;
    }
    .legend-box {
      background: linear-gradient(135deg, #0b1629 0%, #101f38 100%);
      border: 1.8px solid rgba(34, 211, 238, 0.45);
      border-radius: 16px; padding: 14px 16px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.48);
    }
    .legend-head {
      display: flex; justify-content: space-between; align-items: center; gap: 10px;
      margin-bottom: 10px; padding-bottom: 8px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.22);
    }
    .legend-title { font-size: 18.5px; font-weight: 700; color: #f8fafc; white-space: nowrap; }
    .ksa-stamp {
      font-size: 13.5px; font-weight: 700; color: #38bdf8;
      background: rgba(56, 189, 248, 0.13); border: 1px solid rgba(56, 189, 248, 0.38);
      padding: 4px 10px; border-radius: 8px; white-space: nowrap;
    }
    .kpi-grid {
      display: grid; grid-template-columns: 1fr 1fr; gap: 10px;
    }
    .kpi-tile {
      border-radius: 12px; padding: 10px 14px;
      display: flex; flex-direction: column; gap: 4px;
    }
    .kpi-lbl { font-size: 14px; font-weight: 700; color: #cbd5e1; }
    .kpi-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
    .kpi-num { font-size: 36px; font-weight: 800; line-height: 1; }
    .kpi-denom { font-size: 16px; font-weight: 600; color: #94a3b8; }
    .delta-pill {
      font-size: 15px; font-weight: 800; padding: 3px 9px; border-radius: 999px;
      border: 1.5px solid; white-space: nowrap; direction: ltr; unicode-bidi: isolate;
    }
    .kpi-sub { font-size: 13.5px; color: #cbd5e1; font-weight: 600; }

    .cards-wrap {
      flex: 1; display: flex; flex-direction: column; gap: 10px;
      background: rgba(10, 18, 32, 0.94);
      border: 1.5px solid rgba(148, 163, 184, 0.22);
      border-radius: 16px; padding: 12px 14px;
    }
    .cards-header {
      display: flex; justify-content: space-between; align-items: center;
      font-size: 17px; font-weight: 700; color: #22d3ee;
      padding-bottom: 6px; border-bottom: 1px solid rgba(148, 163, 184, 0.18);
    }
    .cards-count { font-size: 14px; color: #94a3b8; font-weight: 600; }
    .hs-card {
      flex: 1; display: flex; align-items: center; gap: 12px;
      padding: 10px 12px; border-radius: 12px;
      background: linear-gradient(90deg, rgba(20, 33, 56, 0.92), rgba(14, 24, 42, 0.92));
      border: 1px solid rgba(148, 163, 184, 0.16);
    }
    .hs-num {
      width: 40px; height: 40px; border-radius: 50%; flex-shrink: 0;
      display: flex; align-items: center; justify-content: center;
      font-family: "JetBrains Mono", monospace; font-size: 21px; font-weight: 800; color: #ffffff;
    }
    .hs-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
    .hs-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
    .hs-loc {
      font-size: 15px; font-weight: 700; color: #e2e8f0;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .hs-badges { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
    .badge {
      font-size: 12.5px; font-weight: 700; padding: 2px 7px; border-radius: 6px;
      border: 1px solid; line-height: 1.25; white-space: nowrap;
    }
    .hs-title {
      font-size: 17px; font-weight: 700; color: #ffffff; line-height: 1.32;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
    }

    /* Bottom Footer Strip */
    .footer-bar {
      position: absolute; bottom: 0; left: 0; right: 0; height: 54px;
      background: #08101e; border-top: 1.5px solid rgba(34, 211, 238, 0.25);
      display: flex; align-items: center; justify-content: space-between; padding: 0 26px;
      font-size: 15.5px; font-weight: 600; color: #cbd5e1;
    }
    .legend { display: flex; align-items: center; gap: 22px; }
    .lg-item { display: inline-flex; align-items: center; gap: 8px; }
    .dot { width: 12px; height: 12px; border-radius: 50%; display: inline-block; }
    .diamond { width: 12px; height: 12px; transform: rotate(45deg); border: 2.2px solid #f59e0b; display: inline-block; }
    .dash { width: 26px; height: 0; border-top: 3px dashed #22d3ee; display: inline-block; }
    .footer-url { color: #38bdf8; font-size: 15px; font-weight: 700; }
  </style>
</head>
<body>
  <div class="map-brand">
    <span class="brand-dot"></span>
    <span class="brand-title mono">MARSAD INTEL</span>
    <span class="brand-ver mono">v5.0</span>
  </div>

  <div class="map-mode-pill" style="${modeBadgeStyle}">${escapeHtml(modeBadgeLabel)}</div>

  <div class="map-focus-tag">
    <div>مكتب الواقعية الاستراتيجية: الخليج • هرمز • البحر الأحمر • ${escapeHtml(verifiedCountLabel)}</div>
    ${hardSignalsStrip ? `<div class="map-hard-signals">${escapeHtml(hardSignalsStrip)}</div>` : ""}
  </div>

  <svg class="map-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      <radialGradient id="oceanGlow" cx="55%" cy="46%" r="58%">
        <stop offset="0%" stop-color="#10223d"/>
        <stop offset="100%" stop-color="#050a14"/>
      </radialGradient>
      <radialGradient id="gulfFocusGlow" cx="${(((gulfX - mapX) / mapW) * 100).toFixed(1)}%" cy="${(((gulfY - mapY) / mapH) * 100).toFixed(1)}%" r="24%">
        <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.34"/>
        <stop offset="45%" stop-color="#06b6d4" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="#06b6d4" stop-opacity="0"/>
      </radialGradient>
      <filter id="pinGlow" x="-40%" y="-40%" width="180%" height="180%">
        <feGaussianBlur stdDeviation="3.2" result="blur"/>
        <feMerge>
          <feMergeNode in="blur"/>
          <feMergeNode in="SourceGraphic"/>
        </feMerge>
      </filter>
    </defs>
    <rect x="${mapX}" y="${mapY}" width="${mapW}" height="${mapH}" rx="16" fill="url(#oceanGlow)" stroke="#233a5e" stroke-width="1.8"/>
    <rect x="${mapX}" y="${mapY}" width="${mapW}" height="${mapH}" rx="16" fill="url(#gulfFocusGlow)"/>
    ${gridLines.join("\n")}
    <path d="${landPaths}" fill="#1b2b44" stroke="#42618e" stroke-width="1.4" stroke-linejoin="round"/>
    <!-- Gulf / MENA concentric tactical rings -->
    <circle cx="${gulfX}" cy="${gulfY}" r="52" fill="none" stroke="#f59e0b" stroke-opacity="0.52" stroke-width="1.6" stroke-dasharray="5 5"/>
    <circle cx="${gulfX}" cy="${gulfY}" r="96" fill="none" stroke="#22d3ee" stroke-opacity="0.36" stroke-width="1.3" stroke-dasharray="4 7"/>
    ${arcSvgs}
    ${cpSvgs}
    ${backgroundMarkers}
    ${hotspotLeaderLines}
    ${hotspotMarkers}
  </svg>

  <aside class="right-rail">
    <section class="legend-box">
      <div class="legend-head">
        <div class="legend-title">مرصد — المكتب الاستراتيجي</div>
        <div class="ksa-stamp">${escapeHtml(ksaStamp)}</div>
      </div>
      <div class="kpi-grid">
        <div class="kpi-tile" style="background:${gulfPal.glow}; border:1.5px solid ${gulfPal.border};">
          <span class="kpi-lbl">مؤشر الخليج والمنطقة</span>
          <div class="kpi-row">
            <div><span class="kpi-num mono" style="color:${gulfPal.color};">${cm.gulfTension}</span><span class="kpi-denom mono">/100</span></div>
            <span class="delta-pill mono" style="color:${gulfDeltaInfo.color}; background:${gulfDeltaInfo.bg}; border-color:${gulfDeltaInfo.border};">${escapeHtml(gulfDeltaInfo.text)}</span>
          </div>
          <span class="kpi-sub">متوسط 7أ: <strong class="mono" style="color:#ffffff;">${cm.ma7Gulf}</strong> • هرمز وباب المندب</span>
        </div>
        <div class="kpi-tile" style="background:${globalPal.glow}; border:1.5px solid ${globalPal.border};">
          <span class="kpi-lbl">مؤشر التوتر العالمي</span>
          <div class="kpi-row">
            <div><span class="kpi-num mono" style="color:${globalPal.color};">${cm.globalTension}</span><span class="kpi-denom mono">/100</span></div>
            <span class="delta-pill mono" style="color:${deltaInfo.color}; background:${deltaInfo.bg}; border-color:${deltaInfo.border};">${escapeHtml(deltaInfo.text)}</span>
          </div>
          <span class="kpi-sub">متوسط 7أ: <strong class="mono" style="color:#ffffff;">${cm.ma7Global}</strong> • ${escapeHtml(cm.tensionLevelAr)}</span>
        </div>
      </div>
    </section>

    <section class="cards-wrap">
      <div class="cards-header">
        <span>أبرز ${topHotspots.length} بؤر استراتيجية مدققة جغرافياً</span>
        <span class="cards-count mono">GEO-VERIFIED ${topHotspots.length} / ${cm.verifiedCount}</span>
      </div>
      ${sidebarCards}
    </section>
  </aside>

  <footer class="footer-bar">
    <div class="legend">
      <span class="lg-item"><i class="dot" style="background:#ef4444;"></i> حرج (S5)</span>
      <span class="lg-item"><i class="dot" style="background:#f59e0b;"></i> مرتفع (S4)</span>
      <span class="lg-item"><i class="dot" style="background:#06b6d4;"></i> متوسط (S3)</span>
      <span class="lg-item"><i class="diamond"></i> ممر استراتيجي</span>
      <span class="lg-item"><i class="dash"></i> روابط سببية (AI)</span>
    </div>
    <div class="footer-url mono">${escapeHtml(LIVE_SITE_URL.replace(/^https?:\/\//, ""))}</div>
  </footer>
</body>
</html>`;
}

function buildBriefPdfHtml(data, mapBase64) {
  const globalTension = Math.round(Number(data.global_tension ?? data.tension_index ?? 50));
  const gulfTension = deriveGulfTension(data);
  const deltaNum = Math.round(Number(data.tension_delta) || 0);
  const deltaSign = deltaNum > 0 ? `+${deltaNum}` : `${deltaNum}`;
  const ksaStamp = formatKsaDateTime(data.meta?.updated_at || new Date().toISOString());
  const modelsUsed =
    data.run_snapshot?.modelsUsed?.join(" / ") ||
    data.telemetry?.modelsUsed?.join(" / ") ||
    "Gen-4 Multi-Pass";

  const lensConfigs = [
    { key: "economic", accent: "#059669", bg: "#ecfdf5", label: "الزاوية الاقتصادية" },
    { key: "military_strategic", accent: "#dc2626", bg: "#fef2f2", label: "الزاوية العسكرية والاستراتيجية" },
    { key: "social", accent: "#d97706", bg: "#fffbeb", label: "الزاوية الاجتماعية والإنسانية" },
    { key: "diplomatic_political", accent: "#0284c7", bg: "#f0f9ff", label: "الزاوية الدبلوماسية والسياسية" }
  ];

  const lensesHtml = lensConfigs
    .map((cfg) => {
      const l = data.four_lenses?.[cfg.key] || {};
      const signals = (l.signals_ar || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("");
      return `
        <div class="lens-card" style="border-top: 3px solid ${cfg.accent}; background: ${cfg.bg};">
          <div class="lens-head">
            <strong style="color:${cfg.accent};">${escapeHtml(cfg.label)}</strong>
            <span class="risk-tag" style="color:${cfg.accent}; border-color:${cfg.accent};">${escapeHtml(l.risk_level || "elevated")}</span>
          </div>
          <div class="lens-headline">${escapeHtml(l.headline_ar || "")}</div>
          <p class="lens-body">${escapeHtml(l.analysis_ar || "")}</p>
          ${signals ? `<ul class="lens-signals">${signals}</ul>` : ""}
        </div>`;
    })
    .join("");

  const dirLabels = { up: "↑ صعود", down: "↓ تراجع", volatile: "⚡ تقلب", neutral: "— مستقر" };
  const macroHtml = (data.macro_matrix || [])
    .map(
      (m) => `
      <div class="macro-box">
        <div class="macro-top">
          <strong>${escapeHtml(m.name_ar)}</strong>
          <span class="macro-dir dir-${escapeHtml(m.direction)}">${escapeHtml(dirLabels[m.direction] || m.direction)}</span>
        </div>
        <p>${escapeHtml(m.rationale_ar)}</p>
      </div>`
    )
    .join("");

  const top15Rows = selectTopHotspots(data.events || [], 15)
    .map((e, i) => {
      const tier = normalizeSourceTier(e.sourceTier || e.source_tier || inferSourceTierFromEvent(e), "T2");
      const corr = Number(e.corroborationCount ?? e.source_count ?? 1) || 1;
      const srcUrl = e.sourceUrl || e.sources?.[0]?.url || "#";
      const srcName = e.sourceName || e.sources?.[0]?.source_ar || "المصدر";
      return `
      <tr>
        <td class="mono">${i + 1}</td>
        <td><span class="sev-badge sev-${e.severity}">S${e.severity}</span></td>
        <td class="mono">${escapeHtml(tier)}</td>
        <td>${escapeHtml(e.location_ar)}</td>
        <td>
          <strong>${escapeHtml(e.title_ar)}</strong>
          <div class="ev-sub">${escapeHtml(e.summary_ar)}</div>
        </td>
        <td class="mono">${corr}</td>
        <td><a href="${escapeHtml(srcUrl)}">${escapeHtml(srcName)}</a></td>
      </tr>`;
    })
    .join("");

  const whatChangedAr =
    data.what_changed_since_last_run?.ar ||
    data.calibration_review?.summary_ar ||
    "";

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&display=swap" rel="stylesheet">
  <style>
    @page { size: A4; margin: 14mm 13mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #0f172a; background: #ffffff; font-family: "IBM Plex Sans Arabic", "DejaVu Sans", sans-serif; font-size: 11px; line-height: 1.55; }
    .mono { font-family: "JetBrains Mono", monospace; }
    .cover-header { background: linear-gradient(135deg, #070d18 0%, #0f1d34 100%); color: #f8fafc; padding: 13px 18px; border-radius: 10px; border-bottom: 3px solid #06b6d4; margin-bottom: 10px; }
    .cover-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .cover-title h1 { margin: 0; font-size: 18px; font-weight: 700; }
    .cover-title p { margin: 2px 0 0; font-size: 10px; color: #94a3b8; }
    .tension-box { background: rgba(239,68,68,0.16); border: 1.5px solid #ef4444; border-radius: 8px; padding: 5px 12px; text-align: center; }
    .tension-num { font-size: 16px; font-weight: 700; color: #f87171; }
    .tension-lbl { font-size: 9.5px; color: #fca5a5; }
    .cover-meta { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; padding-top: 7px; border-top: 1px solid rgba(148,163,184,0.22); font-size: 9.5px; color: #cbd5e1; }
    .map-frame { border: 1px solid #cbd5e1; border-radius: 9px; overflow: hidden; margin-bottom: 10px; background: #050a14; max-height: 300px; display: flex; align-items: center; justify-content: center; }
    .map-frame img { width: 100%; max-height: 300px; object-fit: contain; display: block; }
    .section-title { font-size: 12px; font-weight: 700; color: #0f172a; border-inline-start: 4px solid #0284c7; padding-inline-start: 8px; margin: 9px 0 6px; page-break-after: avoid; }
    .hero-box { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 12px; font-size: 10.5px; line-height: 1.55; margin-bottom: 8px; }
    .lenses-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 8px; }
    .lens-card { border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; page-break-inside: avoid; }
    .lens-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 3px; font-size: 10.5px; }
    .risk-tag { font-family: "JetBrains Mono", monospace; font-size: 8.5px; text-transform: uppercase; border: 1px solid; border-radius: 999px; padding: 1px 6px; }
    .lens-headline { font-weight: 700; font-size: 10.2px; margin-bottom: 3px; color: #0f172a; }
    .lens-body { margin: 0 0 4px; font-size: 9.4px; color: #334155; line-height: 1.45; }
    .lens-signals { margin: 0; padding-inline-start: 14px; font-size: 8.9px; color: #475569; line-height: 1.38; }
    .macro-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 7px; margin-bottom: 12px; }
    .macro-box { border: 1px solid #cbd5e1; border-radius: 7px; padding: 8px; background: #ffffff; page-break-inside: avoid; }
    .macro-top { display: flex; flex-direction: column; gap: 2px; margin-bottom: 4px; font-size: 10px; }
    .macro-dir { font-weight: 700; font-size: 9.5px; }
    .dir-up { color: #059669; } .dir-down { color: #dc2626; } .dir-volatile { color: #d97706; } .dir-neutral { color: #64748b; }
    .macro-box p { margin: 0; font-size: 9.2px; color: #475569; line-height: 1.4; }
    .events-table { width: 100%; border-collapse: collapse; font-size: 9.4px; }
    .events-table th, .events-table td { border: 1px solid #e2e8f0; padding: 5px 6px; text-align: right; vertical-align: top; }
    .events-table th { background: #0f172a; color: #ffffff; font-weight: 600; }
    .events-table tr:nth-child(even) { background: #f8fafc; }
    .ev-sub { font-size: 8.6px; color: #475569; margin-top: 2px; }
    .sev-badge { display: inline-block; padding: 1px 6px; border-radius: 4px; color: #fff; font-family: "JetBrains Mono", monospace; font-weight: 700; font-size: 9px; }
    .sev-5 { background: #dc2626; } .sev-4 { background: #d97706; } .sev-3 { background: #0284c7; } .sev-2, .sev-1 { background: #059669; }
    .page-break { page-break-before: always; }
    .pdf-footer { margin-top: 14px; padding-top: 8px; border-top: 1px solid #cbd5e1; font-size: 9px; color: #64748b; display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <header class="cover-header">
    <div class="cover-top">
      <div class="cover-title">
        <h1>مرصد v3.0 | التقرير الاستخباراتي التنفيذي</h1>
        <p>Marsad Intel v3.0 — Cumulative Geopolitical, Gulf &amp; Energy Brief</p>
      </div>
      <div class="tension-box">
        <div class="tension-num mono">عالمي ${globalTension}/100 (${deltaSign}) • خليج ${gulfTension}/100</div>
        <div class="tension-lbl">${escapeHtml(data.tension_level_ar || "")}</div>
      </div>
    </div>
    <div class="cover-meta">
      <span>التوقيت: <strong>${escapeHtml(ksaStamp)}</strong></span>
      <span>المحرك: <strong class="mono">${escapeHtml(modelsUsed)}</strong></span>
      <span>الأحداث الموثقة: <strong>${data.events?.length || 0}</strong></span>
    </div>
  </header>

  <div class="map-frame">
    <img src="data:image/png;base64,${mapBase64}" alt="Marsad Intel Tactical Map">
  </div>

  <h2 class="section-title">التحليل العام (Executive Synthesis)</h2>
  <div class="hero-box">${escapeHtml(data.overall_synthesis?.ar || "")}</div>

  ${whatChangedAr ? `<h2 class="section-title">ما تغيّر عن القراءة السابقة</h2><div class="hero-box">${escapeHtml(whatChangedAr)}</div>` : ""}

  <h2 class="section-title">تحليل الزوايا الأربع (4-Lens Matrix)</h2>
  <div class="lenses-grid">${lensesHtml}</div>

  <div class="page-break"></div>

  <h2 class="section-title">مصفوفة أثر الخليج والأسواق العالمية</h2>
  <div class="macro-grid">${macroHtml}</div>

  <h2 class="section-title">أبرز 15 حدثاً موثقاً</h2>
  <table class="events-table">
    <thead>
      <tr><th>#</th><th>الشدة</th><th>الفئة</th><th>الموقع</th><th>الحدث</th><th>المصادر</th><th>المصدر الرئيسي</th></tr>
    </thead>
    <tbody>${top15Rows}</tbody>
  </table>

  <div class="pdf-footer">
    <span>مرصد v3.0 (Marsad Intel) — لأغراض المتابعة المعلوماتية فقط.</span>
    <span class="mono">${escapeHtml(LIVE_SITE_URL)}</span>
  </div>
</body>
</html>`;
}

function styleHeaderRow(row) {
  row.font = { name: "Arial", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  row.alignment = { vertical: "middle", horizontal: "right", wrapText: true };
  row.height = 26;
}

function styleSeverityCell(cell, severity) {
  const sev = Number(severity) || 2;
  if (sev >= 5) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFB91C1C" } };
  } else if (sev === 4) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFB45309" } };
  } else if (sev === 3) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0F2FE" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF0369A1" } };
  } else {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCFCE7" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF15803D" } };
  }
  cell.alignment = { vertical: "middle", horizontal: "center" };
}

function styleTierCell(cell, tier) {
  const t = normalizeSourceTier(tier, "T2");
  if (t === "T1") {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD1FAE5" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF065F46" } };
  } else if (t === "T2") {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEAFE" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF1E40AF" } };
  } else {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF475569" } };
  }
  cell.alignment = { vertical: "middle", horizontal: "center" };
}

function styleTensionCell(cell, score) {
  const n = Number(score) || 50;
  if (n >= 80) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFB91C1C" } };
  } else if (n >= 65) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFB45309" } };
  } else {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0F2FE" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF0369A1" } };
  }
  cell.alignment = { vertical: "middle", horizontal: "center" };
}

function styleForecastStatusCell(cell, status) {
  const st = String(status || "PENDING").toUpperCase();
  if (st === "VERIFIED") {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCFCE7" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF166534" } };
  } else if (st === "PARTIAL") {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF92400E" } };
  } else if (st === "REFUTED") {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF991B1B" } };
  } else {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF475569" } };
  }
  cell.alignment = { vertical: "middle", horizontal: "center" };
}

function styleLinkCell(cell) {
  if (cell.value && typeof cell.value === "object" && cell.value.hyperlink) {
    cell.font = { name: "Arial", size: 10, color: { argb: "FF0284C7" }, underline: true };
  }
}

/**
 * Generates the 6-tab Arabic RTL Cumulative Intelligence Workbook (marsad-cumulative-intel.xlsx).
 */
export async function generateExcelWorkbook(
  data,
  outPath,
  { runsHistory = [], eventsLedger = [], forecastsLedger = [], memory = null, calibrationMemory = null } = {}
) {
  const ExcelJS = resolveExternalModule(["exceljs"]);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Marsad Intel v3.5 (مرصد)";
  workbook.created = new Date(data.meta?.updated_at || Date.now());
  workbook.modified = new Date();

  // =========================================================================
  // Sheet 1: 01_ملخص_الجلسات_التراكمي (Longitudinal Runs History + MA7)
  // =========================================================================
  const s1 = workbook.addWorksheet("01_ملخص_الجلسات_التراكمي", {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }]
  });
  s1.columns = [
    { header: "معرف الجلسة", key: "run_id", width: 20 },
    { header: "التوقيت (الرياض)", key: "timestamp_ksa", width: 22 },
    { header: "التوقيت (UTC)", key: "timestamp_utc", width: 22 },
    { header: "نمط التشغيل", key: "run_mode", width: 18 },
    { header: "حالة المؤشر", key: "score_status", width: 16 },
    { header: "التوتر العالمي", key: "global_tension", width: 14 },
    { header: "توتر الخليج", key: "gulf_tension", width: 14 },
    { header: "متوسط 7 أيام (عالمي)", key: "ma7_global", width: 18 },
    { header: "متوسط 7 أيام (خليج)", key: "ma7_gulf", width: 18 },
    { header: "التغير (Δ)", key: "tension_delta", width: 12 },
    { header: "وضع المحرك", key: "api_tier_mode", width: 18 },
    { header: "النماذج المستخدمة", key: "models_used", width: 32 },
    { header: "أحداث موثقة", key: "verified_count", width: 13 },
    { header: "مستبعد (قديم)", key: "dropped_stale_count", width: 14 },
    { header: "أحداث جديدة", key: "new_events_count", width: 13 },
    { header: "أبرز البؤر", key: "top_hotspots", width: 42 },
    { header: "الملخص التنفيذي", key: "executive_summary_ar", width: 64 }
  ];
  styleHeaderRow(s1.getRow(1));

  const runsNewestFirst = [...runsHistory].sort(
    (a, b) => new Date(b.timestampUtc || 0).getTime() - new Date(a.timestampUtc || 0).getTime()
  );

  for (const r of runsNewestFirst) {
    const row = s1.addRow({
      run_id: safeExcelValue(r.runId),
      timestamp_ksa: safeExcelValue(r.timestampKsaSortable || formatKsaSortable(r.timestampUtc)),
      timestamp_utc: safeExcelValue(r.timestampUtc),
      run_mode: safeExcelValue(r.runMode || EXECUTION_MODES.SCHEDULED_BRIEF),
      score_status: safeExcelValue(r.scoreStatus || "live_anchored"),
      global_tension: Number(r.globalTension) || 50,
      gulf_tension: Number(r.gulfTension) || 50,
      ma7_global: Number(r.ma7Global ?? r.globalTension) || 50,
      ma7_gulf: Number(r.ma7Gulf ?? r.gulfTension) || 50,
      tension_delta: Number(r.tensionDelta) || 0,
      api_tier_mode: safeExcelValue(r.apiTierMode || "free_gen4"),
      models_used: safeExcelValue((r.modelsUsed || []).join(" | ")),
      verified_count: Number(r.verifiedCount) || 0,
      dropped_stale_count: Number(r.droppedStaleCount) || 0,
      new_events_count: Number(r.newEventsCount) || 0,
      top_hotspots: safeExcelValue((r.topHotspots || []).join(" | ")),
      executive_summary_ar: safeExcelValue(r.executiveSummaryAr || "")
    });
    row.alignment = { vertical: "top", horizontal: "right", wrapText: true };
    styleTensionCell(row.getCell("global_tension"), r.globalTension);
    styleTensionCell(row.getCell("gulf_tension"), r.gulfTension);

    const deltaCell = row.getCell("tension_delta");
    const dVal = Number(r.tensionDelta) || 0;
    deltaCell.alignment = { vertical: "middle", horizontal: "center" };
    deltaCell.font = {
      name: "Arial",
      size: 10,
      bold: true,
      color: { argb: dVal > 0 ? "FFB91C1C" : dVal < 0 ? "FF15803D" : "FF475569" }
    };
  }
  s1.autoFilter = { from: "A1", to: "Q1" };

  // =========================================================================
  // Sheet 2: 02_سجل_الأحداث_الموثقة (Cumulative Verified Events Ledger)
  // =========================================================================
  const s2 = workbook.addWorksheet("02_سجل_الأحداث_الموثقة", {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }]
  });
  s2.columns = [
    { header: "البصمة", key: "fingerprint", width: 18 },
    { header: "المعرف", key: "event_id", width: 16 },
    { header: "وقت النشر (الرياض)", key: "published_at_ksa", width: 20 },
    { header: "آخر رصد (الرياض)", key: "last_seen_ksa", width: 20 },
    { header: "الإقليم", key: "region", width: 18 },
    { header: "الموقع", key: "location_ar", width: 18 },
    { header: "الشدة", key: "severity", width: 10 },
    { header: "فئة المصدر", key: "source_tier", width: 12 },
    { header: "المصدر الرئيسي", key: "source_name", width: 22 },
    { header: "حالة التأكيد", key: "corroboration_badge", width: 20 },
    { header: "المصادر المؤيدة", key: "corroborated_sources", width: 34 },
    { header: "الجدة", key: "is_new", width: 13 },
    { header: "العنوان (عربي)", key: "title_ar", width: 46 },
    { header: "الملخص التنفيذي", key: "summary_ar", width: 54 },
    { header: "الرابط الأصلي", key: "source_url", width: 38 }
  ];
  styleHeaderRow(s2.getRow(1));

  const eventsSorted = [...eventsLedger].sort((a, b) => {
    const timeDiff =
      parseKsaSortableToMs(b.published_at_ksa || b.ingested_at_ksa) -
      parseKsaSortableToMs(a.published_at_ksa || a.ingested_at_ksa);
    if (timeDiff !== 0) return timeDiff;
    return (Number(b.severity) || 0) - (Number(a.severity) || 0);
  });

  for (const ev of eventsSorted) {
    const corr = Math.max(1, Number(ev.corroboration_count) || 1);
    const corrBadge = corr >= 2 ? `✅ مؤكد (${corr} مصادر)` : "⚠️ مصدر واحد";
    const row = s2.addRow({
      fingerprint: safeExcelValue(ev.fingerprint),
      event_id: safeExcelValue(ev.event_id),
      published_at_ksa: safeExcelValue(ev.published_at_ksa),
      last_seen_ksa: safeExcelValue(ev.last_seen_ksa || ev.ingested_at_ksa),
      region: safeExcelValue(REGION_LABELS_AR[ev.region] || ev.region),
      location_ar: safeExcelValue(ev.location_ar),
      severity: Number(ev.severity) || 2,
      source_tier: normalizeSourceTier(ev.source_tier, "T2"),
      source_name: safeExcelValue(ev.source_name),
      corroboration_badge: corrBadge,
      corroborated_sources: safeExcelValue(ev.corroborated_sources),
      is_new: ev.is_new_since_last_run ? "جديد" : "متابع",
      title_ar: safeExcelValue(ev.title_ar),
      summary_ar: safeExcelValue(ev.summary_ar),
      source_url: makeHyperlinkCell(ev.source_url, ev.source_name || ev.source_url)
    });
    row.alignment = { vertical: "top", horizontal: "right", wrapText: true };
    styleSeverityCell(row.getCell("severity"), ev.severity);
    styleTierCell(row.getCell("source_tier"), ev.source_tier);
    styleLinkCell(row.getCell("source_url"));
  }
  s2.autoFilter = { from: "A1", to: "O1" };

  // =========================================================================
  // Sheet 3: 03_مؤشرات_الاتجاه_7_أيام (7-Day Rolling Regional Heat & Daily Tension)
  // =========================================================================
  const s3 = workbook.addWorksheet("03_مؤشرات_الاتجاه_7_أيام", {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 2 }]
  });
  s3.columns = [
    { header: "الإقليم / التاريخ", key: "col1", width: 26 },
    { header: "أحداث 7 أيام / جلسات", key: "col2", width: 20 },
    { header: "حرجة (S4-5) / عالمي", key: "col3", width: 20 },
    { header: "متوسط الشدة / خليج", key: "col4", width: 20 },
    { header: "آخر 24س / أعلى توتر", key: "col5", width: 20 },
    { header: "سرعة التصعيد / Δ يومي", key: "col6", width: 24 },
    { header: "متوسط التأكيد", key: "col7", width: 18 },
    { header: "أبرز بؤرة / ملاحظات", key: "col8", width: 34 }
  ];

  // Top 7-day baseline banner
  const bGlobal = memory?.baseline7dGlobal ?? Math.round(Number(data.global_tension ?? data.tension_index ?? 50));
  const bGulf = memory?.baseline7dGulf ?? deriveGulfTension(data);
  s3.mergeCells("A1:H1");
  const s3Banner = s3.getCell("A1");
  s3Banner.value = `ملخص الاتجاه التراكمي (آخر 7 أيام) — متوسط التوتر العالمي: ${bGlobal}/100  |  متوسط توتر الخليج: ${bGulf}/100  |  إجمالي الجلسات: ${runsHistory.length}  |  الأحداث التراكمية: ${eventsLedger.length}`;
  s3Banner.font = { name: "Arial", size: 12, bold: true, color: { argb: "FFFFFFFF" } };
  s3Banner.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E7490" } };
  s3Banner.alignment = { vertical: "middle", horizontal: "right" };
  s3.getRow(1).height = 28;

  const regHeader = s3.addRow({
    col1: "الإقليم",
    col2: "أحداث آخر 7 أيام",
    col3: "أحداث حرجة (S4-S5)",
    col4: "متوسط الشدة",
    col5: "أحداث آخر 24 ساعة",
    col6: "سرعة التصعيد (Velocity)",
    col7: "متوسط المصادر/حدث",
    col8: "أبرز بؤرة في الإقليم"
  });
  styleHeaderRow(regHeader);

  const nowMs = Math.max(
    new Date(data.meta?.updated_at || Date.now()).getTime() || Date.now(),
    ...eventsLedger.map((e) => parseKsaSortableToMs(e.published_at_ksa || e.ingested_at_ksa))
  );
  const cutoff7d = nowMs - 7 * 24 * 3600 * 1000;
  const cutoff24h = nowMs - 24 * 3600 * 1000;

  const events7d = eventsLedger.filter((e) => {
    const ms = parseKsaSortableToMs(e.published_at_ksa || e.ingested_at_ksa);
    return ms === 0 || ms >= cutoff7d;
  });

  const regionsOrder = ["mena", "europe", "asia", "americas", "africa", "global"];
  for (const regKey of regionsOrder) {
    const regEvents = events7d.filter((e) => String(e.region || "global").toLowerCase() === regKey);
    const total7d = regEvents.length;
    const critCount = regEvents.filter((e) => (Number(e.severity) || 0) >= 4).length;
    const avgSev =
      total7d > 0
        ? Number((regEvents.reduce((acc, e) => acc + (Number(e.severity) || 2), 0) / total7d).toFixed(2))
        : 0;
    const last24h = regEvents.filter(
      (e) => parseKsaSortableToMs(e.published_at_ksa || e.ingested_at_ksa) >= cutoff24h
    ).length;
    const dailyAvg = total7d / 7;
    let velocityLabel = "— مستقر";
    if (dailyAvg > 0) {
      const ratio = (last24h - dailyAvg) / dailyAvg;
      if (ratio >= 0.25) velocityLabel = `▲ متسارع (+${Math.round(ratio * 100)}%)`;
      else if (ratio <= -0.25) velocityLabel = `▼ متباطئ (${Math.round(ratio * 100)}%)`;
    } else if (last24h > 0) {
      velocityLabel = "▲ نشاط جديد";
    }
    const avgCorr =
      total7d > 0
        ? Number(
            (regEvents.reduce((acc, e) => acc + (Number(e.corroboration_count) || 1), 0) / total7d).toFixed(2)
          )
        : 0;

    const locFreq = new Map();
    for (const e of regEvents) {
      const loc = String(e.location_ar || "").trim();
      if (!loc) continue;
      locFreq.set(loc, (locFreq.get(loc) || 0) + (Number(e.severity) || 2));
    }
    const topLoc = [...locFreq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "—";

    const row = s3.addRow({
      col1: REGION_LABELS_AR[regKey] || regKey,
      col2: total7d,
      col3: critCount,
      col4: avgSev,
      col5: last24h,
      col6: velocityLabel,
      col7: avgCorr,
      col8: safeExcelValue(topLoc)
    });
    row.alignment = { vertical: "middle", horizontal: "right" };
    if (critCount >= 10) {
      row.getCell("col3").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } };
      row.getCell("col3").font = { name: "Arial", size: 10, bold: true, color: { argb: "FFB91C1C" } };
    }
  }

  s3.addRow({});
  const dailyHeader = s3.addRow({
    col1: "التاريخ (بتوقيت الرياض)",
    col2: "عدد الجلسات",
    col3: "متوسط التوتر العالمي",
    col4: "متوسط توتر الخليج",
    col5: "أعلى توتر مسجل",
    col6: "التغير اليومي (Δ)",
    col7: "متوسط الأحداث الموثقة",
    col8: "أبرز بؤرة في اليوم"
  });
  styleHeaderRow(dailyHeader);

  const byDay = new Map();
  for (const r of runsHistory) {
    const ksaStamp = r.timestampKsaSortable || formatKsaSortable(r.timestampUtc);
    const dayKey = ksaStamp.slice(0, 10) || String(r.timestampUtc || "").slice(0, 10);
    if (!dayKey) continue;
    if (!byDay.has(dayKey)) byDay.set(dayKey, []);
    byDay.get(dayKey).push(r);
  }

  const sortedDays = [...byDay.keys()].sort();
  let prevDayGlobal = null;
  const dailySummaryRows = [];
  for (const dayKey of sortedDays) {
    const list = byDay.get(dayKey);
    const avgG = Math.round(list.reduce((a, r) => a + (Number(r.globalTension) || 50), 0) / list.length);
    const avgGulf = Math.round(list.reduce((a, r) => a + (Number(r.gulfTension) || 50), 0) / list.length);
    const maxG = Math.max(...list.map((r) => Number(r.globalTension) || 50));
    const avgEv = Math.round(list.reduce((a, r) => a + (Number(r.verifiedCount) || 0), 0) / list.length);
    const dayDelta = prevDayGlobal === null ? 0 : avgG - prevDayGlobal;
    prevDayGlobal = avgG;
    const hotspot = list[list.length - 1]?.topHotspots?.[0] || "—";
    dailySummaryRows.push({ dayKey, count: list.length, avgG, avgGulf, maxG, dayDelta, avgEv, hotspot });
  }

  for (const d of dailySummaryRows.reverse()) {
    const row = s3.addRow({
      col1: d.dayKey,
      col2: d.count,
      col3: d.avgG,
      col4: d.avgGulf,
      col5: d.maxG,
      col6: d.dayDelta,
      col7: d.avgEv,
      col8: safeExcelValue(d.hotspot)
    });
    row.alignment = { vertical: "middle", horizontal: "right" };
    styleTensionCell(row.getCell("col3"), d.avgG);
    styleTensionCell(row.getCell("col4"), d.avgGulf);
  }

  // =========================================================================
  // Sheet 4: 04_تقييم_دقة_التوقعات (Forecast Accuracy Scorecard)
  // =========================================================================
  const s4 = workbook.addWorksheet("04_تقييم_دقة_التوقعات", {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 2 }]
  });
  s4.columns = [
    { header: "معرف التوقع", key: "forecast_id", width: 22 },
    { header: "تاريخ الإصدار (الرياض)", key: "created_at_ksa", width: 22 },
    { header: "الأفق (ساعة)", key: "horizon_hours", width: 13 },
    { header: "الإقليم", key: "region", width: 18 },
    { header: "مستوى الثقة %", key: "confidence", width: 14 },
    { header: "حالة التحقق", key: "status", width: 18 },
    { header: "نص التوقع (عربي)", key: "claim", width: 56 },
    { header: "Forecast (EN)", key: "claim_en", width: 48 },
    { header: "تاريخ التقييم (الرياض)", key: "graded_at_ksa", width: 22 },
    { header: "رابط الدليل", key: "evidence_url", width: 34 }
  ];

  const stats = computeForecastStats(forecastsLedger);
  const accPct = stats.v4Graded > 0 ? stats.v4AccuracyPct : stats.accuracyPct;
  const brierText = stats.brierScore !== null ? `Brier: ${stats.brierScore}` : "Brier: —";
  const v4Seg =
    stats.v4Graded > 0
      ? `دقة v4 (بعد 20 ديسمبر): ${stats.v4AccuracyPct}% (${stats.v4Graded} تقييم | ${brierText})`
      : `دقة v4: بانتظار التقييم (${brierText})`;

  s4.mergeCells("A1:J1");
  const accBanner = s4.getCell("A1");
  accBanner.value =
    stats.graded > 0
      ? `بطاقة المعايرة (v4.0): ${v4Seg}  |  إجمالي: ${stats.total}  |  مقيّمة: ${stats.graded} (متحقق: ${stats.verified} • جزئي: ${stats.partial} • غير متحقق: ${stats.refuted})  |  مفتوحة (قيد المتابعة): ${stats.open_active}  |  منتهية (غير مقيمة): ${stats.expired_ungraded}`
      : `بطاقة المعايرة (v4.0): بانتظار أول دورة تقييم  |  إجمالي: ${stats.total}  |  مفتوحة (قيد المتابعة): ${stats.open_active}  |  منتهية (غير مقيمة): ${stats.expired_ungraded}`;
  accBanner.font = { name: "Arial", size: 11.5, bold: true, color: { argb: "FFFFFFFF" } };
  accBanner.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: accPct >= 70 ? "FF065F46" : stats.graded > 0 ? "FF92400E" : "FF1E3A5F" }
  };
  accBanner.alignment = { vertical: "middle", horizontal: "right" };
  s4.getRow(1).height = 28;

  const fcHeader = s4.addRow({
    forecast_id: "معرف التوقع",
    created_at_ksa: "تاريخ الإصدار (الرياض)",
    horizon_hours: "الأفق (ساعة)",
    region: "الإقليم",
    confidence: "مستوى الثقة %",
    status: "حالة التحقق",
    claim: "نص التوقع (عربي)",
    claim_en: "Forecast (EN)",
    graded_at_ksa: "تاريخ التقييم (الرياض)",
    evidence_url: "رابط الدليل"
  });
  styleHeaderRow(fcHeader);

  const forecastsNewest = [...forecastsLedger].sort(
    (a, b) => new Date(b.createdAtUtc || 0).getTime() - new Date(a.createdAtUtc || 0).getTime()
  );

  for (const fc of forecastsNewest) {
    const row = s4.addRow({
      forecast_id: safeExcelValue(fc.forecastId),
      created_at_ksa: safeExcelValue(fc.createdAtKsa || formatKsaSortable(fc.createdAtUtc)),
      horizon_hours: Number(fc.horizonHours) || 48,
      region: safeExcelValue(REGION_LABELS_AR[fc.region] || fc.region),
      confidence: Number(fc.confidence) || 65,
      status: FORECAST_STATUS_AR[fc.status] || fc.status,
      claim: safeExcelValue(fc.claim),
      claim_en: safeExcelValue(fc.claim_en),
      graded_at_ksa: safeExcelValue(fc.gradedAtKsa || "—"),
      evidence_url: makeHyperlinkCell(fc.evidenceUrl, "عرض الدليل المصدري")
    });
    row.alignment = { vertical: "top", horizontal: "right", wrapText: true };
    styleForecastStatusCell(row.getCell("status"), fc.status);
    styleLinkCell(row.getCell("evidence_url"));
  }
  s4.autoFilter = { from: "A2", to: "J2" };

  // =========================================================================
  // Sheet 5: 05_أحدث_تقرير_تنفيذي (Latest Executive Synthesis, Single Source of Truth)
  // =========================================================================
  const s5 = workbook.addWorksheet("05_أحدث_تقرير_تنفيذي", {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }]
  });
  s5.columns = [
    { header: "القسم / البند", key: "section", width: 28 },
    { header: "التحليل العربي", key: "ar", width: 64 },
    { header: "English Analysis", key: "en", width: 58 },
    { header: "المؤشر / التقييم", key: "meta", width: 24 }
  ];
  styleHeaderRow(s5.getRow(1));

  const cm = resolveCanonicalMapMetrics(data, memory);
  const deltaStr = cm.globalDelta > 0 ? `+${cm.globalDelta}` : `${cm.globalDelta}`;
  const gulfDeltaStr = cm.gulfDelta > 0 ? `+${cm.gulfDelta}` : `${cm.gulfDelta}`;

  s5.addRow({
    section: "مؤشر التوتر الخليجي والعالمي (Single Source of Truth)",
    ar: safeExcelValue(
      `الخليج: ${cm.gulfTension}/100 (متوسط 7أ: ${cm.ma7Gulf}، Δ7d ${gulfDeltaStr}) — العالمي: ${cm.globalTension}/100 (متوسط 7أ: ${cm.ma7Global}، Δ7d ${deltaStr}) — الحالة: ${cm.alertHeaderAr || cm.tensionLevelAr}`
    ),
    en: safeExcelValue(
      `Gulf: ${cm.gulfTension}/100 (7d avg: ${cm.ma7Gulf}, Δ7d ${gulfDeltaStr}) — Global: ${cm.globalTension}/100 (7d avg: ${cm.ma7Global}, Δ7d ${deltaStr}) — Alert: ${cm.alertLevel}`
    ),
    meta: `${cm.gulfTension} / ${cm.globalTension}`
  });

  s5.addRow({
    section: "التوقيت والمحرك (بتوقيت الرياض)",
    ar: safeExcelValue(formatKsaDateTime(data.meta?.updated_at)),
    en: safeExcelValue(
      `UTC: ${data.meta?.updated_at || ""} | Verified Events: ${cm.verifiedCount} | Runs: ${runsHistory.length}`
    ),
    meta: safeExcelValue(
      data.run_snapshot?.modelsUsed?.join(", ") ||
        data.telemetry?.modelsUsed?.join(", ") ||
        "v4.0"
    )
  });

  s5.addRow({
    section: "التحليل التنفيذي العام",
    ar: safeExcelValue(data.overall_synthesis?.ar),
    en: safeExcelValue(data.overall_synthesis?.en),
    meta: "Overall Synthesis"
  });

  // What Changed Since Last Run
  const deltaSummaryAr =
    data.what_changed_since_last_run?.ar ||
    (data.what_changed_since_last_run?.bullets_ar || []).join(" • ") ||
    data.calibration_review?.summary_ar ||
    "";
  const deltaSummaryEn =
    data.what_changed_since_last_run?.en ||
    (data.what_changed_since_last_run?.bullets_en || []).join(" • ") ||
    data.calibration_review?.summary_en ||
    "";
  s5.addRow({
    section: "ما تغيّر عن القراءة السابقة",
    ar: safeExcelValue(deltaSummaryAr),
    en: safeExcelValue(deltaSummaryEn),
    meta: `دقة التوقعات: ${accPct}%`
  });

  for (const b of data.what_changed_since_last_run?.bullets_ar || []) {
    s5.addRow({
      section: "• نقطة تغيّر رئيسية",
      ar: safeExcelValue(b),
      en: "",
      meta: "Delta"
    });
  }

  // 4-Lens Strategic Matrix
  for (const key of ["economic", "military_strategic", "social", "diplomatic_political"]) {
    const l = data.four_lenses?.[key];
    if (!l) continue;
    s5.addRow({
      section: safeExcelValue(`الزاوية: ${l.title_ar || key}`),
      ar: safeExcelValue(`${l.headline_ar || ""} — ${l.analysis_ar || ""}`),
      en: safeExcelValue(`${l.headline_en || ""} — ${l.analysis_en || ""}`),
      meta: safeExcelValue(l.risk_level || "elevated")
    });
  }

  // Macro & Gulf Matrix
  for (const m of data.macro_matrix || []) {
    s5.addRow({
      section: safeExcelValue(`أثر الأسواق والخليج: ${m.name_ar || m.name_en}`),
      ar: safeExcelValue(m.rationale_ar),
      en: safeExcelValue(m.rationale_en),
      meta: safeExcelValue(m.direction)
    });
  }

  // Causal Connections
  for (const c of data.connections || []) {
    s5.addRow({
      section: safeExcelValue(`رابط سببي: ${c.from_location_ar} ⇄ ${c.to_location_ar}`),
      ar: safeExcelValue(`${c.label_ar || ""} — ${c.rationale_ar || ""}`),
      en: safeExcelValue(`${c.label_en || ""} — ${c.rationale_en || ""}`),
      meta: "Causal Arc"
    });
  }

  // BLUF & Signposts (v4.0)
  if (data.bluf?.ar) {
    s5.addRow({
      section: "الخلاصة الحاكمة (BLUF)",
      ar: safeExcelValue(data.bluf.ar),
      en: safeExcelValue(data.bluf.en || ""),
      meta: "BLUF"
    });
  }
  for (const ds of data.core_dossiers || []) {
    const impactTxt =
      String(ds.gulf_impact_level || "").toLowerCase() === "low"
        ? "أثر غير مباشر / محدود على الخليج"
        : ds.incentives_and_gulf_impact_ar || ds.gulf_impact_short || "";
    s5.addRow({
      section: safeExcelValue(`ملف حاكم: ${ds.title_ar || ""}`),
      ar: safeExcelValue(`الواقع مقابل الضجيج: ${ds.signal_vs_noise_ar || ds.reality_vs_noise_short || ""} | أثر الخليج: ${impactTxt}`),
      en: safeExcelValue(ds.title_en || ""),
      meta: safeExcelValue(ds.source_tier || "T2")
    });
  }
  for (const sp of data.signposts_72h || []) {
    s5.addRow({
      section: "مؤشر مراقبة (72 ساعة)",
      ar: safeExcelValue(sp.ar || sp),
      en: safeExcelValue(sp.en || ""),
      meta: "Signpost 72h"
    });
  }

  s5.eachRow((r, idx) => {
    if (idx > 1) r.alignment = { vertical: "top", horizontal: "right", wrapText: true };
  });

  // =========================================================================
  // Sheet 6: 06_دروس_المعايرة_الذاتية (v4.0 Deduplicated & Forecast-Synced)
  // =========================================================================
  const s6 = workbook.addWorksheet("06_دروس_المعايرة_الذاتية", {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 2 }]
  });
  s6.columns = [
    { header: "معرف الدرس", key: "lesson_id", width: 22 },
    { header: "تاريخ التسجيل (الرياض)", key: "created_at_ksa", width: 26 },
    { header: "معرف التوقع المرتبط", key: "forecast_id", width: 22 },
    { header: "نتيجة التوقع", key: "outcome", width: 18 },
    { header: "نمط التحيز أو الدقة المرصود", key: "bias_pattern", width: 48 },
    { header: "القاعدة الإلزامية للدورات القادمة", key: "rule_for_future_runs", width: 58 }
  ];

  // Guarantee Sheet 06 has 0 duplicate forecastIds and 100% synced verdicts with Sheet 04
  const ledgerVerdictById = new Map(
    (forecastsLedger || [])
      .filter((f) => f?.forecastId)
      .map((f) => [String(f.forecastId).trim(), String(f.status || "").toUpperCase()])
  );
  const rawLessons = Array.isArray(calibrationMemory?.lessons)
    ? calibrationMemory.lessons
    : Array.isArray(data.calibration_lessons)
      ? data.calibration_lessons
      : [];
  const dedupedLessonsByKey = new Map();
  for (const l of rawLessons) {
    if (!l) continue;
    const fcId = String(l.forecastId || "").trim();
    const key = fcId ? `fc:${fcId}` : `id:${l.lessonId || ""}`;
    const authoritativeOutcome =
      fcId && ledgerVerdictById.has(fcId)
        ? ledgerVerdictById.get(fcId)
        : String(l.outcome || "PARTIAL").toUpperCase();
    dedupedLessonsByKey.set(key, {
      ...l,
      outcome: authoritativeOutcome
    });
  }
  const lessons = [...dedupedLessonsByKey.values()];

  s6.mergeCells("A1:F1");
  const calBanner = s6.getCell("A1");
  calBanner.value = `سجل التعلم الذاتي والمعايرة المستمرة (v4.0) — دقة التوقعات: ${accPct}% (${brierText})  |  عدد الدروس النشطة: ${lessons.length}  |  متطابقة 100% مع ورقة 04`;
  calBanner.font = { name: "Arial", size: 12, bold: true, color: { argb: "FFFFFFFF" } };
  calBanner.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
  calBanner.alignment = { vertical: "middle", horizontal: "right" };
  s6.getRow(1).height = 28;

  const calHeader = s6.addRow({
    lesson_id: "معرف الدرس",
    created_at_ksa: "تاريخ التسجيل (الرياض)",
    forecast_id: "معرف التوقع المرتبط",
    outcome: "نتيجة التوقع",
    bias_pattern: "نمط التحيز أو الدقة المرصود",
    rule_for_future_runs: "القاعدة الإلزامية للدورات القادمة"
  });
  styleHeaderRow(calHeader);

  const lessonsNewest = [...lessons].reverse();
  for (const l of lessonsNewest) {
    const row = s6.addRow({
      lesson_id: safeExcelValue(l.lessonId || ""),
      created_at_ksa: safeExcelValue(l.createdAtKsa || ""),
      forecast_id: safeExcelValue(l.forecastId || "—"),
      outcome: FORECAST_STATUS_AR[l.outcome] || l.outcome || "—",
      bias_pattern: safeExcelValue(l.biasPattern || ""),
      rule_for_future_runs: safeExcelValue(l.ruleForFutureRuns || "")
    });
    row.alignment = { vertical: "top", horizontal: "right", wrapText: true };
    styleForecastStatusCell(row.getCell("outcome"), l.outcome);
  }
  s6.autoFilter = { from: "A2", to: "F2" };

  await workbook.xlsx.writeFile(outPath);
}

export async function generateReports({
  latestJsonPath = LATEST_JSON_PATH,
  reportsDir = REPORTS_DIR,
  archiveDir = ARCHIVE_DIR,
  dryRun = String(process.env.DRY_RUN || "").toLowerCase() === "true",
  skipPdf = process.env.SKIP_PDF === "true"
} = {}) {
  if (!existsSync(latestJsonPath)) {
    throw new Error(`Missing latest.json at ${latestJsonPath}. Run scripts/ingest.mjs first.`);
  }
  const data = JSON.parse(readFileSync(latestJsonPath, "utf8"));
  mkdirSync(reportsDir, { recursive: true });

  // Ensure cumulative archive is bootstrapped (skipped in dryRun so production archive stays untouched)
  const existingRuns = readRunsHistory(archiveDir);
  const currentRunId =
    data.run_snapshot?.runId ||
    data.meta?.run_id ||
    `run-${String(data.meta?.updated_at || new Date().toISOString()).replace(/[-:T]/g, "").slice(0, 12)}`;

  let archiveStats = null;
  if (!dryRun && !existingRuns.some((r) => r.runId === currentRunId)) {
    archiveStats = updateCumulativeArchive(data, { archiveDir });
  }

  const runsHistory = readRunsHistory(archiveDir);
  const eventsLedger = readEventsLedger(archiveDir);
  const forecastsLedger = readForecastsLedger(archiveDir);
  const memory = loadCumulativeMemory(archiveDir);
  const calibrationMemory = loadCalibrationMemory(archiveDir);

  const mapPngPath = join(reportsDir, "marsad-map.png");
  const briefPdfPath = join(reportsDir, "marsad-latest-brief.pdf");
  const cumulativeExcelPath = join(reportsDir, "marsad-cumulative-intel.xlsx");
  const legacyExcelPath = join(reportsDir, "marsad-latest-data.xlsx");

  // 1. 6-Tab Cumulative Excel Workbook (.xlsx) + local web mirror copy
  await generateExcelWorkbook(data, cumulativeExcelPath, {
    runsHistory,
    eventsLedger,
    forecastsLedger,
    memory,
    calibrationMemory
  });
  copyFileSync(cumulativeExcelPath, legacyExcelPath);
  console.log(
    `[Marsad Reports] Generated 6-tab Cumulative Excel -> ${cumulativeExcelPath} (${calibrationMemory.lessons.length} calibration lessons)`
  );

  // 2. High-readability Tactical Map PNG (1600x900) + optional secondary PDF via Playwright Chromium
  const playwright = resolveExternalModule(["playwright-core", "playwright"]);
  const executablePath = findChromeExecutable();
  const browser = await playwright.chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {})
  });

  try {
    const mapPage = await browser.newPage({
      viewport: { width: 1600, height: 900 },
      deviceScaleFactor: 1
    });
    await mapPage.setContent(buildMapHtml(data, { memory }), { waitUntil: "load", timeout: 25000 });
    await mapPage.evaluate(() => document.fonts?.ready).catch(() => {});
    await mapPage.waitForTimeout(350);
    await mapPage.screenshot({ path: mapPngPath, type: "png" });
    await mapPage.close();
    console.log(`[Marsad Reports] Generated Tactical Map PNG (1600x900) -> ${mapPngPath}`);

    if (!skipPdf) {
      const mapBase64 = readFileSync(mapPngPath).toString("base64");
      const pdfPage = await browser.newPage({ viewport: { width: 1200, height: 1600 } });
      await pdfPage.setContent(buildBriefPdfHtml(data, mapBase64), {
        waitUntil: "load",
        timeout: 25000
      });
      await pdfPage.evaluate(() => document.fonts?.ready).catch(() => {});
      await pdfPage.waitForTimeout(350);
      await pdfPage.pdf({
        path: briefPdfPath,
        format: "A4",
        printBackground: true,
        margin: { top: "12mm", right: "11mm", bottom: "12mm", left: "11mm" }
      });
      await pdfPage.close();
      console.log(`[Marsad Reports] Generated optional Executive RTL PDF -> ${briefPdfPath}`);
    } else {
      console.log("[Marsad Reports] Skipped optional PDF generation (SKIP_PDF=true).");
    }
  } finally {
    await browser.close();
  }

  return {
    mapPngPath,
    briefPdfPath: skipPdf ? null : briefPdfPath,
    cumulativeExcelPath,
    excelPath: legacyExcelPath,
    archiveStats: archiveStats || {
      runsCount: runsHistory.length,
      eventsLedgerCount: eventsLedger.length,
      forecastsCount: forecastsLedger.length,
      forecastAccuracyPct: memory.forecastAccuracyPct
    }
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  generateReports().catch((err) => {
    console.error("[Marsad Reports] Generation failed:", err);
    process.exitCode = 1;
  });
}
