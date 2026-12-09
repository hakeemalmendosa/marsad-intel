import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPORTS_DIR = join(__dirname, "..", "site", "reports");

const REPORT_FILES = [
  { name: "marsad-latest-brief.pdf", mimeType: "application/pdf" },
  {
    name: "marsad-latest-data.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  },
  { name: "marsad-map.png", mimeType: "image/png" }
];

export async function syncReportsToDrive({
  webhookUrl = process.env.GAS_DRIVE_WEBHOOK_URL || "",
  secret = process.env.GAS_DRIVE_SECRET || "",
  reportsDir = REPORTS_DIR,
  fetchImpl = fetch
} = {}) {
  if (!webhookUrl || !secret) {
    console.log(
      "[Marsad Drive Sync] Skipped: GAS_DRIVE_WEBHOOK_URL or GAS_DRIVE_SECRET not configured (optional)."
    );
    return { skipped: true, ok: true, reason: "env_not_configured" };
  }

  const filesPayload = [];
  for (const spec of REPORT_FILES) {
    const fp = join(reportsDir, spec.name);
    if (!existsSync(fp)) continue;
    filesPayload.push({
      name: spec.name,
      mimeType: spec.mimeType,
      base64: readFileSync(fp).toString("base64")
    });
  }

  if (filesPayload.length === 0) {
    console.log("[Marsad Drive Sync] Skipped: no generated report files found.");
    return { skipped: true, ok: true, reason: "no_report_files" };
  }

  const now = new Date();
  const stamp = `${now.toISOString().slice(0, 10)}_${String(now.getUTCHours()).padStart(2, "0")}00`;

  const res = await fetchImpl(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      secret,
      timestamp_prefix: stamp,
      files: filesPayload
    }),
    signal: AbortSignal.timeout(45000)
  });

  const text = await res.text();
  let parsed = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text.slice(0, 200) };
  }

  if (!res.ok || parsed.ok === false) {
    throw new Error(`Drive webhook sync failed (HTTP ${res.status}): ${JSON.stringify(parsed)}`);
  }

  console.log(
    `[Marsad Drive Sync] Synced ${filesPayload.length} reports to Google Drive (${parsed.folderUrl || "ok"}).`
  );
  return { skipped: false, ok: true, ...parsed };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  syncReportsToDrive().catch((err) => {
    console.error("[Marsad Drive Sync] Error:", err.message);
    process.exitCode = 1;
  });
}
