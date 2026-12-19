# Marsad Intel — Release & Cumulative Archive Log

## v3.0.1 — 2026-12-19 (Asia/Riyadh Afternoon)
- **Eliminated Paid-Tier 429 Retries:** Set GitHub Actions variable `MARSAD_API_TIER=free` and updated `.github/workflows/update-intel.yml` to read `vars.MARSAD_API_TIER || secrets.MARSAD_API_TIER || 'free'` so runs route directly to `gemini-helium` (`MEDIUM` -> `HIGH` -> `XHIGH`) with zero `gemini-4-neon` 429 failures.
- **KSA Timestamp Audit & Hardening:** Confirmed earlier `04:57 ص` stamp came from the `01:57 UTC` run (and Drive files weren't updated since `02:08 UTC` because optional `GAS_DRIVE_WEBHOOK_URL` secret is unset); upgraded `scripts/schema.mjs` & `site/js/i18n.js` to canonical `Intl.DateTimeFormat(..., { timeZone: "Asia/Riyadh" })`, switched `meta.updated_at` to exact publish completion time (`completedAt`), and added morning (`09:00 ص`) / afternoon (`02:30 م`) / noon / midnight unit tests.
- **Google Drive Sync Audit:** Verified `scripts/google-drive-webhook.gs` & `scripts/sync-drive.mjs` are aligned for all 9 v3.0 files (`marsad-cumulative-intel.xlsx`, `marsad-map.png`, cumulative CSVs/JSON/MD), synced latest afternoon artifacts directly via `gdrive` CLI, and noted `GAS_DRIVE_WEBHOOK_URL`/`GAS_DRIVE_SECRET` are not yet set in GitHub Secrets.

## v3.0.0 — 2026-12-19 (Asia/Riyadh)
- **Upgrade Summary:** Migrated to strict Gemini 4-only 3-pass sequential pipeline (`gemini-helium`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`), strict provenance & KSA timestamps (`Asia/Riyadh`), SHA-256 delta fingerprinting, deterministic post-AI URL gatekeeper, true append-only cumulative archive (`runs_history.csv`, `events_ledger.csv`, `forecasts_ledger.csv`, `cumulative-memory.json`), 5-tab Arabic RTL cumulative Excel (`marsad-cumulative-intel.xlsx`), phone-readable `1600×900` tactical map (`marsad-map.png`), and Telegram image-first `sendPhoto` + HTML `sendMessage` delivery (zero PDF spam).
- **Historical Bootstrap:** Seeded longitudinal ledgers from 10 days of existing daily archives (`2026-12-09.json` through `2026-12-18.json`) → 11 cumulative runs & 607 deduplicated verified events preserved without wiping history.
- **Google Drive Sync:** Synced `marsad-cumulative-intel.xlsx`, `marsad-map.png`, cumulative CSVs, `docs/MEMORY.md`, and `docs/ARCHIVE_LOG.md` into `Marsad Intel` (`1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A`).

## v2.2.0 — 2026-12-09
- Hardened model fallback/pacing, switched Telegram off PDF auto-download to structured HTML message, verified live Cloudflare deploy & workflow `active` status (`cron: "17 * * * *"`).

## v2.0.0 / v2.1.0 — 2026-12-09
- Added Western & Arab think-tank tier, 4-lens strategic synthesis, self-calibrating memory, automated PDF/Excel/Map reports, and initial Google Drive/Sheets/Docs provisioning.
