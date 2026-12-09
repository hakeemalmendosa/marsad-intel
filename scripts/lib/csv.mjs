export const UTF8_BOM = "\uFEFF";

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return "";
  let str = String(value).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (FORMULA_PREFIX_RE.test(str.trimStart())) {
    str = `'${str}`;
  }
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, "\"\"")}"`;
  }
  return str;
}

export function eventsToCsv(events) {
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

  const rows = [headers.map(sanitizeCsvCell).join(",")];
  for (const ev of events || []) {
    const sourceNames = (ev.sources || []).map((s) => s.source_en || s.source_ar).join(" | ");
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
      sourceNames,
      primaryUrl
    ];
    rows.push(row.map(sanitizeCsvCell).join(","));
  }
  return UTF8_BOM + rows.join("\r\n") + "\r\n";
}
