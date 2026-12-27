import {
  DICT,
  CATEGORY_LABELS,
  BIAS_LABELS,
  DIRECTION_META,
  LENS_STYLE_META,
  formatRelativeAge,
  formatModelBadge,
  formatKsaClientTime,
  formatKsaClientShort,
  getEventTier,
  getCorroborationCount
} from "./i18n.js";
import { downloadFilteredCsv, downloadFilteredJson } from "./export.js";
import { SituationMap } from "./map.js";

const state = {
  lang: "ar",
  theme: "dark",
  data: null,
  dossiers: [],
  runsHistory: [],
  calibrationMemory: null,
  filteredEvents: [],
  selectedEventId: null,
  sidebarTab: "events",
  thinkTankBias: "all",
  filters: {
    lens: "all",
    region: "all",
    hours: 48,
    minSeverity: 1,
    query: ""
  },
  layers: {
    links: true,
    chokepoints: true
  },
  mobileView: "map"
};

const el = {
  html: document.documentElement,
  tensionBadge: document.getElementById("tensionBadge"),
  tensionBadgeText: document.getElementById("tensionBadgeText"),
  runModeBadge: document.getElementById("runModeBadge"),
  runModeBadgeText: document.getElementById("runModeBadgeText"),
  liveAgeText: document.getElementById("liveAgeText"),
  liveAgeBadge: document.getElementById("liveAgeBadge"),
  modelBadge: document.getElementById("modelBadge"),
  modelBadgeText: document.getElementById("modelBadgeText"),
  feedHealthBtn: document.getElementById("feedHealthBtn"),
  feedHealthDot: document.getElementById("feedHealthDot"),
  feedHealthText: document.getElementById("feedHealthText"),
  openBriefBtn: document.getElementById("openBriefBtn"),
  reportsDropdown: document.getElementById("reportsDropdown"),
  reportsMenuBtn: document.getElementById("reportsMenuBtn"),
  reportsMenu: document.getElementById("reportsMenu"),
  exportCsvBtn: document.getElementById("exportCsvBtn"),
  exportJsonBtn: document.getElementById("exportJsonBtn"),
  langToggleBtn: document.getElementById("langToggleBtn"),
  themeToggleBtn: document.getElementById("themeToggleBtn"),
  themeIcon: document.getElementById("themeIcon"),
  hardSignalsBar: document.getElementById("hardSignalsBar"),
  hardSignalsChips: document.getElementById("hardSignalsChips"),
  macroTicker: document.getElementById("macroTicker"),
  tickerSectors: document.getElementById("tickerSectors"),
  tickerBriefPreview: document.getElementById("tickerBriefPreview"),
  tickerBriefText: document.getElementById("tickerBriefText"),
  tickerToggleBtn: document.getElementById("tickerToggleBtn"),
  tickerToggleIcon: document.getElementById("tickerToggleIcon"),
  workspace: document.getElementById("workspace"),
  sidebarTablist: document.getElementById("sidebarTablist"),
  sidebarTabEvents: document.getElementById("sidebarTabEvents"),
  sidebarTabDossiers: document.getElementById("sidebarTabDossiers"),
  sidebarTabThinkTanks: document.getElementById("sidebarTabThinkTanks"),
  eventsTabCount: document.getElementById("eventsTabCount"),
  dossiersTabCount: document.getElementById("dossiersTabCount"),
  thinkTanksTabCount: document.getElementById("thinkTanksTabCount"),
  cumulativeTrendPanel: document.getElementById("cumulativeTrendPanel"),
  trendRunsCount: document.getElementById("trendRunsCount"),
  trendSparklineWrap: document.getElementById("trendSparklineWrap"),
  trendAvg7dGlobal: document.getElementById("trendAvg7dGlobal"),
  trendAvg7dGulf: document.getElementById("trendAvg7dGulf"),
  trendForecastAcc: document.getElementById("trendForecastAcc"),
  eventsPane: document.getElementById("eventsPane"),
  dossiersPane: document.getElementById("dossiersPane"),
  dossiersList: document.getElementById("dossiersList"),
  thinkTanksPane: document.getElementById("thinkTanksPane"),
  thinkTankFilters: document.getElementById("thinkTankFilters"),
  thinkTankList: document.getElementById("thinkTankList"),
  regionPills: document.getElementById("regionPills"),
  toggleLinksBtn: document.getElementById("toggleLinksBtn"),
  toggleChokepointsBtn: document.getElementById("toggleChokepointsBtn"),
  linksCount: document.getElementById("linksCount"),
  eventDrawer: document.getElementById("eventDrawer"),
  drawerMeta: document.getElementById("drawerMeta"),
  drawerBody: document.getElementById("drawerBody"),
  closeDrawerBtn: document.getElementById("closeDrawerBtn"),
  searchInput: document.getElementById("searchInput"),
  resultsCounter: document.getElementById("resultsCounter"),
  lensTabs: document.getElementById("lensTabs"),
  timeFilterGroup: document.getElementById("timeFilterGroup"),
  severityFilterGroup: document.getElementById("severityFilterGroup"),
  streamList: document.getElementById("streamList"),
  footerSyncUtc: document.getElementById("footerSyncUtc"),
  briefModal: document.getElementById("briefModal"),
  briefModalMeta: document.getElementById("briefModalMeta"),
  overallSynthesisCard: document.getElementById("overallSynthesisCard"),
  whatChangedSection: document.getElementById("whatChangedSection"),
  whatChangedCard: document.getElementById("whatChangedCard"),
  fourLensesGrid: document.getElementById("fourLensesGrid"),
  calibrationCard: document.getElementById("calibrationCard"),
  calibrationLessonsWrap: document.getElementById("calibrationLessonsWrap"),
  macroMatrixGrid: document.getElementById("macroMatrixGrid"),
  modalConnectionsGrid: document.getElementById("modalConnectionsGrid"),
  healthModal: document.getElementById("healthModal"),
  healthModalMeta: document.getElementById("healthModalMeta"),
  healthTableBody: document.getElementById("healthTableBody")
};

let mapEngine = null;

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeUrl(url) {
  return /^https?:\/\//i.test(url || "") ? url : "#";
}

function parseCsvRows(text) {
  const clean = String(text || "").replace(/^\uFEFF/, "");
  if (!clean.trim()) return [];
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === "\"") {
        if (clean[i + 1] === "\"") {
          field += "\"";
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === "\"") {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\r") {
      // ignore CR
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1)
    .filter((r) => r.some((cell) => String(cell || "").trim() !== ""))
    .map((r) => {
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = (r[idx] ?? "").trim();
      });
      return obj;
    });
}

function parseRunsHistoryCsv(csvText) {
  const rawRows = parseCsvRows(csvText);
  return rawRows
    .map((r) => {
      const globalTension = Number(r.global_tension ?? r.globalTension);
      const gulfTension = Number(r.gulf_tension ?? r.gulfTension ?? globalTension);
      const tensionDelta = Number(r.tension_delta ?? r.tensionDelta) || 0;
      if (!Number.isFinite(globalTension)) return null;
      return {
        runId: r.run_id || r.runId || "",
        timestampKsa: r.timestamp_ksa || r.timestampKsa || "",
        timestampUtc: r.timestamp_utc || r.timestampUtc || "",
        globalTension: Math.max(0, Math.min(100, globalTension)),
        gulfTension: Math.max(0, Math.min(100, Number.isFinite(gulfTension) ? gulfTension : globalTension)),
        tensionDelta
      };
    })
    .filter(Boolean);
}

