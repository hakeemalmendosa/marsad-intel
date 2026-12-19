import {
  DICT,
  formatKsaClientShort,
  getCorroborationCount,
  getEventTier
} from "./i18n.js";

const TILE_LAYERS = {
  dark: {
    base: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    ref: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
  },
  light: {
    base: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    ref: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
  }
};

export const REGION_VIEWS = {
  all: { center: [24, 34], zoom: 2 },
  mena: { center: [26.2, 44.5], zoom: 5 },
  europe: { center: [50.2, 13.5], zoom: 4 },
  asia: { center: [26.5, 105.0], zoom: 4 },
  americas: { center: [28.0, -88.0], zoom: 3 }
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildCurvedArcPoints(fromLat, fromLng, toLat, toLng, segments = 32) {
  const midLat = (fromLat + toLat) / 2;
  const midLng = (fromLng + toLng) / 2;
  const dLat = toLat - fromLat;
  const dLng = toLng - fromLng;
  const dist = Math.hypot(dLat, dLng) || 1;
  // Perpendicular control offset creating an elegant northward/outward flight-path arc
  const curveScale = Math.min(18, Math.max(4, dist * 0.22));
  const ctrlLat = midLat + (-dLng / dist) * curveScale * 0.65 + curveScale * 0.35;
  const ctrlLng = midLng + (dLat / dist) * curveScale * 0.45;

  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const inv = 1 - t;
    const lat = inv * inv * fromLat + 2 * inv * t * ctrlLat + t * t * toLat;
    const lng = inv * inv * fromLng + 2 * inv * t * ctrlLng + t * t * toLng;
    pts.push([lat, lng]);
  }
  return { pts, midpoint: pts[Math.floor(segments / 2)] };
}

export class SituationMap {
  constructor(containerId, { onSelectEvent }) {
    this.onSelectEvent = onSelectEvent;
    this.map = L.map(containerId, {
      center: REGION_VIEWS.all.center,
      zoom: REGION_VIEWS.all.zoom,
      minZoom: 2,
      maxZoom: 12,
      zoomSnap: 1,
      zoomControl: false,
      worldCopyJump: true
    });

    L.control.zoom({ position: "bottomleft" }).addTo(this.map);

    this.baseTileLayer = L.tileLayer(TILE_LAYERS.dark.base, {
      attribution: "Tiles &copy; Esri &mdash; World Gray Canvas",
      maxZoom: 16
    }).addTo(this.map);

    this.refTileLayer = L.tileLayer(TILE_LAYERS.dark.ref, {
      maxZoom: 16,
      opacity: 0.72,
      pane: "overlayPane"
    }).addTo(this.map);

    this.eventLayer = L.layerGroup().addTo(this.map);
    this.linksLayer = L.layerGroup().addTo(this.map);
    this.chokepointsLayer = L.layerGroup().addTo(this.map);

    this.markersById = new Map();
    this.selectedEventId = null;
    this.showLinks = true;
    this.showChokepoints = true;
  }

  setTheme(theme) {
    const cfg = theme === "light" ? TILE_LAYERS.light : TILE_LAYERS.dark;
    this.baseTileLayer.setUrl(cfg.base);
    this.refTileLayer.setUrl(cfg.ref);
  }

  invalidate() {
    setTimeout(() => this.map.invalidateSize(), 60);
  }

  flyToRegion(region) {
    const target = REGION_VIEWS[region] || REGION_VIEWS.all;
    this.map.flyTo(target.center, target.zoom, { duration: 0.75 });
  }

  flyToEvent(ev, zoom = 6) {
    if (!ev) return;
    this.selectedEventId = ev.id;
    this.highlightSelectedMarker();
    this.map.flyTo([ev.lat, ev.lng], Math.max(this.map.getZoom(), zoom), { duration: 0.65 });
  }

