# Marsad Intel (مرصد) — Persistent Engineering Memory (v3.5.1)

## Live Production Endpoints & IDs
- **GitHub Repo:** `https://github.com/hakeemalmendosa/marsad-intel` (`main`)
- **Cloudflare Pages Live UI:** `https://marsad-intel.pages.dev` (Project: `marsad-intel`, Account: `cf1f5e9a39982cfce82575c6fa8fe411`)
- **Google Drive Folder (`Marsad Intel`):** `https://drive.google.com/drive/folders/1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A` (ID: `1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A`, Archive ID: `1vH1J2qnidT-IaANlnSdDAKWSUnVBjVKm`, Legacy_v2 ID: `1sku42geTmaXEMBjXVEW2LWNYXIpBXUfD`)
- **Google Sheets (`Marsad Intel — Live Command Sheet`):** `https://docs.google.com/spreadsheets/d/1A3ZxO2D4jUfYLSWlLkZ796Vz7JSwdL7DGOcZ8LX1_RY/edit`

## v3.5.1 Personal Realist Strategic Desk Architecture
- **Persona & Scope:** Private strategic advisor adopting cold political realism (Dr. Hesham Alghannam school — Gulf/Saudi security, energy pricing, Hormuz/Bab al-Mandab/Red Sea lanes). Distills 1 governing BLUF + 3 core dossiers (`4` only on `FLASH_CRISIS`) + 3 crisp 72h Signposts. No public X/Twitter threads.
- **Strict Gemini 4-Family Allowlist ONLY:** `gemini-4-carbon`, `gemini-4-neon`, `gemini-helium`, `gemini-4-hydrogen` (`MARSAD_API_TIER=free` default -> `gemini-helium` `MEDIUM` -> `HIGH` -> `XHIGH`, fallback `gemini-4-hydrogen`, `maxOutputTokens: 16384/32768`). Zero Gemini 2.x/3.x/argon anywhere.
- **Anchored Anti-Whipsaw & AI-Only Arcs (`scripts/lib/gemini.mjs`):** Deltas clamped to `[-6, +6]` (`SCHEDULED_BRIEF`) / `[-6, +12]` (`FLASH_CRISIS`), final scores `[15, 98]`, carry-forward on failure (never drops to `70`). Zero heuristic template causal arcs (only verified deduplicated AI arcs). Pass 3 applies factual corrections to BOTH Arabic & English fields.
- **Self-Calibration & Forecast Cap (`scripts/lib/archive.mjs`, `calibration-memory.json`):** Force-grades overdue `PENDING` forecasts, rejects any new `PENDING` forecast missing `actor` or `falsificationCondition`, purges legacy filler, and enforces hard cap `<= 8` active `PENDING` forecasts AFTER every run.

## Quality, Canonicalization, GeoGuard & Hybrid Watchdog (`scripts/lib/`)
- **Canonical URL & Source Outlet Dedupe (`schema.mjs`, `dedupe.mjs`, `archive.mjs`, `flashDetector.mjs`):** SHA-256 canonical URL fingerprinting + `canonicalSourceKey` mapping every EN/AR outlet alias and domain (e.g. `Sky News Arabia` / `سكاي نيوز عربية` -> `skynewsarabia`) to ONE canonical outlet so corroboration counts and Flash triggers never double-count the same outlet.
- **Tightened Relevance Gate, Media-Strip GeoGuard & Distinct Top-5 (`geoGuard.mjs`, `geo.mjs`, `dedupe.mjs`):** Positive strategic-relevance score (`>= 2`) + explicit blocks on restaurant bankruptcies, Sellafield cleanup, Nigeria grid outages, Cuba solar, and tabloid/crime noise. Strips media names (`NYT`, `Washington Post`, `London-based`, etc.) before location matching (`NYT -> Serbia` maps strictly to `Belgrade`). `selectDistinctTopHotspots` guarantees 5 distinct real-world incidents on `marsad-map.png`.
- **Hybrid Scheduler & Zero-AI Flash Watchdog (`flashDetector.mjs`):** `cron: "0 * * * *"` runs `SCHEDULED_BRIEF` at `10:00 ص` / `03:00 م` / `08:00 م` KSA (`07/12/17 UTC`); other hours run 0-AI `WATCHDOG_SILENT` with `FLASH_CRISIS` promotion on `>= 2` canonical independent outlets (6h cooldown).

## Storage, Reports, Airy Mobile Telegram & CI (`.github/workflows/update-intel.yml`)
- **Cumulative Ledgers (`site/data/archive/`):** `runs_history.csv` (`run_mode`, `score_status`, `ma7_global`, `ma7_gulf`), `events_ledger.csv`, `forecasts_ledger.csv`, `cumulative-memory.json`, `calibration-memory.json`.
- **Reports (`site/reports/`):** 6-tab Arabic RTL `marsad-cumulative-intel.xlsx` (Tab 6: `06_دروس_المعايرة_الذاتية`) + `1600×900` `marsad-map.png` (5 distinct geo-validated hotspots + MA7 + KSA stamp).
- **Airy Mobile Telegram (`scripts/notify-report.mjs`):** **ZERO PDF/`sendDocument`**. `sendPhoto` (`marsad-map.png`, caption `<= 450` chars, no redundant hotspot list) + single `sendMessage` HTML (`<= 2,200` chars, 3 dossiers / 4 on flash, `1️⃣-3️⃣`, `الواقع` / `أثر الخليج` / `🔗` link + 12h KSA time, `🎯 تراقبه خلال 72 ساعة`, 1-line `📊 المعايرة`, 2 inline buttons).
- **Drive Hygiene (`scripts/sync-drive.mjs`):** Syncs 10 authoritative files (`marsad-cumulative-intel.xlsx`, `marsad-map.png`, cumulative CSVs, `cumulative-memory.json`, `calibration-memory.json`, `MEMORY.md`, `ARCHIVE_LOG.md`). Legacy v2 files archived in `Legacy_v2/`.
- **Active GitHub Secrets & Vars:** Secrets: `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GAS_DRIVE_WEBHOOK_URL`, `GAS_DRIVE_SECRET`. Repo Variable: `MARSAD_API_TIER=free`.