function getGlobalTensionValue(data) {
  return Math.max(
    0,
    Math.min(
      100,
      Math.round(Number(data?.metrics?.global_score ?? data?.global_tension ?? data?.tension_index ?? data?.run_snapshot?.globalTension) || 50)
    )
  );
}

function getGulfTensionValue(data) {
  const raw =
    data?.metrics?.gulf_score ??
    data?.gulf_tension ??
    data?.run_snapshot?.gulfTension ??
    data?.tension_index ??
    50;
  return Math.max(0, Math.min(100, Math.round(Number(raw) || 50)));
}

function getForecastAccuracyValue(data) {
  const stats = data?.cumulative_summary?.forecastStats;
  if (stats && typeof stats === "object") {
    const graded = Math.max(0, Number(stats.v4Graded ?? stats.v4GradedCount ?? 0));
    if (graded < 5) {
      return state.lang === "ar" ? `${graded}/5 (بناء)` : `${graded}/5`;
    }
    if (Number.isFinite(Number(stats.v4AccuracyPct))) {
      return `${Math.round(Number(stats.v4AccuracyPct))}%`;
    }
  }
  const raw =
    data?.cumulative_summary?.forecastAccuracyPct ??
    data?.cumulative?.forecastAccuracyPct ??
    data?.calibration_review?.forecastAccuracyPct ??
    data?.meta?.forecast_accuracy_pct;
  if (raw !== null && raw !== undefined && Number.isFinite(Number(raw)) && Number(raw) > 0) {
    return `${Math.round(Number(raw))}%`;
  }
  return "--";
}

function getEventKsaShort(ev, lang) {
  if (lang === "ar" && ev.publishedTimeKsaShort) return ev.publishedTimeKsaShort;
  return formatKsaClientShort(ev.publishedAtUtc || ev.published_at, lang);
}

function getEventKsaFull(ev, lang) {
  if (lang === "ar" && ev.publishedAtKsa) return ev.publishedAtKsa;
  return formatKsaClientTime(ev.publishedAtUtc || ev.published_at, lang);
}

function applyLanguage() {
  const t = DICT[state.lang];
  el.html.lang = state.lang;
  el.html.dir = state.lang === "ar" ? "rtl" : "ltr";
  el.langToggleBtn.textContent = state.lang === "ar" ? "EN" : "عربي";

  document.querySelectorAll("[data-i18n]").forEach((node) => {
    const key = node.getAttribute("data-i18n");
    if (typeof t[key] === "string") {
      node.textContent = t[key];
    }
  });

  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
    const key = node.getAttribute("data-i18n-placeholder");
    if (typeof t[key] === "string") {
      node.setAttribute("placeholder", t[key]);
    }
  });

  document.title = t.pageTitle;
  renderAll();
}

function applyTheme() {
  el.html.setAttribute("data-theme", state.theme);
  el.themeIcon.textContent = state.theme === "dark" ? "☀" : "☾";
  if (mapEngine) {
    mapEngine.setTheme(state.theme);
  }
}