  focusConnection(conn, lang = "ar") {
    if (!conn) return;
    if (!this.showLinks) {
      this.setLinksVisible(true);
    }
    const bounds = L.latLngBounds(
      [conn.from_lat, conn.from_lng],
      [conn.to_lat, conn.to_lng]
    ).pad(0.35);
    this.map.flyToBounds(bounds, { duration: 0.8, maxZoom: 6 });

    const { midpoint } = buildCurvedArcPoints(conn.from_lat, conn.from_lng, conn.to_lat, conn.to_lng);
    this.openConnectionPopup(conn, midpoint, lang);
  }

  setLinksVisible(visible) {
    this.showLinks = visible;
    if (visible) {
      if (!this.map.hasLayer(this.linksLayer)) this.linksLayer.addTo(this.map);
    } else if (this.map.hasLayer(this.linksLayer)) {
      this.map.removeLayer(this.linksLayer);
    }
  }

  setChokepointsVisible(visible) {
    this.showChokepoints = visible;
    if (visible) {
      if (!this.map.hasLayer(this.chokepointsLayer)) this.chokepointsLayer.addTo(this.map);
    } else if (this.map.hasLayer(this.chokepointsLayer)) {
      this.map.removeLayer(this.chokepointsLayer);
    }
  }

  highlightSelectedMarker() {
    for (const [id, marker] of this.markersById.entries()) {
      const el = marker.getElement();
      if (!el) continue;
      const inner = el.querySelector(".marsad-marker");
      if (inner) {
        inner.classList.toggle("selected", id === this.selectedEventId);
      }
    }
  }

  renderEvents(events, lang = "ar") {
    this.eventLayer.clearLayers();
    this.markersById.clear();
    const t = DICT[lang] || DICT.ar;

    for (const ev of events) {
      const sev = Math.max(1, Math.min(5, Number(ev.severity) || 2));
      const size = sev === 5 ? 24 : sev === 4 ? 20 : 16;
      const isSelected = ev.id === this.selectedEventId;
      const pulseMarkup = sev >= 4 ? `<span class="marsad-marker-pulse"></span>` : "";

      const icon = L.divIcon({
        className: "",
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
        html: `<div class="marsad-marker marker-sev-${sev}${isSelected ? " selected" : ""}" data-event-id="${escapeHtml(ev.id)}">${pulseMarkup}<span class="marsad-marker-dot"></span></div>`
      });

      const marker = L.marker([ev.lat, ev.lng], {
        icon,
        zIndexOffset: sev * 100
      });

      const title = lang === "ar" ? ev.title_ar : ev.title_en;
      const loc = lang === "ar" ? ev.location_ar : ev.location_en;
      const tier = getEventTier(ev);
      const corrCount = getCorroborationCount(ev);
      const corrText = t.corroborationShort(corrCount);
      const ksaShort =
        lang === "ar" && ev.publishedTimeKsaShort
          ? ev.publishedTimeKsaShort
          : formatKsaClientShort(ev.publishedAtUtc || ev.published_at, lang);
      const newBadge = ev.isNewSinceLastRun
        ? `<span class="tt-map-new">${escapeHtml(t.newSinceLastRun)}</span>`
        : "";

      const tooltipHtml = `
        <div class="marsad-map-tooltip" dir="${lang === "ar" ? "rtl" : "ltr"}">
          <div class="marsad-map-tooltip-meta">
            <span class="tt-map-sev sev-${sev}">S${sev}</span>
            <span class="tt-map-tier tier-${tier.toLowerCase()}">${escapeHtml(tier)}</span>
            ${newBadge}
            <span class="tt-map-corr">${escapeHtml(corrText)}</span>
          </div>
          <div class="marsad-map-tooltip-title"><strong>${escapeHtml(loc)}</strong> — ${escapeHtml(title)}</div>
          <div class="marsad-map-tooltip-time">${escapeHtml(ksaShort)}</div>
        </div>
      `;

      marker.bindTooltip(tooltipHtml, {
        direction: "top",
        offset: [0, -10],
        opacity: 0.98,
        className: "marsad-leaflet-tooltip"
      });

      marker.on("click", () => {
        this.selectedEventId = ev.id;
        this.highlightSelectedMarker();
        this.onSelectEvent(ev);
      });

      marker.addTo(this.eventLayer);
      this.markersById.set(ev.id, marker);
    }
  }

