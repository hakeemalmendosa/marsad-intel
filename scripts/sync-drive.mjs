import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  ARCHIVE_DIR,
  DRIVE_FOLDER_ID,
  LATEST_JSON_PATH,
  REPORTS_DIR,
  ROOT_DIR,
  formatKsaSortable
} from "./schema.mjs";

const DOCS_DIR = join(ROOT_DIR, "docs");
export const OVERSIGHT_DIR = join(ARCHIVE_DIR, "oversight");
export const CONTROL_TOWER_INDEX_NAME = "00_CONTROL_TOWER_INDEX.md";
export const PERFORMANCE_LOG_NAME = "performance-log.jsonl";

export const OVERSIGHT_FOLDERS = Object.freeze({
  FOUNDATION: "01_Foundation_&_Architecture",
  PROCESS_LOGS: "02_Process_&_Agent_Logs",
  VERIFICATION: "03_Verification_&_Tests",
  PERFORMANCE: "04_Performance_&_Monitoring",
  DELIVERABLES: "05_Deliverables_&_Outputs"
});

const CONTROL_TOWER_HEADER = `# Marsad Intel (مرصد) — Control Tower Oversight Index

Chronological ledger of automated CI runs and Antigravity engineering sessions (redacted & append-only).

| Timestamp (KSA) | Phase / Run | Status | Model & Prompt Tokens | Key Changes / Decisions | Runtime | Commit / Ref |
|---|---|---|---|---|---|---|
`;

const SECRET_ENV_KEYS = [
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "TELEGRAM_BOT_TOKEN",
  "GAS_DRIVE_SECRET",
  "GAS_DRIVE_WEBHOOK_URL",
  "CLOUDFLARE_API_TOKEN",
  "GMAIL_APP_PASSWORD",
  "GOOGLE_DRIVE_TOKEN"
];

/**
 * Mandatory Secret Redaction Guard:
 * Deterministically strips/masks all API keys, OAuth/Bearer tokens, private keys,
 * and configured environment secrets before ANY log or artifact is uploaded to Drive.
 */