function applyFilters() {
  const all = state.data?.events || [];
  const now = Date.now();
  const windowMs = state.filters.hours * 3600 * 1000;
  const q = state.filters.query.trim().toLowerCase();

  state.filteredEvents = all.filter((ev) => {
    if (state.filters.lens !== "all" && ev.category !== state.filters.lens) return false;
    if (state.filters.region !== "all" && ev.region !== state.filters.region) return false;
    if (Number(ev.severity) < state.filters.minSeverity) return false;

    const ageMs = now - new Date(ev.publishedAtUtc || ev.published_at).getTime();
    if (Number.isFinite(ageMs) && ageMs > windowMs) return false;

    if (q) {
      const hay = [
        ev.title_ar,
        ev.title_en,
        ev.summary_ar,
        ev.summary_en,
        ev.location_ar,
        ev.location_en,
        getEventTier(ev),
        ...(ev.sources || []).map((s) => `${s.source_ar} ${s.source_en}`)
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderHeaderTelemetry() {
  if (!state.data) return;
  const t = DICT[state.lang];
  const { meta, telemetry } = state.data;

  // Global + Gulf Tension Pill with MA7 tooltip
  const globalTension = getGlobalTensionValue(state.data);
  const gulfTension = getGulfTensionValue(state.data);
  const ma7Global = Math.round(
    Number(state.data.ma7_global ?? state.data.cumulative_summary?.ma7Global ?? globalTension)
  );
  const ma7Gulf = Math.round(
    Number(state.data.ma7_gulf ?? state.data.cumulative_summary?.ma7Gulf ?? gulfTension)
  );
  const delta = Number(state.data.tension_delta) || 0;
  el.tensionBadgeText.textContent = t.tensionWithGulfLabel(globalTension, gulfTension, delta);
  el.tensionBadge.classList.remove("tension-critical", "tension-high", "tension-normal");
  const peak = Math.max(globalTension, gulfTension);
  el.tensionBadge.classList.add(
    peak >= 80 ? "tension-critical" : peak >= 65 ? "tension-high" : "tension-normal"
  );
  el.tensionBadge.title = state.lang === "ar"
    ? `${state.data.tension_level_ar || ""} • متوسط 7 أيام: العالمي ${ma7Global} | الخليج ${ma7Gulf}`
    : `${state.data.tension_level_en || ""} • 7d MA: Global ${ma7Global} | Gulf ${ma7Gulf}`;

  // v3.5 Run Mode Badge
  if (el.runModeBadge && el.runModeBadgeText) {
    const runMode = meta?.run_mode || state.data.run_snapshot?.runMode || "SCHEDULED_BRIEF";
    const isFlash = runMode === "FLASH_CRISIS";
    const slotLabelAr = meta?.slot_label_ar || "قراءة استراتيجية";
    el.runModeBadgeText.textContent = isFlash
      ? (state.lang === "ar" ? "🚨 طارئ" : "🚨 FLASH")
      : (state.lang === "ar" ? `🧭 ${slotLabelAr}` : "🧭 SCHEDULED");
    el.runModeBadge.classList.toggle("run-mode-flash", isFlash);
    el.runModeBadge.title = `${runMode} • MA7 ${ma7Gulf}/${ma7Global}`;
  }

  const ksaShort = formatKsaClientShort(meta.updated_at, state.lang);
  el.liveAgeText.textContent = `${formatRelativeAge(meta.updated_at, state.lang)} • ${ksaShort}`;
  if (el.liveAgeBadge) {
    el.liveAgeBadge.title = formatKsaClientTime(meta.updated_at, state.lang);
  }

  el.modelBadgeText.textContent = formatModelBadge(telemetry, state.lang);
  const passModels = telemetry?.passModels || {};
  const tierMode = telemetry?.apiTierMode || telemetry?.aiMode || "gen4";
  el.modelBadge.title = passModels.pass1 || passModels.pass2 || passModels.pass3
    ? `P1: ${passModels.pass1 || "-"} | P2: ${passModels.pass2 || "-"} | P3: ${passModels.pass3 || "-"} (${tierMode})`
    : `Engine: ${formatModelBadge(telemetry, state.lang)}`;

  el.feedHealthText.textContent = t.feedsActive(meta.sources_healthy, meta.sources_total);
  const ratio = meta.sources_total ? meta.sources_healthy / meta.sources_total : 0;
  el.feedHealthDot.classList.toggle("warn", ratio < 0.85);

  const ksaFull = formatKsaClientTime(meta.updated_at, state.lang);
  el.footerSyncUtc.textContent = ksaFull;
}

function renderCumulativeTrend() {
  if (!el.cumulativeTrendPanel || !state.data) return;
  const t = DICT[state.lang];

  let series = state.runsHistory.length ? state.runsHistory : [];
  if (!series.length && Array.isArray(state.data?.cumulative?.runs) && state.data.cumulative.runs.length) {
    series = state.data.cumulative.runs.map((r) => ({
      runId: r.runId || "",
      timestampUtc: r.timestampUtc || "",
      globalTension: Number(r.globalTension) || 50,
      gulfTension: Number(r.gulfTension ?? r.globalTension) || 50
    }));
  }
  if (!series.length) {
    series = [
      {
        runId: "current",
        timestampUtc: state.data?.meta?.updated_at || new Date().toISOString(),
        globalTension: getGlobalTensionValue(state.data),
        gulfTension: getGulfTensionValue(state.data)
      }
    ];
  }

  const recent = series.slice(-24);
  const nowMs = Date.now();
  const sevenDayRows = series.filter((r) => {
    const ts = new Date(r.timestampUtc).getTime();
    return Number.isFinite(ts) && nowMs - ts <= 7 * 24 * 3600 * 1000;
  });
  const avgSource = sevenDayRows.length ? sevenDayRows : recent;

  const avgGlobal = Math.round(
    Number(state.data?.ma7_global ?? state.data?.cumulative_summary?.ma7Global ?? state.data?.cumulative?.baseline7dGlobal) ||
      avgSource.reduce((acc, r) => acc + r.globalTension, 0) / Math.max(1, avgSource.length)
  );
  const avgGulf = Math.round(
    Number(state.data?.ma7_gulf ?? state.data?.cumulative_summary?.ma7Gulf ?? state.data?.cumulative?.baseline7dGulf) ||
      avgSource.reduce((acc, r) => acc + r.gulfTension, 0) / Math.max(1, avgSource.length)
  );

  el.trendRunsCount.textContent = t.runsLogged(series.length);
  el.trendAvg7dGlobal.textContent = `${avgGlobal}/100`;
  el.trendAvg7dGulf.textContent = `${avgGulf}/100`;
  el.trendForecastAcc.textContent = getForecastAccuracyValue(state.data);

  // Build crisp inline SVG sparkline (280x50)
  const w = 280;
  const h = 50;
  const padX = 6;
  const padY = 6;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2;
  const yFor = (val) => {
    const clamped = Math.max(0, Math.min(100, Number(val) || 0));
    return Number((padY + innerH - (clamped / 100) * innerH).toFixed(1));
  };

  let globalPoints = [];
  let gulfPoints = [];

  if (recent.length === 1) {
    const yG = yFor(recent[0].globalTension);
    const yK = yFor(recent[0].gulfTension);
    globalPoints = [[padX, yG], [w - padX, yG]];
    gulfPoints = [[padX, yK], [w - padX, yK]];
  } else {
    const step = innerW / (recent.length - 1);
    globalPoints = recent.map((r, i) => [Number((padX + i * step).toFixed(1)), yFor(r.globalTension)]);
    gulfPoints = recent.map((r, i) => [Number((padX + i * step).toFixed(1)), yFor(r.gulfTension)]);
  }

  const toPoly = (pts) => pts.map(([x, y]) => `${x},${y}`).join(" ");
  const lastG = globalPoints[globalPoints.length - 1];
  const lastK = gulfPoints[gulfPoints.length - 1];
  const areaPath = `M ${globalPoints[0][0]},${h - padY} L ${globalPoints.map(([x, y]) => `${x},${y}`).join(" L ")} L ${lastG[0]},${h - padY} Z`;

  el.trendSparklineWrap.innerHTML = `
    <svg class="trend-sparkline-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(t.cumulativeTrendTitle)}">
      <line class="spark-grid" x1="${padX}" y1="${yFor(75)}" x2="${w - padX}" y2="${yFor(75)}" />
      <line class="spark-grid" x1="${padX}" y1="${yFor(50)}" x2="${w - padX}" y2="${yFor(50)}" />
      <path class="spark-area-global" d="${areaPath}" />
      <polyline class="spark-line-gulf" points="${toPoly(gulfPoints)}" />
      <polyline class="spark-line-global" points="${toPoly(globalPoints)}" />
      <circle class="spark-dot-gulf" cx="${lastK[0]}" cy="${lastK[1]}" r="2.8" />
      <circle class="spark-dot-global" cx="${lastG[0]}" cy="${lastG[1]}" r="3" />
    </svg>
  `;
}

function renderTicker() {
  if (!state.data) return;
  const matrix = state.data.macro_matrix || [];
  el.tickerSectors.innerHTML = matrix
    .map((m) => {
      const dir = DIRECTION_META[m.direction] || DIRECTION_META.neutral;
      const name = state.lang === "ar" ? m.name_ar : m.name_en;
      const rationale = state.lang === "ar" ? m.rationale_ar : m.rationale_en;
      return `
        <button type="button" class="sector-chip" data-open-brief="1" title="${escapeHtml(rationale)}">
          <span>${escapeHtml(name)}</span>
          <span class="dir-badge ${dir.cls}">${dir.symbol}</span>
        </button>
      `;
    })
    .join("");

  el.tickerSectors.querySelectorAll("[data-open-brief]").forEach((btn) => {
    btn.addEventListener("click", () => openModal("briefModal"));
  });

  const leadBrief = state.data.overall_synthesis?.[state.lang]
    || (state.lang === "ar" ? state.data.executive_brief?.[0]?.ar : state.data.executive_brief?.[0]?.en)
    || "";
  el.tickerBriefText.textContent = leadBrief;
}

function renderStream() {
  const t = DICT[state.lang];
  const items = state.filteredEvents;
  el.resultsCounter.textContent = String(items.length);
  el.eventsTabCount.textContent = String(items.length);

  if (!items.length) {
    el.streamList.innerHTML = `<div class="empty-state">${escapeHtml(t.emptyStream)}</div>`;
    return;
  }

  el.streamList.innerHTML = items
    .map((ev) => {
      const title = state.lang === "ar" ? ev.title_ar : ev.title_en;
      const loc = state.lang === "ar" ? ev.location_ar : ev.location_en;
      const cat = CATEGORY_LABELS[ev.category]?.[state.lang] || ev.category;
      const ksaShort = getEventKsaShort(ev, state.lang);
      const tier = getEventTier(ev);
      const corrCount = getCorroborationCount(ev);
      const corrCls = corrCount >= 2 ? "corr-confirmed" : "corr-single";
      const corrLabel = t.corroborationShort(corrCount);
      const newPill = ev.isNewSinceLastRun
        ? `<span class="new-pill">${escapeHtml(t.newSinceLastRun)}</span>`
        : "";
      const selectedCls = ev.id === state.selectedEventId ? " selected" : "";

      return `
        <button type="button" class="event-card sev-${ev.severity}${selectedCls}" data-event-id="${escapeHtml(ev.id)}" role="listitem">
          <div class="card-top-row">
            <span class="card-badges">
              <span class="sev-pill sev-${ev.severity}">S${ev.severity}</span>
              <span class="tier-pill tier-${tier.toLowerCase()}">${escapeHtml(tier)}</span>
              <span class="cat-pill">${escapeHtml(cat)}</span>
              ${newPill}
            </span>
            <span class="card-time ksa-time mono">${escapeHtml(ksaShort)}</span>
          </div>
          <h3 class="card-title">${escapeHtml(title)}</h3>
          <div class="card-footer-row">
            <span>⌖ ${escapeHtml(loc)}</span>
            <span class="corr-badge ${corrCls}">${escapeHtml(corrLabel)}</span>
          </div>
        </button>
      `;
    })
    .join("");

  el.streamList.querySelectorAll(".event-card").forEach((card) => {
    card.addEventListener("click", () => {
      const id = card.getAttribute("data-event-id");
      const found = state.data?.events?.find((e) => e.id === id);
      if (found) selectEvent(found, { switchToMapOnMobile: true });
    });
  });
}

function renderThinkTanks() {
  const t = DICT[state.lang];
  const all = state.data?.think_tank_insights || [];
  el.thinkTanksTabCount.textContent = String(all.length);

  const filtered = state.thinkTankBias === "all"
    ? all
    : all.filter((tt) => tt.region_bias === state.thinkTankBias);

  if (!filtered.length) {
    el.thinkTankList.innerHTML = `<div class="empty-state">${escapeHtml(t.emptyThinkTanks)}</div>`;
    return;
  }

  el.thinkTankList.innerHTML = filtered
    .map((tt) => {
      const center = state.lang === "ar" ? tt.center_ar : tt.center_en;
      const biasLabel = BIAS_LABELS[tt.region_bias]?.[state.lang] || tt.region_bias;
      const title = state.lang === "ar" ? tt.title_ar : tt.title_en;
      const takeaway = state.lang === "ar" ? tt.takeaway_ar : tt.takeaway_en;
      const age = formatRelativeAge(tt.published_at, state.lang);
      const biasCls = tt.region_bias === "arabic_mena" ? "tt-bias-arab" : "tt-bias-west";
      const tier = tt.sourceTier ? `<span class="tier-pill tier-${String(tt.sourceTier).toLowerCase()}">${escapeHtml(tt.sourceTier)}</span>` : "";

      return `
        <a class="think-tank-card" href="${escapeHtml(safeUrl(tt.url))}" target="_blank" rel="noopener noreferrer" role="listitem">
          <div class="tt-card-top">
            <span class="tt-center-name">${escapeHtml(center)} ${tier}</span>
            <span class="tt-bias-pill ${biasCls}">${escapeHtml(biasLabel)}</span>
          </div>
          <h3 class="tt-card-title">${escapeHtml(title)}</h3>
          <p class="tt-card-takeaway">${escapeHtml(takeaway)}</p>
          <div class="tt-card-footer">
            <span>${escapeHtml(age)}</span>
            <span class="tt-read-link">${escapeHtml(t.readPaper)}</span>
          </div>
        </a>
      `;
    })
    .join("");
}

function renderMap() {
  if (!mapEngine || !state.data) return;
  const mappable = state.filteredEvents.filter((ev) => !ev.excludeFromMap && ev.geoValidated !== false);
  mapEngine.renderEvents(mappable, state.lang);
  mapEngine.renderChokepoints(state.data.chokepoints || [], state.lang);
  const connections = state.data.connections || [];
  el.linksCount.textContent = String(connections.length);
  mapEngine.renderConnections(connections, state.lang);
}

function renderEventDrawer() {
  if (!state.selectedEventId || !state.data) {
    el.eventDrawer.classList.remove("open");
    el.eventDrawer.setAttribute("aria-hidden", "true");
    return;
  }
  const ev = state.data.events.find((e) => e.id === state.selectedEventId);
  if (!ev) return;

  const t = DICT[state.lang];
  const title = state.lang === "ar" ? ev.title_ar : ev.title_en;
  const summary = state.lang === "ar" ? ev.summary_ar : ev.summary_en;
  const loc = state.lang === "ar" ? ev.location_ar : ev.location_en;
  const cat = CATEGORY_LABELS[ev.category]?.[state.lang] || ev.category;
  const ksaFull = getEventKsaFull(ev, state.lang);
  const tier = getEventTier(ev);
  const corrCount = getCorroborationCount(ev);
  const corrCls = corrCount >= 2 ? "corr-confirmed" : "corr-single";
  const corrText = t.corroborationBadge(corrCount);
  const newPill = ev.isNewSinceLastRun
    ? `<span class="new-pill">${escapeHtml(t.newSinceLastRun)}</span>`
    : "";
  const consensus = state.lang === "ar"
    ? ev.framing?.consensus_ar
    : ev.framing?.consensus_en;

  el.drawerMeta.innerHTML = `
    <span class="sev-pill sev-${ev.severity}">S${ev.severity}</span>
    <span class="tier-pill tier-${tier.toLowerCase()}">${escapeHtml(tier)}</span>
    <span class="cat-pill">${escapeHtml(cat)}</span>
    <span class="cat-pill">⌖ ${escapeHtml(loc)}</span>
    ${newPill}
  `;

  const impactHtml = (ev.impact_tags || [])
    .map((tag) => `<span class="impact-chip">${escapeHtml(state.lang === "ar" ? tag.ar : tag.en)}</span>`)
    .join("");

  // Compact 4-Lens micro-assessment for Severity 4-5 events
  const microHtml = ev.lenses_micro
    ? `
      <div class="drawer-card">
        <h4 class="drawer-card-title">✦ ${escapeHtml(t.microLensesTitle)}</h4>
        <div class="micro-lenses-grid">
          ${LENS_STYLE_META.map((m) => {
            const note = ev.lenses_micro?.[m.key]?.[state.lang];
            if (!note) return "";
            return `
              <div class="micro-lens-item ${m.cls}">
                <span class="micro-lens-tag">${m.icon} ${escapeHtml(m[state.lang])}</span>
                <p>${escapeHtml(note)}</p>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `
    : "";

  const sourcesHtml = (ev.sources || [])
    .map((src) => {
      const sName = state.lang === "ar" ? src.source_ar : src.source_en;
      const biasText = BIAS_LABELS[src.region_bias]?.[state.lang] || src.region_bias;
      const sTier = String(src.sourceTier || src.source_tier || tier).toUpperCase();
      return `
        <a class="source-item" href="${escapeHtml(safeUrl(src.url))}" target="_blank" rel="noopener noreferrer">
          <div class="source-item-top">
            <span class="source-name">
              ${escapeHtml(sName)}
              <span class="tier-pill tier-${sTier.toLowerCase()}">${escapeHtml(sTier)}</span>
            </span>
            <span class="bias-tag">${escapeHtml(biasText)}</span>
          </div>
          <div class="source-headline">${escapeHtml(src.title)}</div>
          <div style="font-size:0.7rem;color:var(--accent-cyan);margin-top:2px;">${escapeHtml(t.viewSource)}</div>
        </a>
      `;
    })
    .join("");

  const relatedConns = (state.data.connections || []).filter(
    (c) => c.from_event_id === ev.id || c.to_event_id === ev.id
  );
  const connectedHtml = relatedConns.length
    ? `
      <div class="drawer-card">
        <h4 class="drawer-card-title">✦ ${escapeHtml(t.connectedTitle)}</h4>
        <div class="connected-list">
          ${relatedConns
            .map((c) => {
              const otherId = c.from_event_id === ev.id ? c.to_event_id : c.from_event_id;
              const otherEv = state.data.events.find((x) => x.id === otherId);
              const cLabel = state.lang === "ar" ? c.label_ar : c.label_en;
              const cRat = state.lang === "ar" ? c.rationale_ar : c.rationale_en;
              const otherLoc = otherEv
                ? (state.lang === "ar" ? otherEv.location_ar : otherEv.location_en)
                : "";
              return `
                <button type="button" class="connected-btn" data-jump-connected="${escapeHtml(otherId)}">
                  <strong>${escapeHtml(cLabel)} (${escapeHtml(otherLoc)})</strong>
                  <span>${escapeHtml(cRat)}</span>
                </button>
              `;
            })
            .join("")}
        </div>
      </div>
    `
    : "";

  el.drawerBody.innerHTML = `
    <h3 class="drawer-title">${escapeHtml(title)}</h3>
    <p class="drawer-summary">${escapeHtml(summary)}</p>
    <div class="drawer-coords">
      <span class="ksa-time">🕒 ${escapeHtml(ksaFull)}</span>
      <span class="corr-badge ${corrCls}">${escapeHtml(corrText)}</span>
    </div>
    <div class="drawer-coords">
      <span>${escapeHtml(formatRelativeAge(ev.publishedAtUtc || ev.published_at, state.lang))}</span>
      <span class="mono">${Number(ev.lat).toFixed(2)}, ${Number(ev.lng).toFixed(2)}</span>
    </div>
    ${impactHtml ? `<div class="impact-chips">${impactHtml}</div>` : ""}
    ${microHtml}
    <div class="drawer-card">
      <h4 class="drawer-card-title">
        <span>◈ ${escapeHtml(t.perspectiveTitle)}</span>
        <span class="mono" style="font-size:0.7rem;">${escapeHtml(t.sourcesCount(ev.sources?.length || corrCount))}</span>
      </h4>
      ${consensus ? `<p class="framing-consensus">${escapeHtml(consensus)}</p>` : ""}
      <div class="source-list">${sourcesHtml}</div>
    </div>
    ${connectedHtml}
  `;

  el.drawerBody.querySelectorAll("[data-jump-connected]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-jump-connected");
      const targetEv = state.data.events.find((x) => x.id === targetId);
      if (targetEv) selectEvent(targetEv);
    });
  });

  el.eventDrawer.classList.add("open");
  el.eventDrawer.setAttribute("aria-hidden", "false");
}

function renderBriefModal() {
  if (!state.data) return;
  const t = DICT[state.lang];
  const { telemetry, four_lenses, overall_synthesis, calibration_review, macro_matrix, connections } = state.data;
  const modelName = formatModelBadge(telemetry, state.lang);
  const ksaFull = formatKsaClientTime(telemetry?.deepUpdatedAt || state.data.meta.updated_at, state.lang);
  const globalTension = getGlobalTensionValue(state.data);
  const gulfTension = getGulfTensionValue(state.data);
  const delta = Number(state.data.tension_delta) || 0;
  const tensionLvl = state.lang === "ar" ? state.data.tension_level_ar : state.data.tension_level_en;

  el.briefModalMeta.textContent = `${modelName} • ${ksaFull} • ${t.tensionWithGulfLabel(globalTension, gulfTension, delta)}`;

  // 1. Hero Overall Synthesis
  const synthText = overall_synthesis?.[state.lang] || "";
  el.overallSynthesisCard.innerHTML = `
    <div class="synthesis-top">
      <span class="synthesis-label">✦ ${escapeHtml(t.overallSynthesisTitle)}</span>
      <span class="synthesis-tension mono">${globalTension}/100 • ${escapeHtml(t.gulfTension)} ${gulfTension}/100 • ${escapeHtml(tensionLvl || "")}</span>
    </div>
    <p class="synthesis-body">${escapeHtml(synthText)}</p>
  `;

  // 1b. What Changed Since Last Run (v3.0 Cumulative Delta)
  if (el.whatChangedCard) {
    const wc = state.data.what_changed_since_last_run;
    const bullets = state.lang === "ar"
      ? (Array.isArray(wc?.bullets_ar) ? wc.bullets_ar : [])
      : (Array.isArray(wc?.bullets_en) ? wc.bullets_en : []);
    const summaryText = state.lang === "ar"
      ? (wc?.ar || calibration_review?.summary_ar || "")
      : (wc?.en || calibration_review?.summary_en || "");

    if (bullets.length || summaryText) {
      el.whatChangedSection.style.display = "";
      el.whatChangedCard.innerHTML = `
        ${summaryText ? `<p class="what-changed-lead">${escapeHtml(summaryText)}</p>` : ""}
        ${bullets.length ? `<ul class="what-changed-list">${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>` : ""}
      `;
    } else {
      el.whatChangedSection.style.display = "none";
    }
  }

  // 2. 4-Lens Color-Coded Interactive Grid
  el.fourLensesGrid.innerHTML = LENS_STYLE_META
    .map((m) => {
      const lens = four_lenses?.[m.key];
      if (!lens) return "";
      const title = state.lang === "ar" ? lens.title_ar : lens.title_en;
      const headline = state.lang === "ar" ? lens.headline_ar : lens.headline_en;
      const analysis = state.lang === "ar" ? lens.analysis_ar : lens.analysis_en;
      const signals = (state.lang === "ar" ? lens.signals_ar : lens.signals_en) || [];

      return `
        <article class="lens-card-v2 ${m.cls}">
          <div class="lens-card-head">
            <span class="lens-card-name">${m.icon} ${escapeHtml(title)}</span>
            <span class="lens-risk-pill mono">${escapeHtml(lens.risk_level || "elevated")}</span>
          </div>
          <h4 class="lens-card-headline">${escapeHtml(headline)}</h4>
          <p class="lens-card-text">${escapeHtml(analysis)}</p>
          ${signals.length ? `<ul class="lens-signals-list">${signals.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>` : ""}
        </article>
      `;
    })
    .join("");

  // 3. Self-Calibration & Forecast Accuracy Card
  const cal = calibration_review || {};
  const calSummary = state.lang === "ar" ? cal.summary_ar : cal.summary_en;
  const openList = Array.isArray(state.data.open_forecasts) && state.data.open_forecasts.length
    ? state.data.open_forecasts
    : (cal.open_hypotheses || []);
  const hyps = openList
    .map((h) => {
      const text = state.lang === "ar" ? (h.claim || h.ar) : (h.claim_en || h.en || h.claim || h.ar);
      const conf = Math.max(0, Math.min(100, Number(h.confidence) || 70));
      return `
        <div class="hyp-item">
          <div class="hyp-row-top">
            <span>${escapeHtml(text || "")}</span>
            <strong class="mono">${conf}%</strong>
          </div>
          <div class="hyp-bar"><span style="width:${conf}%;"></span></div>
        </div>
      `;
    })
    .join("");

  const accStr = getForecastAccuracyValue(state.data);
  el.calibrationCard.innerHTML = `
    <div class="cal-meta-strip">
      <span class="corr-badge corr-confirmed">${escapeHtml(t.forecastAccuracyLabel)}: <strong class="mono">${escapeHtml(accStr)}</strong></span>
    </div>
    <p class="cal-summary">${escapeHtml(calSummary || "")}</p>
    ${hyps ? `<div class="hyp-heading">${escapeHtml(t.hypothesesTitle)}</div><div class="hyp-list">${hyps}</div>` : ""}
  `;

  if (el.calibrationLessonsWrap) {
    const lessons = (
      Array.isArray(state.calibrationMemory?.lessons) && state.calibrationMemory.lessons.length
        ? state.calibrationMemory.lessons
        : Array.isArray(state.data.calibration_lessons)
          ? state.data.calibration_lessons
          : []
    ).slice(-6).reverse();

    if (lessons.length) {
      const heading = state.lang === "ar" ? "دروس المعايرة الذاتية النشطة" : "Active Self-Calibration Lessons";
      el.calibrationLessonsWrap.innerHTML = `
        <div class="cal-lessons-title">◈ ${escapeHtml(heading)} (${lessons.length})</div>
        ${lessons.map((l) => `
          <div class="cal-lesson-item">
            <div class="cal-lesson-rule">${escapeHtml(l.ruleForFutureRuns || "")}</div>
            <div class="cal-lesson-meta">${escapeHtml(l.biasPattern || "")}${l.createdAtKsa ? ` • ${escapeHtml(l.createdAtKsa)}` : ""}</div>
          </div>
        `).join("")}
      `;
    } else {
      el.calibrationLessonsWrap.innerHTML = "";
    }
  }

  // 4. Macro Matrix
  el.macroMatrixGrid.innerHTML = (macro_matrix || [])
    .map((m) => {
      const dir = DIRECTION_META[m.direction] || DIRECTION_META.neutral;
      const name = state.lang === "ar" ? m.name_ar : m.name_en;
      const dirLabel = state.lang === "ar" ? dir.ar : dir.en;
      const rationale = state.lang === "ar" ? m.rationale_ar : m.rationale_en;
      return `
        <div class="macro-card">
          <div class="macro-card-top">
            <span class="macro-sector-name">${escapeHtml(name)}</span>
            <span class="dir-badge ${dir.cls}">${dir.symbol} ${escapeHtml(dirLabel)}</span>
          </div>
          <p class="macro-rationale">${escapeHtml(rationale)}</p>
        </div>
      `;
    })
    .join("");

  // 5. Cross-Event Causal Links
  el.modalConnectionsGrid.innerHTML = (connections || [])
    .map((c) => {
      const fromLoc = state.lang === "ar" ? c.from_location_ar : c.from_location_en;
      const toLoc = state.lang === "ar" ? c.to_location_ar : c.to_location_en;
      const label = state.lang === "ar" ? c.label_ar : c.label_en;
      const rat = state.lang === "ar" ? c.rationale_ar : c.rationale_en;
      return `
        <button type="button" class="connection-card" data-focus-conn="${escapeHtml(c.id)}">
          <div class="connection-route">${escapeHtml(fromLoc)} ⇄ ${escapeHtml(toLoc)}</div>
          <div class="connection-title">${escapeHtml(label)}</div>
          <div class="connection-rationale">${escapeHtml(rat)}</div>
        </button>
      `;
    })
    .join("");

  el.modalConnectionsGrid.querySelectorAll("[data-focus-conn]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-focus-conn");
      const conn = (state.data.connections || []).find((c) => c.id === id);
      closeModal("briefModal");
      setMobileView("map");
      if (conn && mapEngine) {
        mapEngine.focusConnection(conn, state.lang);
      }
    });
  });
}

function renderHealthModal() {
  if (!state.data) return;
  const t = DICT[state.lang];
  const { meta, feed_health } = state.data;
  el.healthModalMeta.textContent = `${t.feedsActive(meta.sources_healthy, meta.sources_total)} • RSS ${meta.rss_healthy}/${meta.rss_total} • Think Tanks ${meta.think_tanks_healthy || 0}/${meta.think_tanks_total || 0}`;

  el.healthTableBody.innerHTML = (feed_health || [])
    .map((f) => {
      const name = state.lang === "ar" ? f.name_ar : f.name_en;
      const bias = BIAS_LABELS[f.region_bias]?.[state.lang] || f.region_bias;
      const badge = f.is_analysis ? " (Think Tank)" : "";
      const tierHtml = f.sourceTier
        ? ` <span class="tier-pill tier-${String(f.sourceTier).toLowerCase()}">${escapeHtml(f.sourceTier)}</span>`
        : "";
      const statusCls = f.status === "ok"
        ? "health-status-ok"
        : f.status === "rate_limited"
          ? "health-status-warn"
          : "health-status-err";
      const statusText = f.status === "ok"
        ? t.statusOk
        : f.status === "rate_limited"
          ? t.statusRateLimited
          : t.statusError;
      return `
        <tr>
          <td><strong>${escapeHtml(name)}</strong>${tierHtml}<span style="color:var(--text-muted);font-size:0.7rem;">${escapeHtml(badge)}</span></td>
          <td>${escapeHtml(bias)}</td>
          <td class="${statusCls}">${escapeHtml(statusText)}</td>
          <td class="mono">${Number(f.items_count) || 0}</td>
          <td class="mono">${Number(f.latency_ms) || 0}ms</td>
        </tr>
      `;
    })
    .join("");
}

function renderHardSignalsBar() {
  if (!el.hardSignalsBar || !el.hardSignalsChips) return;
  const hs = state.data?.hard_signals;
  if (!hs || hs.health === "degraded") {
    el.hardSignalsBar.hidden = true;
    return;
  }

  const isAr = state.lang === "ar";
  const chips = [];
  const oil = hs.oil || {};
  const hormuz = hs.hormuz || {};
  const ins = hs.insurance || {};
  const flags = hs.divergence_flags || {};

  if (Number.isFinite(Number(oil.brent))) {
    const chg = Number(oil.change24hPct);
    const chgTxt = Number.isFinite(chg) && chg !== 0 ? ` (${chg > 0 ? "+" : ""}${chg.toFixed(1)}%)` : "";
    const cls = flags.oil_shock_flag ? "hs-chip hs-chip-alert" : "hs-chip";
    chips.push(`<span class="${cls}">🛢️ ${isAr ? "برنت" : "Brent"}: <strong>$${Number(oil.brent).toFixed(2)}</strong>${escapeHtml(chgTxt)}</span>`);
  }
  if (Number.isFinite(Number(oil.wti))) {
    chips.push(`<span class="hs-chip">⛽ WTI: <strong>$${Number(oil.wti).toFixed(2)}</strong></span>`);
  }
  const ais = Number(hormuz.dailyAisCount);
  const pct = Number(hormuz.throughputPct ?? hormuz.dailyAisPctOfPeacetime);
  if (Number.isFinite(ais) || Number.isFinite(pct)) {
    const cls = flags.hormuz_severe_restriction ? "hs-chip hs-chip-alert" : "hs-chip hs-chip-warn";
    const detail = Number.isFinite(ais)
      ? `${ais} ${isAr ? "عبور/يوم" : "/day"}${Number.isFinite(pct) ? ` (${Math.round(pct)}%)` : ""}`
      : `${Math.round(pct)}%`;
    chips.push(`<span class="${cls}">🚢 ${isAr ? "هرمز" : "Hormuz"}: <strong>${escapeHtml(detail)}</strong></span>`);
  }
  if (Number.isFinite(Number(ins.multiple))) {
    const cls = flags.insurance_extreme_flag ? "hs-chip hs-chip-alert" : "hs-chip hs-chip-warn";
    chips.push(`<span class="${cls}">🛡️ ${isAr ? "التأمين الحربي" : "War-Risk"}: <strong>${Number(ins.multiple)}x</strong></span>`);
  }
  if (Number.isFinite(Number(hormuz.escalationProbability))) {
    chips.push(`<span class="hs-chip">📈 ${isAr ? "احتمال التصعيد" : "Escalation"}: <strong>${Math.round(Number(hormuz.escalationProbability))}%</strong></span>`);
  }
  const topMarket = (hs.predictionMarkets || [])[0];
  if (topMarket && Number.isFinite(Number(topMarket.probabilityPct))) {
    const shortTitle = String(topMarket.title || "").slice(0, 44);
    chips.push(
      `<span class="hs-chip" title="${escapeHtml(topMarket.title || "")}">🎲 ${escapeHtml(shortTitle)}: <strong>${Math.round(Number(topMarket.probabilityPct))}%</strong></span>`
    );
  }

  if (!chips.length) {
    el.hardSignalsBar.hidden = true;
    return;
  }
  el.hardSignalsChips.innerHTML = chips.join("");
  el.hardSignalsBar.hidden = false;
}

function renderDossiers() {
  if (!el.dossiersList) return;
  const t = DICT[state.lang];
  const isAr = state.lang === "ar";
  const dossiers = state.dossiers.length ? state.dossiers : Array.isArray(state.data?.dossiers) ? state.data.dossiers : [];
  if (el.dossiersTabCount) el.dossiersTabCount.textContent = String(dossiers.length);

  if (!dossiers.length) {
    el.dossiersList.innerHTML = `<div class="empty-state">${escapeHtml(t.emptyDossiers || t.loading)}</div>`;
    return;
  }

  el.dossiersList.innerHTML = dossiers
    .map((d) => {
      const redLines = (d.red_lines || []).slice(0, 3).map((r) => `<li>${escapeHtml(r)}</li>`).join("");
      const trajectories = (d.active_trajectories || []).slice(0, 3).map((tr) => `<li>${escapeHtml(tr)}</li>`).join("");
      const logs = (d.verified_log || []).slice(-3).reverse()
        .map(
          (entry) =>
            `<div class="dossier-log-item"><span class="dossier-log-date">${escapeHtml(entry.date || "")}</span>${escapeHtml(entry.shift_ar || entry.shift || "")}</div>`
        )
        .join("");

      return `
        <article class="dossier-card" role="listitem">
          <div class="dossier-head">
            <h3 class="dossier-title">${escapeHtml(d.title_ar || d.id)}</h3>
            <span class="dossier-updated">${escapeHtml(d.last_updated || "")}</span>
          </div>
          <p class="dossier-baseline">${escapeHtml(d.structural_baseline || "")}</p>
          ${redLines ? `<div><div class="dossier-subhead">${isAr ? "الخطوط الحمراء" : "Red Lines"}</div><ul class="dossier-list">${redLines}</ul></div>` : ""}
          ${trajectories ? `<div><div class="dossier-subhead">${isAr ? "المسارات النشطة" : "Active Trajectories"}</div><ul class="dossier-list">${trajectories}</ul></div>` : ""}
          ${logs ? `<div class="dossier-log"><div class="dossier-subhead">${isAr ? "أحدث التحولات الموثقة" : "Verified Structural Log"}</div>${logs}</div>` : ""}
        </article>
      `;
    })
    .join("");
}

function renderAll() {
  if (!state.data) return;
  applyFilters();
  renderHeaderTelemetry();
  renderHardSignalsBar();
  renderCumulativeTrend();
  renderTicker();
  renderStream();
  renderDossiers();
  renderThinkTanks();
  renderMap();
  renderEventDrawer();
  renderBriefModal();
  renderHealthModal();
}

function setSidebarTab(tab) {
  state.sidebarTab = tab;
  const tabMap = [
    { id: "events", btn: el.sidebarTabEvents, pane: el.eventsPane },
    { id: "dossiers", btn: el.sidebarTabDossiers, pane: el.dossiersPane },
    { id: "thinktanks", btn: el.sidebarTabThinkTanks, pane: el.thinkTanksPane }
  ];
  for (const item of tabMap) {
    const active = item.id === tab;
    if (item.btn) {
      item.btn.classList.toggle("active", active);
      item.btn.setAttribute("aria-selected", String(active));
      item.btn.tabIndex = active ? 0 : -1;
    }
    if (item.pane) {
      item.pane.classList.toggle("active", active);
      item.pane.hidden = !active;
    }
  }
}

function setMobileView(view) {
  state.mobileView = view;
  const workspaceView = view === "map" ? "map" : "stream";
  el.workspace.setAttribute("data-mobile-view", workspaceView);

  if (view === "events") setSidebarTab("events");
  if (view === "dossiers") setSidebarTab("dossiers");
  if (view === "thinktanks") setSidebarTab("thinktanks");

  document.querySelectorAll("[data-mob-nav]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-mob-nav") === view);
  });

  if (workspaceView === "map" && mapEngine) {
    mapEngine.invalidate();
  }
}

function selectEvent(eventOrId, { switchToMapOnMobile = false } = {}) {
  const ev = typeof eventOrId === "string"
    ? state.data?.events?.find((x) => x.id === eventOrId)
    : eventOrId;
  if (!ev) return;

  state.selectedEventId = ev.id;
  if (switchToMapOnMobile && window.innerWidth <= 1024) {
    setMobileView("map");
  }
  renderStream();
  renderEventDrawer();
  if (mapEngine) {
    mapEngine.flyToEvent(ev, 6);
  }
}

function setReportsMenuOpen(open) {
  el.reportsMenu.classList.toggle("open", open);
  el.reportsMenu.setAttribute("aria-hidden", String(!open));
  el.reportsMenuBtn.setAttribute("aria-expanded", String(open));
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
}

function bindEvents() {
  el.langToggleBtn.addEventListener("click", () => {
    state.lang = state.lang === "ar" ? "en" : "ar";
    applyLanguage();
  });

  el.themeToggleBtn.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyTheme();
  });

  el.openBriefBtn.addEventListener("click", () => openModal("briefModal"));
  el.tensionBadge.addEventListener("click", () => openModal("briefModal"));
  el.tickerBriefPreview.addEventListener("click", () => openModal("briefModal"));
  el.feedHealthBtn.addEventListener("click", () => openModal("healthModal"));
  if (el.cumulativeTrendPanel) {
    el.cumulativeTrendPanel.addEventListener("click", () => openModal("briefModal"));
  }

  // Reports dropdown
  el.reportsMenuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = el.reportsMenu.classList.contains("open");
    setReportsMenuOpen(!isOpen);
  });
  document.addEventListener("click", (e) => {
    if (!el.reportsDropdown.contains(e.target)) {
      setReportsMenuOpen(false);
    }
  });

  el.exportCsvBtn.addEventListener("click", () => {
    setReportsMenuOpen(false);
    downloadFilteredCsv(state.filteredEvents);
  });

  el.exportJsonBtn.addEventListener("click", () => {
    setReportsMenuOpen(false);
    downloadFilteredJson(state.filteredEvents, state.data?.meta || {});
  });

  el.tickerToggleBtn.addEventListener("click", () => {
    const collapsed = el.macroTicker.classList.toggle("collapsed");
    el.tickerToggleBtn.setAttribute("aria-expanded", String(!collapsed));
    el.tickerToggleIcon.textContent = collapsed ? "▼" : "▲";
    if (mapEngine) mapEngine.invalidate();
  });

  el.closeDrawerBtn.addEventListener("click", () => {
    state.selectedEventId = null;
    renderEventDrawer();
    renderStream();
    if (mapEngine) {
      mapEngine.selectedEventId = null;
      mapEngine.highlightSelectedMarker();
    }
  });

  // Sidebar tabs (click + RTL-aware ArrowLeft/ArrowRight keyboard nav)
  el.sidebarTabEvents.addEventListener("click", () => setSidebarTab("events"));
  if (el.sidebarTabDossiers) {
    el.sidebarTabDossiers.addEventListener("click", () => setSidebarTab("dossiers"));
  }
  el.sidebarTabThinkTanks.addEventListener("click", () => setSidebarTab("thinktanks"));
  if (el.sidebarTablist) {
    const tabOrder = ["events", "dossiers", "thinktanks"];
    el.sidebarTablist.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault();
      const idx = Math.max(0, tabOrder.indexOf(state.sidebarTab));
      const isRtl = el.html.dir === "rtl";
      let nextIdx = idx;
      if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = tabOrder.length - 1;
      else if ((e.key === "ArrowRight" && !isRtl) || (e.key === "ArrowLeft" && isRtl)) {
        nextIdx = (idx + 1) % tabOrder.length;
      } else {
        nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length;
      }
      const nextTab = tabOrder[nextIdx];
      setSidebarTab(nextTab);
      const nextBtn =
        nextTab === "events" ? el.sidebarTabEvents : nextTab === "dossiers" ? el.sidebarTabDossiers : el.sidebarTabThinkTanks;
      if (nextBtn) nextBtn.focus();
    });
  }

  // Think-tank bias filters
  el.thinkTankFilters.querySelectorAll(".tt-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.thinkTankBias = btn.getAttribute("data-tt-bias") || "all";
      el.thinkTankFilters.querySelectorAll(".tt-filter-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderThinkTanks();
    });
  });

  // Mobile sticky bottom nav
  document.querySelectorAll("[data-mob-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-mob-nav");
      if (target === "brief") {
        openModal("briefModal");
      } else {
        setMobileView(target);
      }
    });
  });

  // Region quick-jump pills
  el.regionPills.querySelectorAll(".region-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      const region = btn.getAttribute("data-region") || "all";
      state.filters.region = region;
      el.regionPills.querySelectorAll(".region-pill").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderAll();
      if (mapEngine) mapEngine.flyToRegion(region);
    });
  });

  // Map layer toggles
  el.toggleLinksBtn.addEventListener("click", () => {
    state.layers.links = !state.layers.links;
    el.toggleLinksBtn.classList.toggle("active", state.layers.links);
    el.toggleLinksBtn.setAttribute("aria-pressed", String(state.layers.links));
    if (mapEngine) mapEngine.setLinksVisible(state.layers.links);
  });

  el.toggleChokepointsBtn.addEventListener("click", () => {
    state.layers.chokepoints = !state.layers.chokepoints;
    el.toggleChokepointsBtn.classList.toggle("active", state.layers.chokepoints);
    el.toggleChokepointsBtn.setAttribute("aria-pressed", String(state.layers.chokepoints));
    if (mapEngine) mapEngine.setChokepointsVisible(state.layers.chokepoints);
  });

  // Lens filter tabs
  el.lensTabs.querySelectorAll(".lens-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.filters.lens = tab.getAttribute("data-lens") || "all";
      el.lensTabs.querySelectorAll(".lens-tab").forEach((t) => {
        const active = t === tab;
        t.classList.toggle("active", active);
        t.setAttribute("aria-selected", String(active));
      });
      renderAll();
    });
  });

  // Time filter
  el.timeFilterGroup.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filters.hours = Number(btn.getAttribute("data-hours")) || 48;
      el.timeFilterGroup.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderAll();
    });
  });

  // Severity filter
  el.severityFilterGroup.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filters.minSeverity = Number(btn.getAttribute("data-min-sev")) || 1;
      el.severityFilterGroup.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderAll();
    });
  });

  // Search
  el.searchInput.addEventListener("input", (e) => {
    state.filters.query = e.target.value || "";
    renderAll();
  });

  // Modal close handlers
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal")));
  });
  [el.briefModal, el.healthModal].forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      setReportsMenuOpen(false);
      closeModal("briefModal");
      closeModal("healthModal");
    }
  });
}

async function init() {
  mapEngine = new SituationMap("intelMap", {
    onSelectEvent: (ev) => selectEvent(ev)
  });

  bindEvents();
  applyTheme();

  try {
    const [latestRes, historyRes, calRes] = await Promise.allSettled([
      fetch("./data/latest.json", { cache: "no-cache" }),
      fetch("./data/archive/runs_history.csv", { cache: "no-cache" }),
      fetch("./data/archive/calibration-memory.json", { cache: "no-cache" })
    ]);

    if (latestRes.status !== "fulfilled" || !latestRes.value.ok) {
      const status = latestRes.status === "fulfilled" ? latestRes.value.status : "network";
      throw new Error(`HTTP ${status}`);
    }
    state.data = await latestRes.value.json();

    if (Array.isArray(state.data?.dossiers) && state.data.dossiers.length) {
      state.dossiers = state.data.dossiers;
    } else {
      const dossierFiles = ["iran-hormuz", "yemen-redsea", "levant-axis", "gcc-power-balance"];
      const dossierResults = await Promise.allSettled(
        dossierFiles.map((id) => fetch(`./data/dossiers/${id}.json`, { cache: "no-cache" }))
      );
      const loaded = [];
      for (const dr of dossierResults) {
        if (dr.status === "fulfilled" && dr.value.ok) {
          const parsed = await dr.value.json().catch(() => null);
          if (parsed?.id) loaded.push(parsed);
        }
      }
      state.dossiers = loaded;
    }

    if (historyRes.status === "fulfilled" && historyRes.value.ok) {
      const csvText = await historyRes.value.text();
      state.runsHistory = parseRunsHistoryCsv(csvText);
    }

    if (calRes.status === "fulfilled" && calRes.value.ok) {
      state.calibrationMemory = await calRes.value.json().catch(() => null);
    }

    applyLanguage();
  } catch (err) {
    console.error("[Marsad] Failed to load latest.json:", err);
    el.streamList.innerHTML = `<div class="empty-state">Unable to load intelligence feed (${escapeHtml(err.message)}).</div>`;
  }

  setInterval(() => {
    if (state.data) renderHeaderTelemetry();
  }, 60000);
}

init();