  renderChokepoints(chokepoints, lang = "ar") {
    this.chokepointsLayer.clearLayers();
    const t = DICT[lang];

    for (const cp of chokepoints || []) {
      const elevated = cp.alert_level === "elevated";
      const icon = L.divIcon({
        className: "",
        iconSize: [20, 20],
        iconAnchor: [10, 10],
        html: `<div class="chokepoint-marker" data-chokepoint-id="${escapeHtml(cp.id)}"><span class="chokepoint-diamond${elevated ? " elevated" : ""}"></span></div>`
      });

      const marker = L.marker([cp.lat, cp.lng], { icon, zIndexOffset: 250 });
      const name = lang === "ar" ? cp.name_ar : cp.name_en;
      const flow = lang === "ar" ? cp.strategic_flow_ar : cp.strategic_flow_en;

      marker.bindPopup(`
        <div class="popup-title">◆ ${escapeHtml(name)}</div>
        <p class="popup-desc">${escapeHtml(flow)}</p>
        <div class="mono" style="font-size:0.7rem;color:var(--accent-cyan);">
          ${escapeHtml(t.chokepointLabel)} • ${escapeHtml(t.activeSignals(cp.active_events_count || 0))}
        </div>
      `);
      marker.addTo(this.chokepointsLayer);
    }
  }

  openConnectionPopup(conn, latLng, lang = "ar") {
    const t = DICT[lang];
    const label = lang === "ar" ? conn.label_ar : conn.label_en;
    const rationale = lang === "ar" ? conn.rationale_ar : conn.rationale_en;
    const fromLoc = lang === "ar" ? conn.from_location_ar : conn.from_location_en;
    const toLoc = lang === "ar" ? conn.to_location_ar : conn.to_location_en;

    const popup = L.popup({ maxWidth: 300 })
      .setLatLng(latLng)
      .setContent(`
        <div class="popup-title">✦ ${escapeHtml(label)}</div>
        <div class="mono" style="font-size:0.7rem;color:var(--accent-cyan);margin-bottom:5px;">
          ${escapeHtml(fromLoc)} ⇄ ${escapeHtml(toLoc)}
        </div>
        <p class="popup-desc">${escapeHtml(rationale)}</p>
        <div class="popup-actions">
          <button type="button" class="popup-link-btn" data-jump-event="${escapeHtml(conn.from_event_id)}">${escapeHtml(t.inspectOrigin)}: ${escapeHtml(fromLoc)}</button>
          <button type="button" class="popup-link-btn" data-jump-event="${escapeHtml(conn.to_event_id)}">${escapeHtml(t.inspectTarget)}: ${escapeHtml(toLoc)}</button>
        </div>
      `)
      .openOn(this.map);

    const container = popup.getElement();
    if (container) {
      container.querySelectorAll("[data-jump-event]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetId = btn.getAttribute("data-jump-event");
          this.map.closePopup();
          this.onSelectEvent(targetId);
        });
      });
    }
  }

  renderConnections(connections, lang = "ar") {
    this.linksLayer.clearLayers();

    for (const conn of connections || []) {
      const { pts, midpoint } = buildCurvedArcPoints(
        conn.from_lat,
        conn.from_lng,
        conn.to_lat,
        conn.to_lng
      );

      const line = L.polyline(pts, {
        color: "#06b6d4",
        weight: 2.3,
        opacity: 0.78,
        className: "ai-arc-path"
      });

      const label = lang === "ar" ? conn.label_ar : conn.label_en;
      line.bindTooltip(`✦ ${label}`, { sticky: true });
      line.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        this.openConnectionPopup(conn, e.latlng || midpoint, lang);
      });

      line.addTo(this.linksLayer);
    }
  }
}
