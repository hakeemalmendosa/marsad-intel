# Marsad Intel (مرصد) — Persistent Engineering Memory (v3.5)

## Live Production Endpoints & IDs
- **GitHub Repo:** `https://github.com/hakeemalmendosa/marsad-intel` (`main`)
- **Cloudflare Pages Live UI:** `https://marsad-intel.pages.dev` (Project: `marsad-intel`, Account: `cf1f5e9a39982cfce82575c6fa8fe411`)
- **Google Drive Folder (`Marsad Intel`):** `https://drive.google.com/drive/folders/1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A` (ID: `1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A`, Archive ID: `1vH1J2qnidT-IaANlnSdDAKWSUnVBjVKm`, Legacy_v2 ID: `1sku42geTmaXEMBjXVEW2LWNYXIpBXUfD`)
- **Google Sheets (`Marsad Intel — Live Command Sheet`):** `https://docs.google.com/spreadsheets/d/1A3ZxO2D4jUfYLSWlLkZ796Vz7JSwdL7DGOcZ8LX1_RY/edit`

## v3.5 Personal Realist Strategic Desk Architecture
- **Persona & Scope:** Private strategic advisor adopting cold political realism (Dr. Hesham Alghannam school — Gulf/Saudi security, energy pricing, Hormuz/Bab al-Mandab/Red Sea lanes). Explicitly separates «الواقع مقابل الضجيج», dissects actor incentives, distills 1 governing BLUF + 3–4 core dossiers + 3 observable 72h Signposts. No public X/Twitter threads.
- **Strict Gemini 4-Family Allowlist ONLY:** `gemini-4-carbon`, `gemini-4-neon`, `gemini-helium`, `gemini-4-hydrogen` (`MARSAD_API_TIER=free` default -> `gemini-helium` `MEDIUM` -> `HIGH` -> `XHIGH`, fallback `gemini-4-hydrogen`, `maxOutputTokens: 16384/32768`). Zero Gemini 2.x/3.x/argon anywhere.
- **Anchored Anti-Whipsaw Scoring (`scripts/lib/gemini.mjs`):** Deltas clamped strictly to `[-6, +6]` in `SCHEDULED_BRIEF` and `[-6, +12]` in `FLASH_CRISIS`, final scores `[15, 98]`. On Pass 2 failure, prior Global/Gulf scores carry forward (`scoreStatus: "carried_forward"`) — NEVER drops to heuristic `70`.
- **Self-Calibration Loop (`site/data/archive/calibration-memory.json`):** Force-grades overdue `PENDING` forecasts, caps active open forecasts at `<= 8` falsifiable calls (`actor`, `claim`, `horizonHours` 24/48/72, `falsificationCondition`), persists rolling `CalibrationLesson` rules, and injects top 12 lessons into Pass 2 & Pass 3.

## Quality, Relevance & Hybrid Watchdog Guards (`scripts/lib/`)
- **Canonical URL Fingerprinting (`schema.mjs`, `dedupe.mjs`):** Strips tracking params (`utm_*`, `fbclid`, `ref`, `ocid`) and SHA-256 hashes canonical `sourceUrl` against `events_ledger.csv` BEFORE tagging `isNewSinceLastRun`.
- **Realist Relevance Gate & GeoGuard (`scripts/lib/geoGuard.mjs`):** Drops tabloid/celebrity/Epstein/local crime/coal mines before Pass 1; validates headline-vs-coordinates (fixing Western Sahara -> Laayoune, Serbia -> Belgrade) or marks `excludeFromMap: true`.
- **Hybrid Scheduler & Zero-AI Flash Watchdog (`scripts/lib/flashDetector.mjs`):**
  - `cron: "0 * * * *"` runs `SCHEDULED_BRIEF` at `10:00 ص` (`07:00 UTC`), `03:00 م` (`12:00 UTC`), and `08:00 م` (`17:00 UTC`) KSA (deduped via `schedule-state.json`).
  - All other hours run `WATCHDOG_SILENT` (0 Gemini calls, 0 Telegram messages when quiet). Promotes to `FLASH_CRISIS` only on `>= 2` independent sources (`>= 1` T1 or `>= 2` T2) matching kinetic/chokepoint/energy triggers with 6h cooldown (`alerted-flashes.json`).

## Storage, Reports, Delivery & CI (`.github/workflows/update-intel.yml`)
- **Cumulative Ledgers (`site/data/archive/`):** `runs_history.csv` (with `run_mode`, `score_status`, `ma7_global`, `ma7_gulf`), `events_ledger.csv`, `forecasts_ledger.csv`, `cumulative-memory.json`, `calibration-memory.json`.
- **Reports (`site/reports/`):** 6-tab Arabic RTL `marsad-cumulative-intel.xlsx` (Tab 6: `06_دروس_المعايرة_الذاتية`) + geo-validated `1600×900` `marsad-map.png` (Gulf/Global + `MA7` + Run Mode badge + KSA stamp).
- **Telegram (`scripts/notify-report.mjs`):** Honors `SKIP_AI_AND_TELEGRAM=true`; **ZERO PDF/`sendDocument`**. `sendPhoto` (`marsad-map.png`, caption `<= 900` chars) + `sendMessage` HTML (3–4 dossiers, 3 72h signposts, accuracy + calibration rule, 2 inline buttons).
- **Drive Hygiene (`scripts/sync-drive.mjs`):** Syncs 10 authoritative v3.5 files (`marsad-cumulative-intel.xlsx`, `marsad-map.png`, cumulative CSVs, `cumulative-memory.json`, `calibration-memory.json`, `MEMORY.md`, `ARCHIVE_LOG.md`). Legacy v2 files archived in `Legacy_v2/`.
- **Active GitHub Secrets & Vars:** Secrets: `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GAS_DRIVE_WEBHOOK_URL`, `GAS_DRIVE_SECRET`. Repo Variable: `MARSAD_API_TIER=free`.
