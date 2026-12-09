const UTF8_BOM = "\uFEFF";
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NUMERIC_LITERAL_RE = /^-?\d+(\.\d+)?$/;

export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  let str = String(value).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (FORMULA_PREFIX_RE.test(str.trimStart()) && !NUMERIC_LITERAL_RE.test(str.trim())) {
    str = `'${str}`;
  }
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, "\"\"")}"`;
  }
  return str;
}

export function buildCsvContent(events) {
  const headers = [
    "id",
    "published_at",
    "severity",
    "category",
    "region",
    "location_ar",
    "location_en",
    "lat",
    "lng",
    "title_ar",
    "title_en",
    "summary_ar",
    "summary_en",
    "source_count",
    "sources",
    "primary_url"
  ];
  const lines = [headers.map(sanitizeCsvCell).join(",")];
  for (const ev of events || []) {
    const sourcesStr = (ev.sources || []).map((s) => s.source_en || s.source_ar).join(" | ");
    const primaryUrl = ev.sources?.[0]?.url || "";
    const row = [
      ev.id,
      ev.published_at,
      ev.severity,
      ev.category,
      ev.region,
      ev.location_ar,
      ev.location_en,
      ev.lat,
      ev.lng,
      ev.title_ar,
      ev.title_en,
      ev.summary_ar,
      ev.summary_en,
      ev.source_count || (ev.sources?.length ?? 0),
      sourcesStr,
      primaryUrl
    ];
    lines.push(row.map(sanitizeCsvCell).join(","));
  }
  return UTF8_BOM + lines.join("\r\n") + "\r\n";
}

function triggerDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadFilteredCsv(events) {
  const stamp = new Date().toISOString().slice(0, 10);
  const csv = buildCsvContent(events);
  triggerDownload(csv, `marsad-intel-${stamp}.csv`, "text/csv;charset=utf-8;");
}

export function downloadFilteredJson(events, meta = {}) {
  const stamp = new Date().toISOString().slice(0, 10);
  const payload = {
    exported_at: new Date().toISOString(),
    count: events.length,
    meta,
    events
  };
  triggerDownload(
    JSON.stringify(payload, null, 2),
    `marsad-intel-${stamp}.json`,
    "application/json;charset=utf-8;"
  );
}