export function redactSecrets(input = "", extraSecrets = []) {
  let text = String(input ?? "");
  if (!text) return "";

  // 1. Mask PEM private key blocks
  text = text.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]"
  );

  // 2. Mask known provider token formats
  text = text
    .replace(/\bAIza[0-9A-Za-z\-_]{16,}\b/g, "[REDACTED_GOOGLE_KEY]")
    .replace(/\bsk-or-v1-[0-9a-fA-F]{16,}\b/g, "[REDACTED_OPENROUTER_KEY]")
    .replace(/\bgsk_[0-9A-Za-z]{16,}\b/g, "[REDACTED_GROQ_KEY]")
    .replace(/\bgh[pousr]_[0-9A-Za-z_]{16,}\b/g, "[REDACTED_GITHUB_TOKEN]")
    .replace(/\bsk-[0-9A-Za-z\-_]{20,}\b/g, "[REDACTED_API_KEY]")
    .replace(/\bbot\d{6,}:[0-9A-Za-z_\-]{20,}\b/g, "bot[REDACTED_TELEGRAM_TOKEN]")
    .replace(/\b\d{8,11}:[0-9A-Za-z_\-]{30,}\b/g, "[REDACTED_TELEGRAM_TOKEN]")
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]{12,}/gi, "$1[REDACTED_TOKEN]")
    .replace(/([?&](?:key|token|secret|api_key)=)[^&\s"'`]+/gi, "$1[REDACTED]");

  // 3. Mask exact active env secret values (when >= 6 chars)
  const envVals = [
    ...SECRET_ENV_KEYS.map((k) => process.env[k] || ""),
    ...(Array.isArray(extraSecrets) ? extraSecrets : [])
  ]
    .map((v) => String(v || "").trim())
    .filter((v) => v.length >= 6);

  for (const secretVal of envVals) {
    text = text.split(secretVal).join("[REDACTED_SECRET]");
  }

  return text;
}

function escapeMdCell(val) {
  return redactSecrets(String(val ?? ""))
    .replace(/\|/g, "/")
    .replace(/\r?\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatKsaControlStamp(isoOrDate = new Date()) {
  const sortable = String(formatKsaSortable(isoOrDate) || "").trim();
  return /\bKSA$/i.test(sortable) ? sortable : `${sortable} KSA`;
}

/**
 * Formats 1 compact Markdown table row for `00_CONTROL_TOWER_INDEX.md`:
 * | YYYY-MM-DD HH:mm KSA | Phase/Run | Status | Model & Prompt Tokens | Key Changes / Decisions | Runtime | Commit/Ref |
 */
export function formatControlTowerRow({
  timestampKsa = formatKsaControlStamp(),
  phaseOrRun = "CI Run",
  status = "OK",
  modelAndTokens = "N/A",
  keyChanges = "—",
  runtime = "—",
  commitRef = "main"
} = {}) {
  return `| ${escapeMdCell(timestampKsa)} | ${escapeMdCell(phaseOrRun)} | ${escapeMdCell(status)} | ${escapeMdCell(modelAndTokens)} | ${escapeMdCell(keyChanges)} | ${escapeMdCell(runtime)} | ${escapeMdCell(commitRef)} |`;
}

export function appendControlTowerIndex(
  entry,
  { oversightDir = OVERSIGHT_DIR, dryRun = false } = {}
) {
  const indexPath = join(oversightDir, CONTROL_TOWER_INDEX_NAME);
  const row = formatControlTowerRow(entry);
  if (dryRun) {
    return { path: indexPath, row, written: false };
  }

  mkdirSync(oversightDir, { recursive: true });
  let content = existsSync(indexPath)
    ? readFileSync(indexPath, "utf8")
    : CONTROL_TOWER_HEADER;
  if (!content.endsWith("\n")) content += "\n";
  content += `${row}\n`;
  writeFileSync(indexPath, redactSecrets(content), "utf8");
  return { path: indexPath, row, written: true };
}

export function appendPerformanceLog(
  record,
  { oversightDir = OVERSIGHT_DIR, dryRun = false } = {}
) {
  const logPath = join(oversightDir, PERFORMANCE_LOG_NAME);
  const cleanRecord = JSON.parse(redactSecrets(JSON.stringify({
    timestamp_utc: record?.timestamp_utc || new Date().toISOString(),
    timestamp_ksa: record?.timestamp_ksa || formatKsaControlStamp(),
    version: record?.version || "5.0.1",
    phase_or_run: record?.phase_or_run || "CI",
    status: record?.status || "ok",
    duration_sec: Number(record?.duration_sec) || 0,
    prompt_tokens: Number(record?.prompt_tokens) || 0,
    model_used: String(record?.model_used || "none"),
    provider: String(record?.provider || "none"),
    failover_trace: Array.isArray(record?.failover_trace) ? record.failover_trace.slice(0, 12) : [],
    hard_signals_health: String(record?.hard_signals_health || "unknown"),
    brier_score: record?.brier_score ?? null,
    commit_ref: String(record?.commit_ref || "")
  })));

  if (dryRun) {
    return { path: logPath, record: cleanRecord, written: false };
  }

  mkdirSync(oversightDir, { recursive: true });
  const existing = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  const next = `${existing}${existing && !existing.endsWith("\n") ? "\n" : ""}${JSON.stringify(cleanRecord)}\n`;
  writeFileSync(logPath, next, "utf8");
  return { path: logPath, record: cleanRecord, written: true };
}

export function buildDriveSyncManifest({
  reportsDir = REPORTS_DIR,
  archiveDir = ARCHIVE_DIR,
  docsDir = DOCS_DIR,
  oversightDir = OVERSIGHT_DIR
} = {}) {
  return [
    {
      name: "marsad-cumulative-intel.xlsx",
      path: join(reportsDir, "marsad-cumulative-intel.xlsx"),
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      archive: true,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "marsad-map.png",
      path: join(reportsDir, "marsad-map.png"),
      mimeType: "image/png",
      archive: true,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "latest.csv",
      path: join(archiveDir, "latest.csv"),
      mimeType: "text/csv; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "runs_history.csv",
      path: join(archiveDir, "runs_history.csv"),
      mimeType: "text/csv; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.PERFORMANCE
    },
    {
      name: "events_ledger.csv",
      path: join(archiveDir, "events_ledger.csv"),
      mimeType: "text/csv; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "forecasts_ledger.csv",
      path: join(archiveDir, "forecasts_ledger.csv"),
      mimeType: "text/csv; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.PERFORMANCE
    },
    {
      name: "cumulative-memory.json",
      path: join(archiveDir, "cumulative-memory.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "calibration-memory.json",
      path: join(archiveDir, "calibration-memory.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.PERFORMANCE
    },
    {
      name: "hard-signals-history.json",
      path: join(archiveDir, "hard-signals-history.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.PERFORMANCE
    },
    {
      name: "dossier-iran-hormuz.json",
      path: join(ROOT_DIR, "site/data/dossiers/iran-hormuz.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "dossier-yemen-redsea.json",
      path: join(ROOT_DIR, "site/data/dossiers/yemen-redsea.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "dossier-levant-axis.json",
      path: join(ROOT_DIR, "site/data/dossiers/levant-axis.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "dossier-gcc-power-balance.json",
      path: join(ROOT_DIR, "site/data/dossiers/gcc-power-balance.json"),
      mimeType: "application/json; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.DELIVERABLES
    },
    {
      name: "MEMORY.md",
      path: join(docsDir, "MEMORY.md"),
      mimeType: "text/markdown; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.FOUNDATION
    },
    {
      name: "ARCHIVE_LOG.md",
      path: join(docsDir, "ARCHIVE_LOG.md"),
      mimeType: "text/markdown; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.FOUNDATION
    },
    {
      name: "STRATEGIC_DOCTRINE.md",
      path: join(docsDir, "STRATEGIC_DOCTRINE.md"),
      mimeType: "text/markdown; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.FOUNDATION
    },
    {
      name: CONTROL_TOWER_INDEX_NAME,
      path: join(oversightDir, CONTROL_TOWER_INDEX_NAME),
      mimeType: "text/markdown; charset=utf-8",
      archive: false,
      oversightFolder: ""
    },
    {
      name: PERFORMANCE_LOG_NAME,
      path: join(oversightDir, PERFORMANCE_LOG_NAME),
      mimeType: "application/x-ndjson; charset=utf-8",
      archive: false,
      oversightFolder: OVERSIGHT_FOLDERS.PERFORMANCE
    }
  ];
}

function isTextMime(mimeType = "") {
  return /text\/|json|ndjson|markdown|csv/i.test(mimeType);
}

export async function syncReportsToDrive({
  webhookUrl = process.env.GAS_DRIVE_WEBHOOK_URL || "",
  secret = process.env.GAS_DRIVE_SECRET || "",
  reportsDir = REPORTS_DIR,
  archiveDir = ARCHIVE_DIR,
  docsDir = DOCS_DIR,
  oversightDir = OVERSIGHT_DIR,
  fetchImpl = fetch
} = {}) {
  if (!webhookUrl || !secret) {
    console.log(
      "[Marsad Drive Sync] Skipped: GAS_DRIVE_WEBHOOK_URL or GAS_DRIVE_SECRET not configured (optional)."
    );
    return { skipped: true, ok: true, reason: "env_not_configured" };
  }

  const manifest = buildDriveSyncManifest({ reportsDir, archiveDir, docsDir, oversightDir });
  const filesPayload = [];
  for (const spec of manifest) {
    if (!existsSync(spec.path)) continue;
    let rawBuf;
    if (isTextMime(spec.mimeType)) {
      const redacted = redactSecrets(readFileSync(spec.path, "utf8"));
      rawBuf = Buffer.from(redacted, "utf8");
    } else {
      rawBuf = readFileSync(spec.path);
    }
    filesPayload.push({
      name: spec.name,
      mimeType: spec.mimeType,
      archive: Boolean(spec.archive),
      subfolder: spec.oversightFolder || "",
      base64: rawBuf.toString("base64")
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

// ============================================================================
// GOOGLE DRIVE FULL-LIFECYCLE OVERSIGHT ARCHIVER (`--archive-session`)
// Uses authenticated `gdrive` CLI to manage standardized folders 00–05 in 1 run.
// ============================================================================

function runGdriveJson(args) {
  const out = execFileSync("gdrive", [...args, "--json"], {
    encoding: "utf8",
    timeout: 45000,
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
  if (!out) return {};
  try {
    return JSON.parse(out);
  } catch {
    const idMatch = out.match(/\bID:\s*([A-Za-z0-9_\-]{10,})/) || out.match(/\b([A-Za-z0-9_\-]{25,})\b/);
    return { id: idMatch ? idMatch[1] : null, raw: out };
  }
}

function listDriveChildren(folderId) {
  const res = runGdriveJson(["readonly", "ls", folderId, "--max", "200"]);
  return Array.isArray(res) ? res : Array.isArray(res?.files) ? res.files : [];
}

function ensureDriveFolder(parentId, folderName, cachedChildren = null) {
  const items = cachedChildren || listDriveChildren(parentId);
  const existing = items.find(
    (f) => f?.name === folderName && String(f?.mimeType || "").includes("folder")
  );
  if (existing?.id) return existing.id;
  const created = runGdriveJson(["mutate", "mkdir", folderName, "--parent", parentId]);
  const directId = created?.id || created?.file?.id;
  if (directId) return directId;
  const refreshed = listDriveChildren(parentId);
  const hit = refreshed.find((f) => f?.name === folderName && String(f?.mimeType || "").includes("folder"));
  if (!hit?.id) throw new Error(`Failed to resolve created Drive folder ID for "${folderName}"`);
  return hit.id;
}

function upsertDriveFile({ parentId, fileName, localPath, mimeType, existingItems = null }) {
  const items = existingItems || listDriveChildren(parentId);
  const existing = items.find(
    (f) => f?.name === fileName && !String(f?.mimeType || "").includes("folder")
  );

  let uploadPath = localPath;
  let cleanupTmp = false;
  if (isTextMime(mimeType)) {
    const cleanText = redactSecrets(readFileSync(localPath, "utf8"));
    uploadPath = join(tmpdir(), `marsad-drive-${Date.now()}-${basename(fileName)}`);
    writeFileSync(uploadPath, cleanText, "utf8");
    cleanupTmp = true;
  }

  try {
    if (existing?.id) {
      const updated = runGdriveJson([
        "mutate",
        "update",
        existing.id,
        uploadPath,
        "--mime-type",
        mimeType
      ]);
      return { action: "updated", id: existing.id, name: fileName, raw: updated };
    }
    // Ensure uploaded filename matches requested fileName
    if (basename(uploadPath) !== fileName) {
      const namedTmp = join(tmpdir(), fileName);
      writeFileSync(namedTmp, readFileSync(uploadPath));
      uploadPath = namedTmp;
    }
    const created = runGdriveJson([
      "mutate",
      "upload",
      uploadPath,
      "--parent",
      parentId,
      "--mime-type",
      mimeType
    ]);
    return { action: "uploaded", id: created?.id || created?.file?.id || null, name: fileName, raw: created };
  } finally {
    if (cleanupTmp && uploadPath.startsWith(tmpdir())) {
      try {
        // leave cleanup light; tmpdir is ephemeral
      } catch {}
    }
  }
}

export function archiveSessionToDrive({
  rootFolderId = DRIVE_FOLDER_ID,
  slug = "session-update",
  phaseOrRun = "Antigravity Session",
  status = "OK",
  modelAndTokens = "N/A",
  keyChanges = "Session archived",
  runtime = "—",
  commitRef = "main",
  sessionReportPath = "",
  testLogPath = "",
  perfSummaryPath = "",
  adrSnapshotPath = "",
  oversightDir = OVERSIGHT_DIR,
  docsDir = DOCS_DIR,
  reportsDir = REPORTS_DIR
} = {}) {
  // 1. Append Control Tower index row locally first
  const indexRes = appendControlTowerIndex(
    {
      timestampKsa: formatKsaControlStamp(),
      phaseOrRun,
      status,
      modelAndTokens,
      keyChanges,
      runtime,
      commitRef
    },
    { oversightDir, dryRun: false }
  );

  // 2. Ensure standardized folders 01..05 under Marsad Intel/
  const rootItems = listDriveChildren(rootFolderId);
  const folderIds = {};
  for (const [key, folderName] of Object.entries(OVERSIGHT_FOLDERS)) {
    folderIds[key] = ensureDriveFolder(rootFolderId, folderName, rootItems);
  }

  const uploaded = [];

  // 3. Upsert 00_CONTROL_TOWER_INDEX.md in root of Marsad Intel/
  uploaded.push(
    upsertDriveFile({
      parentId: rootFolderId,
      fileName: CONTROL_TOWER_INDEX_NAME,
      localPath: indexRes.path,
      mimeType: "text/markdown",
      existingItems: rootItems
    })
  );

  // 4. Sync 01_Foundation_&_Architecture/
  const foundationItems = listDriveChildren(folderIds.FOUNDATION);
  const foundationFiles = [
    { name: "STRATEGIC_DOCTRINE.md", path: join(docsDir, "STRATEGIC_DOCTRINE.md") },
    { name: "MEMORY.md", path: join(docsDir, "MEMORY.md") },
    { name: "ARCHIVE_LOG.md", path: join(docsDir, "ARCHIVE_LOG.md") },
    ...(adrSnapshotPath && existsSync(adrSnapshotPath)
      ? [{ name: basename(adrSnapshotPath), path: adrSnapshotPath }]
      : [])
  ];
  for (const f of foundationFiles) {
    if (!existsSync(f.path)) continue;
    uploaded.push(
      upsertDriveFile({
        parentId: folderIds.FOUNDATION,
        fileName: f.name,
        localPath: f.path,
        mimeType: "text/markdown",
        existingItems: foundationItems
      })
    );
  }

  const ksaFilePrefix = formatKsaSortable().replace(" ", "_").replace(":", "-");

  // 5. Upload 02_Process_&_Agent_Logs/
  if (sessionReportPath && existsSync(sessionReportPath)) {
    const processItems = listDriveChildren(folderIds.PROCESS_LOGS);
    uploaded.push(
      upsertDriveFile({
        parentId: folderIds.PROCESS_LOGS,
        fileName: `${ksaFilePrefix}_${slug}.md`,
        localPath: sessionReportPath,
        mimeType: "text/markdown",
        existingItems: processItems
      })
    );
  }

  // 6. Upload 03_Verification_&_Tests/
  if (testLogPath && existsSync(testLogPath)) {
    const verifyItems = listDriveChildren(folderIds.VERIFICATION);
    uploaded.push(
      upsertDriveFile({
        parentId: folderIds.VERIFICATION,
        fileName: `${ksaFilePrefix}_${slug}_tests.md`,
        localPath: testLogPath,
        mimeType: "text/markdown",
        existingItems: verifyItems
      })
    );
  }

  // 7. Upload 04_Performance_&_Monitoring/
  const perfItems = listDriveChildren(folderIds.PERFORMANCE);
  const perfLogPath = join(oversightDir, PERFORMANCE_LOG_NAME);
  if (existsSync(perfLogPath)) {
    uploaded.push(
      upsertDriveFile({
        parentId: folderIds.PERFORMANCE,
        fileName: PERFORMANCE_LOG_NAME,
        localPath: perfLogPath,
        mimeType: "application/x-ndjson",
        existingItems: perfItems
      })
    );
  }
  if (perfSummaryPath && existsSync(perfSummaryPath)) {
    uploaded.push(
      upsertDriveFile({
        parentId: folderIds.PERFORMANCE,
        fileName: `${ksaFilePrefix}_${slug}_perf.md`,
        localPath: perfSummaryPath,
        mimeType: "text/markdown",
        existingItems: perfItems
      })
    );
  }

  // 8. Sync 05_Deliverables_&_Outputs/
  const delivItems = listDriveChildren(folderIds.DELIVERABLES);
  const deliverables = [
    { name: "latest.json", path: LATEST_JSON_PATH, mimeType: "application/json" },
    {
      name: "marsad-cumulative-intel.xlsx",
      path: join(reportsDir, "marsad-cumulative-intel.xlsx"),
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    },
    { name: "iran-hormuz.json", path: join(ROOT_DIR, "site/data/dossiers/iran-hormuz.json"), mimeType: "application/json" },
    { name: "yemen-redsea.json", path: join(ROOT_DIR, "site/data/dossiers/yemen-redsea.json"), mimeType: "application/json" },
    { name: "levant-axis.json", path: join(ROOT_DIR, "site/data/dossiers/levant-axis.json"), mimeType: "application/json" },
    { name: "gcc-power-balance.json", path: join(ROOT_DIR, "site/data/dossiers/gcc-power-balance.json"), mimeType: "application/json" }
  ];
  for (const d of deliverables) {
    if (!existsSync(d.path)) continue;
    uploaded.push(
      upsertDriveFile({
        parentId: folderIds.DELIVERABLES,
        fileName: d.name,
        localPath: d.path,
        mimeType: d.mimeType,
        existingItems: delivItems
      })
    );
  }

  console.log(
    `[Marsad Drive Oversight] Archived ${uploaded.length} files across 00..05 folders under Marsad Intel (${rootFolderId}).`
  );
  return { ok: true, rootFolderId, folderIds, indexRow: indexRes.row, uploaded };
}

function parseCliFlag(argv, flag) {
  const hit = argv.find((a) => a.startsWith(`--${flag}=`));
  return hit ? hit.slice(flag.length + 3) : "";
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes("--archive-session")) {
    try {
      const res = archiveSessionToDrive({
        slug: parseCliFlag(argv, "slug") || "session-update",
        phaseOrRun: parseCliFlag(argv, "phase") || "Antigravity Session",
        status: parseCliFlag(argv, "status") || "OK",
        modelAndTokens: parseCliFlag(argv, "model") || "N/A",
        keyChanges: parseCliFlag(argv, "changes") || "Oversight session archive",
        runtime: parseCliFlag(argv, "runtime") || "—",
        commitRef: parseCliFlag(argv, "commit") || "main",
        sessionReportPath: parseCliFlag(argv, "session-report"),
        testLogPath: parseCliFlag(argv, "test-log"),
        perfSummaryPath: parseCliFlag(argv, "perf-summary"),
        adrSnapshotPath: parseCliFlag(argv, "adr")
      });
      console.log(JSON.stringify({ ok: res.ok, folderIds: res.folderIds, count: res.uploaded.length, indexRow: res.indexRow }, null, 2));
    } catch (err) {
      console.error("[Marsad Drive Oversight] Error:", err.message);
      process.exitCode = 1;
    }
  } else {
    syncReportsToDrive().catch((err) => {
      console.error("[Marsad Drive Sync] Error:", err.message);
      process.exitCode = 1;
    });
  }
}
