# Marsad Intel — Release & Cumulative Archive Log

## v3.5.0 — 2026-12-20 (Asia/Riyadh — Personal Realist Strategic Desk)
- **Archive Cleanup Migration (`scripts/migrate-v35-archive.mjs`):** Deduplicated `events_ledger.csv` by canonical URL (**973 -> 582** rows; **391** duplicates removed), pruned **4** corrupted heuristic whipsaw fallback runs from `runs_history.csv` (**20 -> 16** clean runs with backfilled `MA7`), and expired **28** stale/vague/overflow `PENDING` forecasts as `EXPIRED_UNGRADED` (**8** active pending remaining).
- **Realist Relevance Gate, Canonical Dedupe & GeoGuard:** Added `scripts/lib/geoGuard.mjs` (dropped 155 non-strategic items & auto-corrected 10 geographic mismatches in live run `50599761216`) and canonical URL fingerprinting across `schema.mjs`/`dedupe.mjs`/`archive.mjs` (only 7 truly new events flagged in live run).
- **Hybrid 3x Daily Schedule + 24/7 Zero-AI Flash Watchdog:** Upgraded `.github/workflows/update-intel.yml` to `cron: "0 * * * *"` with `run_mode` dispatch (`auto`|`scheduled`|`watchdog`|`flash`) and `scripts/lib/flashDetector.mjs` (`10:00 ص`, `03:00 م`, `08:00 م` KSA scheduled briefs; silent 0-AI watchdog all other hours with 6h flash cooldown).
- **Realist Persona, Anchored Anti-Whipsaw & Self-Calibration:** Upgraded `scripts/lib/gemini.mjs` to Dr. Hesham Alghannam realist private-advisor prose, bounded deltas (`[-6,+6]` scheduled / `[-6,+12]` flash), `carried_forward` anti-fallback (never drops to `70`), overdue forecast force-grading, and rolling `calibration-memory.json` lessons. Live run `50599761216` ran 3-pass `gemini-helium` (`MEDIUM` -> `HIGH` -> `XHIGH`, `free_gen4`), recording **Gulf 89/100 (MA7=92, Δ 0)** and **Global 83/100 (MA7=81, Δ -1)** with **0 rejected URLs**.
- **6-Tab Cumulative Excel, Tactical Map, Telegram Memo & Drive Hygiene:** Added Tab 6 (`06_دروس_المعايرة_الذاتية`), upgraded `marsad-map.png` (`1600×900`) with Run Mode + MA7 + geo-validated pins, rebuilt Telegram into private realist memo (`sendPhoto` 864-char caption + HTML briefing, 0 PDF), archived 3 legacy v2 Drive files into `Legacy_v2/` (`1sku42geTmaXEMBjXVEW2LWNYXIpBXUfD`), and verified 10-file automated Drive webhook sync + 0 app console errors on `https://marsad-intel.pages.dev`.

## v3.0.1 — 2026-12-19 (Asia/Riyadh Afternoon)
- **Eliminated Paid-Tier 429 Retries:** Set GitHub Actions variable `MARSAD_API_TIER=free` and updated `.github/workflows/update-intel.yml` to read `vars.MARSAD_API_TIER || secrets.MARSAD_API_TIER || 'free'` so runs route directly to `gemini-helium` (`MEDIUM` -> `HIGH` -> `XHIGH`) with zero `gemini-4-neon` 429 failures.
- **KSA Timestamp Audit & Hardening:** Upgraded `scripts/schema.mjs` & `site/js/i18n.js` to canonical `Intl.DateTimeFormat(..., { timeZone: "Asia/Riyadh" })`, switched `meta.updated_at` to exact publish completion time (`completedAt`), and added morning/afternoon/noon/midnight unit tests.
- **Google Drive Webhook Sync:** Configured `GAS_DRIVE_WEBHOOK_URL` and `GAS_DRIVE_SECRET` on GitHub Secrets and verified live automated webhook sync.

## v3.0.0 — 2026-12-19 (Asia/Riyadh)
- **Upgrade Summary:** Migrated to strict Gemini 4-only 3-pass sequential pipeline (`gemini-helium`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`), strict provenance & KSA timestamps (`Asia/Riyadh`), SHA-256 delta fingerprinting, deterministic post-AI URL gatekeeper, true append-only cumulative archive, 5-tab Arabic RTL cumulative Excel (`marsad-cumulative-intel.xlsx`), phone-readable `1600×900` tactical map (`marsad-map.png`), and Telegram image-first `sendPhoto` + HTML `sendMessage` delivery (zero PDF spam).
- **Historical Bootstrap:** Seeded longitudinal ledgers from 10 days of existing daily archives (`2026-12-09.json` through `2026-12-18.json`).

## v2.2.0 — 2026-12-09
- Hardened model fallback/pacing, switched Telegram off PDF auto-download to structured HTML message, verified live Cloudflare deploy & workflow `active` status.

## v2.0.0 / v2.1.0 — 2026-12-09
- Added Western & Arab think-tank tier, 4-lens strategic synthesis, self-calibrating memory, automated PDF/Excel/Map reports, and initial Google Drive/Sheets/Docs provisioning.
