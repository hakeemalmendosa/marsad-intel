import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");
const LATEST_JSON_PATH = join(ROOT_DIR, "site", "data", "latest.json");
const REPORTS_DIR = join(ROOT_DIR, "site", "reports");

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function safeExcelValue(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "number" || typeof val === "boolean") return val;
  const str = String(val);
  if (FORMULA_PREFIX_RE.test(str.trimStart())) {
    return `'${str}`;
  }
  return str;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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
  throw new Error(`Unable to resolve any of [${pkgNames.join(", ")}]. Install in /tmp/marsad-report-deps first.`);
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

function projectPoint(lat, lng, mapX, mapY, mapW, mapH) {
  const minLat = -58;
  const maxLat = 78;
  const x = mapX + ((lng + 180) / 360) * mapW;
  const clampedLat = Math.max(minLat, Math.min(maxLat, lat));
  const y = mapY + ((maxLat - clampedLat) / (maxLat - minLat)) * mapH;
  return [Number(x.toFixed(1)), Number(y.toFixed(1))];
}

function buildMapHtml(data) {
  const W = 1600;
  const H = 900;
  const mapX = 24;
  const mapY = 92;
  const mapW = 1156;
  const mapH = 740;

  const landPaths = WORLD_POLYGONS.map((ring) => {
    const pts = ring.map(([lng, lat]) => projectPoint(lat, lng, mapX, mapY, mapW, mapH));
    return `M ${pts.map(([x, y]) => `${x},${y}`).join(" L ")} Z`;
  }).join(" ");

  // Graticule grid
  const gridLines = [];
  for (let lng = -150; lng <= 150; lng += 30) {
    const [x] = projectPoint(0, lng, mapX, mapY, mapW, mapH);
    gridLines.push(`<line x1="${x}" y1="${mapY}" x2="${x}" y2="${mapY + mapH}" stroke="#1e2d45" stroke-width="0.7" stroke-dasharray="3 5" opacity="0.55"/>`);
  }
  for (let lat = -30; lat <= 60; lat += 30) {
    const [, y] = projectPoint(lat, 0, mapX, mapY, mapW, mapH);
    gridLines.push(`<line x1="${mapX}" y1="${y}" x2="${mapX + mapW}" y2="${y}" stroke="#1e2d45" stroke-width="0.7" stroke-dasharray="3 5" opacity="0.55"/>`);
  }

  // AI causal arcs
  const arcSvgs = (data.connections || []).map((c) => {
    const [x1, y1] = projectPoint(c.from_lat, c.from_lng, mapX, mapY, mapW, mapH);
    const [x2, y2] = projectPoint(c.to_lat, c.to_lng, mapX, mapY, mapW, mapH);
    const mx = (x1 + x2) / 2;
    const my = Math.min(y1, y2) - Math.min(95, Math.max(28, Math.hypot(x2 - x1, y2 - y1) * 0.22));
    return `<path d="M ${x1} ${y1} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${x2} ${y2}" fill="none" stroke="#06b6d4" stroke-width="2.2" stroke-dasharray="7 5" opacity="0.82"/>`;
  }).join("\n");

  // Strategic chokepoints
  const cpSvgs = (data.chokepoints || []).map((cp) => {
    const [x, y] = projectPoint(cp.lat, cp.lng, mapX, mapY, mapW, mapH);
    const elevated = cp.alert_level === "elevated";
    const stroke = elevated ? "#ef4444" : "#f59e0b";
    const fill = elevated ? "rgba(239,68,68,0.32)" : "rgba(245,158,11,0.24)";
    return `<g transform="translate(${x},${y})">
      <rect x="-6.5" y="-6.5" width="13" height="13" transform="rotate(45)" fill="${fill}" stroke="${stroke}" stroke-width="2"/>
    </g>`;
  }).join("\n");

  // Subtle markers for remaining events
  const events = data.events || [];
  const topHotspots = [...events]
    .sort((a, b) => (b.severity - a.severity) || (b.source_count - a.source_count))
    .slice(0, 10);
  const topIds = new Set(topHotspots.map((e) => e.id));

  const backgroundMarkers = events
    .filter((e) => !topIds.has(e.id))
    .map((e) => {
      const [x, y] = projectPoint(e.lat, e.lng, mapX, mapY, mapW, mapH);
      const color = e.severity >= 4 ? "#f59e0b" : e.severity === 3 ? "#06b6d4" : "#10b981";
      return `<circle cx="${x}" cy="${y}" r="4.2" fill="${color}" fill-opacity="0.72" stroke="#070b12" stroke-width="1.2"/>`;
    })
    .join("\n");

  // Numbered Top 10 Hotspots
  const hotspotMarkers = topHotspots
    .map((e, i) => {
      const [x, y] = projectPoint(e.lat, e.lng, mapX, mapY, mapW, mapH);
      const color = e.severity >= 5 ? "#ef4444" : e.severity === 4 ? "#f59e0b" : "#06b6d4";
      return `<g transform="translate(${x},${y})">
        <circle r="19" fill="${color}" fill-opacity="0.14" stroke="${color}" stroke-opacity="0.48" stroke-width="1.4"/>
        <circle r="11" fill="${color}" stroke="#070b12" stroke-width="2"/>
        <text y="4" text-anchor="middle" fill="#ffffff" font-family="JetBrains Mono, monospace" font-size="11" font-weight="700">${i + 1}</text>
      </g>`;
    })
    .join("\n");

  const tension = data.tension_index ?? 50;
  const tensionColor = tension >= 80 ? "#ef4444" : tension >= 65 ? "#f59e0b" : "#06b6d4";
  const deltaStr = data.tension_delta > 0 ? `+${data.tension_delta}` : `${data.tension_delta || 0}`;
  const utcStamp = new Date(data.meta.updated_at).toISOString().replace("T", " ").slice(0, 16) + " UTC";

  const sidebarItems = topHotspots
    .map((e, i) => {
      const sevCls = e.severity >= 5 ? "#ef4444" : e.severity === 4 ? "#f59e0b" : "#06b6d4";
      return `
        <div class="hs-row">
          <div class="hs-num" style="background:${sevCls};">${i + 1}</div>
          <div class="hs-content">
            <div class="hs-meta">
              <span class="hs-loc">${escapeHtml(e.location_ar)}</span>
              <span class="hs-sev" style="color:${sevCls};">S${e.severity} • ${e.source_count || 1} مصادر</span>
            </div>
            <div class="hs-title">${escapeHtml(e.title_ar)}</div>
          </div>
        </div>
      `;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@500;600;700&family=JetBrains+Mono:wght@600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: ${W}px; height: ${H}px; overflow: hidden;
      background: #060a12; color: #eef4fb;
      font-family: "IBM Plex Sans Arabic", "DejaVu Sans", sans-serif;
      position: relative;
    }
    .header {
      position: absolute; top: 0; left: 0; right: 0; height: 74px;
      background: linear-gradient(90deg, #0b1322 0%, #0e192d 100%);
      border-bottom: 1px solid rgba(6, 182, 212, 0.3);
      display: flex; align-items: center; justify-content: space-between;
      padding: 0 28px;
    }
    .brand { display: flex; align-items: center; gap: 14px; }
    .brand-dot {
      width: 16px; height: 16px; border-radius: 50%; background: #06b6d4;
      box-shadow: 0 0 18px #06b6d4;
    }
    .brand h1 { font-size: 24px; font-weight: 700; }
    .brand span { color: #06b6d4; font-family: "JetBrains Mono", monospace; font-size: 14px; letter-spacing: 0.08em; }
    .hud { display: flex; align-items: center; gap: 14px; }
    .pill {
      padding: 7px 14px; border-radius: 999px; font-size: 14px; font-weight: 700;
      background: #111c2e; border: 1px solid rgba(148,163,184,0.28);
    }
    .tension-pill {
      border-color: ${tensionColor}; color: ${tensionColor};
      background: rgba(239, 68, 68, 0.12);
    }
    .mono { font-family: "JetBrains Mono", monospace; }
    .map-svg { position: absolute; top: 0; left: 0; }
    .sidebar {
      position: absolute; top: 92px; right: 24px; width: 376px; height: 740px;
      background: rgba(13, 21, 35, 0.94); border: 1px solid rgba(6,182,212,0.25);
      border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 8px;
    }
    .sidebar-title {
      font-size: 15px; font-weight: 700; color: #06b6d4;
      padding-bottom: 8px; border-bottom: 1px solid rgba(148,163,184,0.18);
      display: flex; justify-content: space-between; align-items: center;
    }
    .hs-row {
      display: flex; align-items: flex-start; gap: 10px;
      padding: 7px 9px; border-radius: 8px; background: rgba(20, 31, 50, 0.85);
      border: 1px solid rgba(148,163,184,0.12);
    }
    .hs-num {
      width: 22px; height: 22px; border-radius: 50%; flex-shrink: 0;
      display: flex; align-items: center; justify-content: center;
      font-family: "JetBrains Mono", monospace; font-size: 12px; font-weight: 700; color: #fff;
      margin-top: 2px;
    }
    .hs-content { flex: 1; min-width: 0; }
    .hs-meta { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 2px; }
    .hs-loc { color: #9fb0c8; font-weight: 600; }
    .hs-sev { font-family: "JetBrains Mono", monospace; font-weight: 700; }
    .hs-title {
      font-size: 12.2px; font-weight: 600; color: #eef4fb; line-height: 1.35;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
    }
    .footer-bar {
      position: absolute; bottom: 0; left: 0; right: 0; height: 52px;
      background: #0a111e; border-top: 1px solid rgba(148,163,184,0.16);
      display: flex; align-items: center; justify-content: space-between; padding: 0 28px;
      font-size: 13px; color: #9fb0c8;
    }
    .legend { display: flex; align-items: center; gap: 18px; }
    .lg-item { display: inline-flex; align-items: center; gap: 7px; }
    .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
    .diamond { width: 10px; height: 10px; transform: rotate(45deg); border: 2px solid #f59e0b; display: inline-block; }
    .dash { width: 22px; height: 0; border-top: 2.5px dashed #06b6d4; display: inline-block; }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <span class="brand-dot"></span>
      <h1>مرصد — خريطة الموقف العالمي والأسواق</h1>
      <span>MARSAD INTEL v2.0</span>
    </div>
    <div class="hud">
      <span class="pill tension-pill">مؤشر التوتر: <span class="mono">${tension}/100</span> (${deltaStr}) • ${escapeHtml(data.tension_level_ar || "")}</span>
      <span class="pill mono">${escapeHtml(utcStamp)}</span>
    </div>
  </div>

  <svg class="map-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      <radialGradient id="oceanGlow" cx="42%" cy="48%" r="55%">
        <stop offset="0%" stop-color="#0f1d33"/>
        <stop offset="100%" stop-color="#060a12"/>
      </radialGradient>
    </defs>
    <rect x="${mapX}" y="${mapY}" width="${mapW}" height="${mapH}" rx="14" fill="url(#oceanGlow)" stroke="#1e2d45" stroke-width="1.5"/>
    ${gridLines.join("\n")}
    <path d="${landPaths}" fill="#1b2638" stroke="#334766" stroke-width="1.15" stroke-linejoin="round"/>
    ${arcSvgs}
    ${cpSvgs}
    ${backgroundMarkers}
    ${hotspotMarkers}
  </svg>

  <aside class="sidebar">
    <div class="sidebar-title">
      <span>أبرز 10 بؤر ساخنة مرقمة</span>
      <span class="mono">${data.meta.events_count} حدث نشط</span>
    </div>
    ${sidebarItems}
  </aside>

  <div class="footer-bar">
    <div class="legend">
      <span class="lg-item"><i class="dot" style="background:#ef4444;"></i> حرج (S5)</span>
      <span class="lg-item"><i class="dot" style="background:#f59e0b;"></i> مرتفع (S4)</span>
      <span class="lg-item"><i class="dot" style="background:#06b6d4;"></i> متوسط (S3)</span>
      <span class="lg-item"><i class="diamond"></i> ممر استراتيجي</span>
      <span class="lg-item"><i class="dash"></i> روابط سببية (AI)</span>
    </div>
    <div class="mono">https://marsad-intel.pages.dev • ${data.meta.rss_healthy}/${data.meta.rss_total} RSS • ${data.meta.think_tanks_healthy}/${data.meta.think_tanks_total} Think Tanks</div>
  </div>
</body>
</html>`;
}

function buildBriefPdfHtml(data, mapBase64) {
  const tension = data.tension_index ?? 50;
  const deltaSign = data.tension_delta > 0 ? `+${data.tension_delta}` : `${data.tension_delta || 0}`;
  const utcStamp = new Date(data.meta.updated_at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const modelLabel = data.telemetry?.aiMode === "gemini_live"
    ? `${data.telemetry.activeDeepModel} / ${data.telemetry.activeFastModel}`
    : "الوضع المحلي الذكي (Heuristic Fallback)";

  const lensConfigs = [
    { key: "economic", accent: "#059669", bg: "#ecfdf5", label: "الزاوية الاقتصادية" },
    { key: "military_strategic", accent: "#dc2626", bg: "#fef2f2", label: "الزاوية العسكرية والاستراتيجية" },
    { key: "social", accent: "#d97706", bg: "#fffbeb", label: "الزاوية الاجتماعية والإنسانية" },
    { key: "diplomatic_political", accent: "#0284c7", bg: "#f0f9ff", label: "الزاوية الدبلوماسية والسياسية" }
  ];

  const lensesHtml = lensConfigs
    .map((cfg) => {
      const l = data.four_lenses?.[cfg.key] || {};
      const signals = (l.signals_ar || [])
        .map((s) => `<li>${escapeHtml(s)}</li>`)
        .join("");
      return `
        <div class="lens-card" style="border-top: 3px solid ${cfg.accent}; background: ${cfg.bg};">
          <div class="lens-head">
            <strong style="color:${cfg.accent};">${escapeHtml(cfg.label)}</strong>
            <span class="risk-tag" style="color:${cfg.accent}; border-color:${cfg.accent};">${escapeHtml(l.risk_level || "elevated")}</span>
          </div>
          <div class="lens-headline">${escapeHtml(l.headline_ar || "")}</div>
          <p class="lens-body">${escapeHtml(l.analysis_ar || "")}</p>
          ${signals ? `<ul class="lens-signals">${signals}</ul>` : ""}
        </div>
      `;
    })
    .join("");

  const cal = data.calibration_review || {};
  const hypothesesHtml = (cal.open_hypotheses || [])
    .map((h) => `
      <div class="hyp-row">
        <span>${escapeHtml(h.ar)}</span>
        <strong class="mono hyp-conf">${Number(h.confidence) || 70}%</strong>
      </div>
    `)
    .join("");

  const dirLabels = { up: "↑ صعود", down: "↓ تراجع", volatile: "⚡ تقلب", neutral: "— مستقر" };
  const macroHtml = (data.macro_matrix || [])
    .map((m) => `
      <div class="macro-box">
        <div class="macro-top">
          <strong>${escapeHtml(m.name_ar)}</strong>
          <span class="macro-dir dir-${escapeHtml(m.direction)}">${escapeHtml(dirLabels[m.direction] || m.direction)}</span>
        </div>
        <p>${escapeHtml(m.rationale_ar)}</p>
      </div>
    `)
    .join("");

  const thinkTankHtml = (data.think_tank_insights || [])
    .slice(0, 8)
    .map((tt) => `
      <div class="tt-row">
        <div class="tt-meta">
          <strong>${escapeHtml(tt.center_ar)}</strong>
          <span class="tt-bias">${tt.region_bias === "arabic_mena" ? "عربي / إقليمي" : "غربي / دولي"}</span>
        </div>
        <div class="tt-title"><a href="${escapeHtml(tt.url)}">${escapeHtml(tt.title_en)}</a></div>
        <p class="tt-take">${escapeHtml(tt.takeaway_ar)}</p>
      </div>
    `)
    .join("");

  const top15Rows = [...(data.events || [])]
    .sort((a, b) => (b.severity - a.severity) || (b.source_count - a.source_count))
    .slice(0, 15)
    .map((e, i) => `
      <tr>
        <td class="mono">${i + 1}</td>
        <td><span class="sev-badge sev-${e.severity}">S${e.severity}</span></td>
        <td>${escapeHtml(e.location_ar)}</td>
        <td>
          <strong>${escapeHtml(e.title_ar)}</strong>
          <div class="ev-sub">${escapeHtml(e.summary_ar)}</div>
        </td>
        <td class="mono">${e.source_count || 1}</td>
        <td><a href="${escapeHtml(e.sources?.[0]?.url || "#")}">${escapeHtml(e.sources?.[0]?.source_ar || "المصدر")}</a></td>
      </tr>
    `)
    .join("");

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&display=swap" rel="stylesheet">
  <style>
    @page { size: A4; margin: 14mm 13mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0; color: #0f172a; background: #ffffff;
      font-family: "IBM Plex Sans Arabic", "DejaVu Sans", sans-serif;
      font-size: 11px; line-height: 1.55;
    }
    .mono { font-family: "JetBrains Mono", monospace; }
    .cover-header {
      background: linear-gradient(135deg, #070d18 0%, #0f1d34 100%);
      color: #f8fafc; padding: 13px 18px; border-radius: 10px;
      border-bottom: 3px solid #06b6d4; margin-bottom: 10px;
    }
    .cover-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .cover-title h1 { margin: 0; font-size: 18px; font-weight: 700; }
    .cover-title p { margin: 2px 0 0; font-size: 10px; color: #94a3b8; }
    .tension-box {
      background: rgba(239,68,68,0.16); border: 1.5px solid #ef4444;
      border-radius: 8px; padding: 5px 12px; text-align: center;
    }
    .tension-num { font-size: 17px; font-weight: 700; color: #f87171; }
    .tension-lbl { font-size: 9.5px; color: #fca5a5; }
    .cover-meta {
      display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; padding-top: 7px;
      border-top: 1px solid rgba(148,163,184,0.22); font-size: 9.5px; color: #cbd5e1;
    }
    .map-frame {
      border: 1px solid #cbd5e1; border-radius: 9px; overflow: hidden; margin-bottom: 10px;
      background: #060a12; max-height: 300px; display: flex; align-items: center; justify-content: center;
    }
    .map-frame img { width: 100%; max-height: 300px; object-fit: contain; display: block; }
    .section-title {
      font-size: 12px; font-weight: 700; color: #0f172a;
      border-inline-start: 4px solid #0284c7; padding-inline-start: 8px;
      margin: 9px 0 6px; page-break-after: avoid;
    }
    .hero-box {
      background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px;
      padding: 8px 12px; font-size: 10.5px; line-height: 1.55; margin-bottom: 8px;
    }
    .lenses-grid {
      display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 8px;
    }
    .lens-card {
      border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px;
      page-break-inside: avoid;
    }
    .lens-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 3px; font-size: 10.5px; }
    .risk-tag {
      font-family: "JetBrains Mono", monospace; font-size: 8.5px; text-transform: uppercase;
      border: 1px solid; border-radius: 999px; padding: 1px 6px;
    }
    .lens-headline { font-weight: 700; font-size: 10.2px; margin-bottom: 3px; color: #0f172a; }
    .lens-body { margin: 0 0 4px; font-size: 9.4px; color: #334155; line-height: 1.45; }
    .lens-signals { margin: 0; padding-inline-start: 14px; font-size: 8.9px; color: #475569; line-height: 1.38; }
    .cal-box {
      background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 8px;
      padding: 10px 12px; page-break-inside: avoid; margin-bottom: 12px;
    }
    .hyp-row {
      display: flex; justify-content: space-between; gap: 10px; padding: 4px 0;
      border-top: 1px dashed #cbd5e1; font-size: 10.2px;
    }
    .hyp-conf { color: #0284c7; white-space: nowrap; }
    .macro-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 7px; margin-bottom: 12px; }
    .macro-box {
      border: 1px solid #cbd5e1; border-radius: 7px; padding: 8px; background: #ffffff;
      page-break-inside: avoid;
    }
    .macro-top { display: flex; flex-direction: column; gap: 2px; margin-bottom: 4px; font-size: 10px; }
    .macro-dir { font-weight: 700; font-size: 9.5px; }
    .dir-up { color: #059669; } .dir-down { color: #dc2626; } .dir-volatile { color: #d97706; } .dir-neutral { color: #64748b; }
    .macro-box p { margin: 0; font-size: 9.2px; color: #475569; line-height: 1.4; }
    .tt-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; }
    .tt-row {
      border: 1px solid #e2e8f0; border-radius: 7px; padding: 8px 10px; background: #f8fafc;
      page-break-inside: avoid;
    }
    .tt-meta { display: flex; justify-content: space-between; font-size: 9.8px; color: #0284c7; margin-bottom: 3px; }
    .tt-bias { background: #e0f2fe; color: #0369a1; padding: 0 6px; border-radius: 4px; font-size: 9px; }
    .tt-title { font-weight: 700; font-size: 10px; margin-bottom: 3px; }
    .tt-title a { color: #0f172a; text-decoration: none; }
    .tt-take { margin: 0; font-size: 9.5px; color: #475569; }
    .events-table { width: 100%; border-collapse: collapse; font-size: 9.6px; }
    .events-table th, .events-table td {
      border: 1px solid #e2e8f0; padding: 6px 7px; text-align: right; vertical-align: top;
    }
    .events-table th { background: #0f172a; color: #ffffff; font-weight: 600; }
    .events-table tr:nth-child(even) { background: #f8fafc; }
    .ev-sub { font-size: 8.8px; color: #475569; margin-top: 2px; }
    .sev-badge {
      display: inline-block; padding: 1px 6px; border-radius: 4px; color: #fff;
      font-family: "JetBrains Mono", monospace; font-weight: 700; font-size: 9px;
    }
    .sev-5 { background: #dc2626; } .sev-4 { background: #d97706; } .sev-3 { background: #0284c7; } .sev-2, .sev-1 { background: #059669; }
    .page-break { page-break-before: always; }
    .pdf-footer {
      margin-top: 14px; padding-top: 8px; border-top: 1px solid #cbd5e1;
      font-size: 9px; color: #64748b; display: flex; justify-content: space-between;
    }
  </style>
</head>
<body>
  <header class="cover-header">
    <div class="cover-top">
      <div class="cover-title">
        <h1>مرصد | التقرير الاستخباراتي التنفيذي لغرفة العمليات</h1>
        <p>Marsad Intel v2.0 — Executive Global Geopolitical, Energy &amp; Markets Brief</p>
      </div>
      <div class="tension-box">
        <div class="tension-num mono">${tension}/100 (${deltaSign})</div>
        <div class="tension-lbl">${escapeHtml(data.tension_level_ar || "")}</div>
      </div>
    </div>
    <div class="cover-meta">
      <span>التحديث: <strong class="mono">${escapeHtml(utcStamp)}</strong></span>
      <span>المحرك التحليلي: <strong>${escapeHtml(modelLabel)}</strong></span>
      <span>المصادر الإخبارية: <strong>${data.meta.rss_healthy}/${data.meta.rss_total}</strong></span>
      <span>مراكز الأبحاث: <strong>${data.meta.think_tanks_healthy}/${data.meta.think_tanks_total}</strong></span>
      <span>الأحداث عالية الإشارة: <strong>${data.meta.events_count}</strong></span>
    </div>
  </header>

  <div class="map-frame">
    <img src="data:image/png;base64,${mapBase64}" alt="Marsad Intel Geopolitical Map">
  </div>

  <h2 class="section-title">التحليل العام (Overall Executive Synthesis)</h2>
  <div class="hero-box">${escapeHtml(data.overall_synthesis?.ar || "")}</div>

  <h2 class="section-title">تحليل الزوايا الأربع (4-Lens Strategic Matrix)</h2>
  <div class="lenses-grid">${lensesHtml}</div>

  <div class="page-break"></div>

  <h2 class="section-title">تطور المشهد ومعايرة التوقعات السابقة (Self-Calibration Review)</h2>
  <div class="cal-box">
    <p style="margin:0 0 8px;">${escapeHtml(cal.summary_ar || "")}</p>
    ${hypothesesHtml}
  </div>

  <h2 class="section-title">مصفوفة أثر الخليج والأسواق العالمية (Macro &amp; Gulf Impact Matrix)</h2>
  <div class="macro-grid">${macroHtml}</div>

  <h2 class="section-title">خلاصة مراكز الأبحاث الغربية والعربية (Think-Tank Consensus Digest)</h2>
  <div class="tt-grid">${thinkTankHtml}</div>

  <div class="page-break"></div>

  <h2 class="section-title">أبرز 15 حدثاً حرجاً ومصادرها (Top 15 Critical Events)</h2>
  <table class="events-table">
    <thead>
      <tr>
        <th>#</th>
        <th>الشدة</th>
        <th>الموقع</th>
        <th>الحدث والملخص التنفيذي</th>
        <th>المصادر</th>
        <th>الناشر الرئيسي</th>
      </tr>
    </thead>
    <tbody>${top15Rows}</tbody>
  </table>

  <div class="pdf-footer">
    <span>مرصد (Marsad Intel) — لأغراض المتابعة المعلوماتية فقط وليس نصيحة مالية أو استثمارية.</span>
    <span class="mono">https://marsad-intel.pages.dev</span>
  </div>
</body>
</html>`;
}

async function generateExcelWorkbook(data, outPath) {
  const ExcelJS = resolveExternalModule(["exceljs"]);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Marsad Intel (مرصد)";
  workbook.created = new Date(data.meta.updated_at);

  const headerStyle = (row) => {
    row.font = { name: "Arial", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
    row.alignment = { vertical: "middle", horizontal: "right", wrapText: true };
    row.height = 24;
  };

  // Sheet 1: التقرير التنفيذي
  const s1 = workbook.addWorksheet("التقرير التنفيذي", { views: [{ rightToLeft: true }] });
  s1.columns = [
    { header: "البند", key: "k", width: 28 },
    { header: "التحليل العربي", key: "ar", width: 62 },
    { header: "English Analysis", key: "en", width: 58 },
    { header: "التقييم / المؤشر", key: "meta", width: 22 }
  ];
  headerStyle(s1.getRow(1));

  s1.addRow({
    k: "مؤشر التوتر العالمي والخليجي",
    ar: safeExcelValue(data.tension_level_ar),
    en: safeExcelValue(data.tension_level_en),
    meta: `${data.tension_index}/100 (Δ ${data.tension_delta >= 0 ? `+${data.tension_delta}` : data.tension_delta})`
  });
  s1.addRow({
    k: "آخر تحديث (UTC)",
    ar: safeExcelValue(data.meta.updated_at),
    en: safeExcelValue(`Sources: ${data.meta.sources_healthy}/${data.meta.sources_total} | Events: ${data.meta.events_count}`),
    meta: safeExcelValue(data.telemetry?.activeDeepModel || "heuristic")
  });
  s1.addRow({
    k: "التحليل العام",
    ar: safeExcelValue(data.overall_synthesis?.ar),
    en: safeExcelValue(data.overall_synthesis?.en),
    meta: "Overall Synthesis"
  });

  for (const key of ["economic", "military_strategic", "social", "diplomatic_political"]) {
    const l = data.four_lenses?.[key];
    if (!l) continue;
    s1.addRow({
      k: safeExcelValue(l.title_ar),
      ar: safeExcelValue(`${l.headline_ar} — ${l.analysis_ar}`),
      en: safeExcelValue(`${l.headline_en} — ${l.analysis_en}`),
      meta: safeExcelValue(l.risk_level)
    });
  }

  s1.addRow({
    k: "تطور المشهد والمعايرة",
    ar: safeExcelValue(data.calibration_review?.summary_ar),
    en: safeExcelValue(data.calibration_review?.summary_en),
    meta: `Cycles: ${data.telemetry?.memoryCycles || 1}`
  });

  for (const h of data.calibration_review?.open_hypotheses || []) {
    s1.addRow({
      k: "فرضية مراقبة مفتوحة",
      ar: safeExcelValue(h.ar),
      en: safeExcelValue(h.en),
      meta: `${h.confidence}%`
    });
  }
  s1.eachRow((r, idx) => {
    if (idx > 1) r.alignment = { vertical: "top", horizontal: "right", wrapText: true };
  });

  // Sheet 2: الأحداث الحية
  const s2 = workbook.addWorksheet("الأحداث الحية", { views: [{ rightToLeft: true }] });
  s2.columns = [
    { header: "المعرف", key: "id", width: 10 },
    { header: "التوقيت UTC", key: "ts", width: 20 },
    { header: "الشدة", key: "sev", width: 8 },
    { header: "التصنيف", key: "cat", width: 14 },
    { header: "الإقليم", key: "reg", width: 12 },
    { header: "الموقع (عربي)", key: "loc_ar", width: 18 },
    { header: "Location (EN)", key: "loc_en", width: 18 },
    { header: "العنوان (عربي)", key: "title_ar", width: 42 },
    { header: "Headline (EN)", key: "title_en", width: 42 },
    { header: "مقارنة الزوايا", key: "framing", width: 44 },
    { header: "عدد المصادر", key: "cnt", width: 12 },
    { header: "الرابط الأصلي", key: "url", width: 40 }
  ];
  headerStyle(s2.getRow(1));

  for (const e of data.events || []) {
    s2.addRow({
      id: safeExcelValue(e.id),
      ts: safeExcelValue(e.published_at),
      sev: Number(e.severity) || 1,
      cat: safeExcelValue(e.category),
      reg: safeExcelValue(e.region),
      loc_ar: safeExcelValue(e.location_ar),
      loc_en: safeExcelValue(e.location_en),
      title_ar: safeExcelValue(e.title_ar),
      title_en: safeExcelValue(e.title_en),
      framing: safeExcelValue(e.framing?.consensus_ar || ""),
      cnt: Number(e.source_count) || 1,
      url: safeExcelValue(e.sources?.[0]?.url || "")
    });
  }

  // Sheet 3: مراكز الأبحاث
  const s3 = workbook.addWorksheet("مراكز الأبحاث", { views: [{ rightToLeft: true }] });
  s3.columns = [
    { header: "المركز البحثي", key: "center_ar", width: 32 },
    { header: "Think Tank (EN)", key: "center_en", width: 28 },
    { header: "التوجه الإقليمي", key: "bias", width: 16 },
    { header: "التاريخ", key: "date", width: 20 },
    { header: "العنوان", key: "title", width: 46 },
    { header: "الخلاصة التحليلية", key: "takeaway", width: 52 },
    { header: "الرابط", key: "url", width: 42 }
  ];
  headerStyle(s3.getRow(1));

  for (const tt of data.think_tank_insights || []) {
    s3.addRow({
      center_ar: safeExcelValue(tt.center_ar),
      center_en: safeExcelValue(tt.center_en),
      bias: tt.region_bias === "arabic_mena" ? "عربي / إقليمي" : "غربي / دولي",
      date: safeExcelValue(tt.published_at),
      title: safeExcelValue(tt.title_en),
      takeaway: safeExcelValue(tt.takeaway_ar),
      url: safeExcelValue(tt.url)
    });
  }

  // Sheet 4: أثر الأسواق والروابط
  const s4 = workbook.addWorksheet("أثر الأسواق والروابط", { views: [{ rightToLeft: true }] });
  s4.columns = [
    { header: "النوع", key: "type", width: 18 },
    { header: "القطاع / المسار", key: "name", width: 30 },
    { header: "الاتجاه / العنوان", key: "dir", width: 28 },
    { header: "التبرير العربي", key: "ar", width: 54 },
    { header: "English Rationale", key: "en", width: 54 }
  ];
  headerStyle(s4.getRow(1));

  for (const m of data.macro_matrix || []) {
    s4.addRow({
      type: "مصفوفة الأسواق",
      name: safeExcelValue(`${m.name_ar} (${m.name_en})`),
      dir: safeExcelValue(m.direction),
      ar: safeExcelValue(m.rationale_ar),
      en: safeExcelValue(m.rationale_en)
    });
  }
  for (const c of data.connections || []) {
    s4.addRow({
      type: "رابط سببي (AI)",
      name: safeExcelValue(`${c.from_location_ar} ⇄ ${c.to_location_ar}`),
      dir: safeExcelValue(c.label_ar),
      ar: safeExcelValue(c.rationale_ar),
      en: safeExcelValue(c.rationale_en)
    });
  }

  await workbook.xlsx.writeFile(outPath);
}

export async function generateReports({
  latestJsonPath = LATEST_JSON_PATH,
  reportsDir = REPORTS_DIR
} = {}) {
  if (!existsSync(latestJsonPath)) {
    throw new Error(`Missing latest.json at ${latestJsonPath}. Run scripts/ingest.mjs first.`);
  }
  const data = JSON.parse(readFileSync(latestJsonPath, "utf8"));
  mkdirSync(reportsDir, { recursive: true });

  const mapPngPath = join(reportsDir, "marsad-map.png");
  const briefPdfPath = join(reportsDir, "marsad-latest-brief.pdf");
  const excelPath = join(reportsDir, "marsad-latest-data.xlsx");

  // 1. Excel Workbook (.xlsx)
  await generateExcelWorkbook(data, excelPath);
  console.log(`[Marsad Reports] Generated Excel workbook -> ${excelPath}`);

  // 2. Map PNG (1600x900) + Executive Arabic RTL PDF via Playwright Chromium
  const playwright = resolveExternalModule(["playwright-core", "playwright"]);
  const executablePath = findChromeExecutable();
  const browser = await playwright.chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {})
  });

  try {
    // Map PNG
    const mapPage = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    await mapPage.setContent(buildMapHtml(data), { waitUntil: "load", timeout: 25000 });
    await mapPage.evaluate(() => document.fonts?.ready).catch(() => {});
    await mapPage.waitForTimeout(350);
    await mapPage.screenshot({ path: mapPngPath, type: "png" });
    await mapPage.close();
    console.log(`[Marsad Reports] Generated Map PNG (1600x900) -> ${mapPngPath}`);

    // PDF Executive Brief
    const mapBase64 = readFileSync(mapPngPath).toString("base64");
    const pdfPage = await browser.newPage({ viewport: { width: 1200, height: 1600 } });
    await pdfPage.setContent(buildBriefPdfHtml(data, mapBase64), { waitUntil: "load", timeout: 25000 });
    await pdfPage.evaluate(() => document.fonts?.ready).catch(() => {});
    await pdfPage.waitForTimeout(350);
    await pdfPage.pdf({
      path: briefPdfPath,
      format: "A4",
      printBackground: true,
      margin: { top: "12mm", right: "11mm", bottom: "12mm", left: "11mm" }
    });
    await pdfPage.close();
    console.log(`[Marsad Reports] Generated Executive RTL PDF -> ${briefPdfPath}`);
  } finally {
    await browser.close();
  }

  return { mapPngPath, briefPdfPath, excelPath };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  generateReports().catch((err) => {
    console.error("[Marsad Reports] Generation failed:", err);
    process.exitCode = 1;
  });
}
