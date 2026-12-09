import {
  DICT,
  CATEGORY_LABELS,
  BIAS_LABELS,
  DIRECTION_META,
  formatRelativeAge,
  formatModelBadge
} from "./i18n.js";
import { downloadFilteredCsv, downloadFilteredJson } from "./export.js";
import { SituationMap } from "./map.js";

const state = {
  lang: "ar",
  theme: "dark",
  data: null,
  filteredEvents: [],
  selectedEventId: null,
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
  liveAgeText: document.getElementById("liveAgeText"),
  modelBadge: document.getElementById("modelBadge"),
  modelBadgeText: document.getElementById("modelBadgeText"),
  feedHealthBtn: document.getElementById("feedHealthBtn"),
  feedHealthDot: document.getElementById("feedHealthDot"),
  feedHealthText: document.getElementById("feedHealthText"),
  openBriefBtn: document.getElementById("openBriefBtn"),
  exportCsvBtn: document.getElementById("exportCsvBtn"),
  exportJsonBtn: document.getElementById("exportJsonBtn"),
  langToggleBtn: document.getElementById("langToggleBtn"),
  themeToggleBtn: document.getElementById("themeToggleBtn"),
  themeIcon: document.getElementById("themeIcon"),
  macroTicker: document.getElementById("macroTicker"),
  tickerSectors: document.getElementById("tickerSectors"),
  tickerBriefPreview: document.getElementById("tickerBriefPreview"),
  tickerBriefText: document.getElementById("tickerBriefText"),
  tickerToggleBtn: document.getElementById("tickerToggleBtn"),
  tickerToggleIcon: document.getElementById("tickerToggleIcon"),
  workspace: document.getElementById("workspace"),
  mobileTabMap: document.getElementById("mobileTabMap"),
  mobileTabStream: document.getElementById("mobileTabStream"),
  mobileStreamCount: document.getElementById("mobileStreamCount"),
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
  briefBulletsList: document.getElementById("briefBulletsList"),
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

  document.title = state.lang === "ar"
    ? "مرصد | Marsad Intel — غرفة العمليات العالمية والأسواق"
    : "Marsad Intel (مرصد) — Global Intelligence & Markets Situation Room";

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

    const ageMs = now - new Date(ev.published_at).getTime();
    if (Number.isFinite(ageMs) && ageMs > windowMs) return false;

    if (q) {
      const hay = [
        ev.title_ar,
        ev.title_en,
        ev.summary_ar,
        ev.summary_en,
        ev.location_ar,
        ev.location_en,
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

  el.liveAgeText.textContent = formatRelativeAge(meta.updated_at, state.lang);
  el.modelBadgeText.textContent = formatModelBadge(telemetry, state.lang);
  el.modelBadge.title = `Fast: ${telemetry.activeFastModel} | Deep: ${telemetry.activeDeepModel} (${telemetry.aiMode})`;

  el.feedHealthText.textContent = t.feedsActive(meta.sources_healthy, meta.sources_total);
  const ratio = meta.sources_total ? meta.sources_healthy / meta.sources_total : 0;
  el.feedHealthDot.classList.toggle("warn", ratio < 0.85);

  const utcStr = new Date(meta.updated_at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  el.footerSyncUtc.textContent = utcStr;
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

  const leadBrief = state.data.executive_brief?.[0];
  if (leadBrief) {
    el.tickerBriefText.textContent = state.lang === "ar" ? leadBrief.ar : leadBrief.en;
  }
}

function renderStream() {
  const t = DICT[state.lang];
  const items = state.filteredEvents;
  el.resultsCounter.textContent = String(items.length);
  el.mobileStreamCount.textContent = String(items.length);

  if (!items.length) {
    el.streamList.innerHTML = `<div class="empty-state">${escapeHtml(t.emptyStream)}</div>`;
    return;
  }

  el.streamList.innerHTML = items
    .map((ev) => {
      const title = state.lang === "ar" ? ev.title_ar : ev.title_en;
      const loc = state.lang === "ar" ? ev.location_ar : ev.location_en;
      const cat = CATEGORY_LABELS[ev.category]?.[state.lang] || ev.category;
      const age = formatRelativeAge(ev.published_at, state.lang);
      const selectedCls = ev.id === state.selectedEventId ? " selected" : "";

      return `
        <button type="button" class="event-card sev-${ev.severity}${selectedCls}" data-event-id="${escapeHtml(ev.id)}" role="listitem">
          <div class="card-top-row">
            <span class="card-badges">
              <span class="sev-pill sev-${ev.severity}">S${ev.severity}</span>
              <span class="cat-pill">${escapeHtml(cat)}</span>
            </span>
            <span class="card-time">${escapeHtml(age)}</span>
          </div>
          <h3 class="card-title">${escapeHtml(title)}</h3>
          <div class="card-footer-row">
            <span>⌖ ${escapeHtml(loc)}</span>
            <span class="card-sources-badge">${escapeHtml(t.sourcesCount(ev.source_count || ev.sources?.length || 1))}</span>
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

function renderMap() {
  if (!mapEngine || !state.data) return;
  mapEngine.renderEvents(state.filteredEvents, state.lang);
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
  const age = formatRelativeAge(ev.published_at, state.lang);
  const consensus = state.lang === "ar"
    ? ev.framing?.consensus_ar
    : ev.framing?.consensus_en;

  el.drawerMeta.innerHTML = `
    <span class="sev-pill sev-${ev.severity}">S${ev.severity}</span>
    <span class="cat-pill">${escapeHtml(cat)}</span>
    <span class="cat-pill">⌖ ${escapeHtml(loc)}</span>
  `;

  const impactHtml = (ev.impact_tags || [])
    .map((tag) => `<span class="impact-chip">${escapeHtml(state.lang === "ar" ? tag.ar : tag.en)}</span>`)
    .join("");

  const sourcesHtml = (ev.sources || [])
    .map((src) => {
      const sName = state.lang === "ar" ? src.source_ar : src.source_en;
      const biasText = BIAS_LABELS[src.region_bias]?.[state.lang] || src.region_bias;
      return `
        <a class="source-item" href="${escapeHtml(safeUrl(src.url))}" target="_blank" rel="noopener noreferrer">
          <div class="source-item-top">
            <span class="source-name">${escapeHtml(sName)}</span>
            <span class="bias-tag">${escapeHtml(biasText)}</span>
          </div>
          <div class="source-headline">${escapeHtml(src.title)}</div>
          <div style="font-size:0.7rem;color:var(--accent-cyan);margin-top:2px;">${escapeHtml(t.viewSource)}</div>
        </a>
      `;
    })
    .join("");

  // Find connected events via Tier-2 connections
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
      <span>${escapeHtml(age)}</span>
      <span class="mono">${Number(ev.lat).toFixed(2)}, ${Number(ev.lng).toFixed(2)}</span>
    </div>
    ${impactHtml ? `<div class="impact-chips">${impactHtml}</div>` : ""}
    <div class="drawer-card">
      <h4 class="drawer-card-title">
        <span>◈ ${escapeHtml(t.perspectiveTitle)}</span>
        <span class="mono" style="font-size:0.7rem;">${escapeHtml(t.sourcesCount(ev.sources?.length || 1))}</span>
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
  const { telemetry, executive_brief, macro_matrix, connections } = state.data;
  const modelName = formatModelBadge(telemetry, state.lang);
  const age = formatRelativeAge(telemetry.deepUpdatedAt || state.data.meta.updated_at, state.lang);
  el.briefModalMeta.textContent = `${modelName} • ${age}`;

  el.briefBulletsList.innerHTML = (executive_brief || [])
    .map((b) => {
      const tag = state.lang === "ar" ? b.tag_ar : b.tag_en;
      const text = state.lang === "ar" ? b.ar : b.en;
      return `
        <li class="brief-item">
          <span class="brief-tag">${escapeHtml(tag)}</span>
          <p class="brief-text">${escapeHtml(text)}</p>
        </li>
      `;
    })
    .join("");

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
  el.healthModalMeta.textContent = `${t.feedsActive(meta.sources_healthy, meta.sources_total)} • ${meta.raw_items_count} raw items`;

  el.healthTableBody.innerHTML = (feed_health || [])
    .map((f) => {
      const name = state.lang === "ar" ? f.name_ar : f.name_en;
      const bias = BIAS_LABELS[f.region_bias]?.[state.lang] || f.region_bias;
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
          <td><strong>${escapeHtml(name)}</strong></td>
          <td>${escapeHtml(bias)}</td>
          <td class="${statusCls}">${escapeHtml(statusText)}</td>
          <td class="mono">${Number(f.items_count) || 0}</td>
          <td class="mono">${Number(f.latency_ms) || 0}ms</td>
        </tr>
      `;
    })
    .join("");
}

function renderAll() {
  if (!state.data) return;
  applyFilters();
  renderHeaderTelemetry();
  renderTicker();
  renderStream();
  renderMap();
  renderEventDrawer();
  renderBriefModal();
  renderHealthModal();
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

function setMobileView(view) {
  state.mobileView = view;
  el.workspace.setAttribute("data-mobile-view", view);
  el.mobileTabMap.classList.toggle("active", view === "map");
  el.mobileTabStream.classList.toggle("active", view === "stream");
  if (view === "map" && mapEngine) {
    mapEngine.invalidate();
  }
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
  el.tickerBriefPreview.addEventListener("click", () => openModal("briefModal"));
  el.feedHealthBtn.addEventListener("click", () => openModal("healthModal"));

  el.exportCsvBtn.addEventListener("click", () => {
    downloadFilteredCsv(state.filteredEvents);
  });

  el.exportJsonBtn.addEventListener("click", () => {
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

  // Mobile tabs
  el.mobileTabMap.addEventListener("click", () => setMobileView("map"));
  el.mobileTabStream.addEventListener("click", () => setMobileView("stream"));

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
    const res = await fetch("./data/latest.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.data = await res.json();
    applyLanguage();
  } catch (err) {
    console.error("[Marsad] Failed to load latest.json:", err);
    el.streamList.innerHTML = `<div class="empty-state">Unable to load intelligence feed (${escapeHtml(err.message)}).</div>`;
  }

  // Keep relative timestamps fresh
  setInterval(() => {
    if (state.data) renderHeaderTelemetry();
  }, 60000);
}

init();
