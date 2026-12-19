export const UTF8_BOM = "\uFEFF";

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NUMERIC_LITERAL_RE = /^-?\d+(\.\d+)?$/;

export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  let str = String(value).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trimmed = str.trimStart();
  // Exempt pure negative/positive numeric coordinates (e.g. -71.0589) while blocking formulas like -1+1 or =CMD
  if (FORMULA_PREFIX_RE.test(trimmed) && !NUMERIC_LITERAL_RE.test(str.trim())) {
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
    "primary_url",
    "source_tier",
    "published_at_ksa",
    "age_minutes",
    "corroboration_count",
    "is_new_since_last_run",
    "fingerprint"
  ];

  const rows = [headers.map(sanitizeCsvCell).join(",")];
  for (const ev of events || []) {
    const sourceNames = (ev.sources || []).map((s) => s.source_en || s.source_ar).join(" | ");
    const primaryUrl = ev.sourceUrl || ev.sources?.[0]?.url || "";
    const corroborationCount =
      ev.corroborationCount ?? ev.source_count ?? (ev.sources?.length ?? 0);
    const sourceTier = ev.sourceTier || ev.sources?.[0]?.sourceTier || "T2";
    const publishedAtKsa = ev.publishedAtKsa || "";
    const ageMinutes =
      ev.ageMinutes !== undefined && ev.ageMinutes !== null ? ev.ageMinutes : "";
    const isNew =
      ev.isNewSinceLastRun === undefined ? "" : ev.isNewSinceLastRun ? "true" : "false";
    const fingerprint = ev.fingerprint || "";

    const row = [
      ev.id,
      ev.publishedAtUtc || ev.published_at,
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
      ev.source_count || corroborationCount,
      sourceNames,
      primaryUrl,
      sourceTier,
      publishedAtKsa,
      ageMinutes,
      corroborationCount,
      isNew,
      fingerprint
    ];
    rows.push(row.map(sanitizeCsvCell).join(","));
  }
  return UTF8_BOM + rows.join("\r\n") + "\r\n";
}
