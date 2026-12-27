import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ARCHIVE_DIR, REPORTS_DIR, ROOT_DIR } from "./schema.mjs";

const DOCS_DIR = join(ROOT_DIR, "docs");

export function buildDriveSyncManifest({
  reportsDir = REPORTS_DIR,
  archiveDir = ARCHIVE_DIR,
  docsDir = DOCS_DIR
} = {}) {
  return [
    {
      name: "marsad-cumulative-intel.xlsx",
      path: join(reportsDir, "marsad-cumulative-intel.xlsx"),
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      archive: true
    },
    {
      name: "marsad-map.png",
      path: join(reportsDir, "marsad-map.png"),
      mimeType: "image/png",
      archive: true
    },
    {
      name: "latest.csv",
      path: join(archiveDir, "latest.csv"),
      mimeType: "text/csv; charset=utf-8",
      archive: false
    },
    {
      name: "runs_history.csv",
      path: join(archiveDir, "runs_history.csv"),
      mimeType: "text/csv; charset=utf-8",
      archive: false
    },
    {
      name: "events_ledger.csv",
      path: join(archiveDir, "events_ledger.csv"),
      mimeType: "text/csv; charset=utf-8",
      archive: false
    },
    {
      name: "forecasts_ledger.csv",
      path: join(archiveDir, "forecasts_ledger.csv"),
      mimeType: "text/csv; charset=utf-8",
      archive: false
    },
    {
      name: "cumulative-memory.json",
      path: join(archiveDir, "cumulative-memory.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false
    },
    {
      name: "calibration-memory.json",
      path: join(archiveDir, "calibration-memory.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false
    },
    {
      name: "hard-signals-history.json",
      path: join(archiveDir, "hard-signals-history.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false
    },
    {
      name: "dossier-iran-hormuz.json",
      path: join(ROOT_DIR, "site/data/dossiers/iran-hormuz.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false
    },
    {
      name: "dossier-yemen-redsea.json",
      path: join(ROOT_DIR, "site/data/dossiers/yemen-redsea.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false
    },
    {
      name: "dossier-levant-axis.json",
      path: join(ROOT_DIR, "site/data/dossiers/levant-axis.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false
    },
    {
      name: "dossier-gcc-power-balance.json",
      path: join(ROOT_DIR, "site/data/dossiers/gcc-power-balance.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false
    },
    {
      name: "MEMORY.md",
      path: join(docsDir, "MEMORY.md"),
      mimeType: "text/markdown; charset=utf-8",
      archive: false
    },
    {
      name: "ARCHIVE_LOG.md",
      path: join(docsDir, "ARCHIVE_LOG.md"),
      mimeType: "text/markdown; charset=utf-8",
      archive: false
    }
  ];
}

export async function syncReportsToDrive({
  webhookUrl = process.env.GAS_DRIVE_WEBHOOK_URL || "",
  secret = process.env.GAS_DRIVE_SECRET || "",
  reportsDir = REPORTS_DIR,
  archiveDir = ARCHIVE_DIR,
  docsDir = DOCS_DIR,
  fetchImpl = fetch
} = {}) {
  if (!webhookUrl || !secret) {
    console.log(
      "[Marsad Drive Sync] Skipped: GAS_DRIVE_WEBHOOK_URL or GAS_DRIVE_SECRET not configured (optional)."
    );
    return { skipped: true, ok: true, reason: "env_not_configured" };
  }

  const manifest = buildDriveSyncManifest({ reportsDir, archiveDir, docsDir });
  const filesPayload = [];
  for (const spec of manifest) {
    if (!existsSync(spec.path)) continue;
    filesPayload.push({
      name: spec.name,
      mimeType: spec.mimeType,
      archive: Boolean(spec.archive),
      base64: readFileSync(spec.path).toString("base64")
    });
  }

  if (filesPayload.length === 0) {
    console.log("[Marsad Drive Sync] Skipped: no report or cumulative archive files found.");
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
    `[Marsad Drive Sync] Synced ${filesPayload.length} files (${filesPayload.map((f) => f.name).join(", ")}) to Google Drive (${parsed.folderUrl || "ok"}).`
  );
  return { skipped: false, ok: true, syncedCount: filesPayload.length, ...parsed };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  syncReportsToDrive().catch((err) => {
    console.error("[Marsad Drive Sync] Error:", err.message);
    process.exitCode = 1;
  });
}
