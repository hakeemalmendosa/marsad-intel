# Marsad Intel (مرصد) — Persistent Engineering Memory (v5.0.1)

## Live Production Endpoints & IDs
- **GitHub Repo:** `https://github.com/hakeemalmendosa/marsad-intel` (`main`)
- **Cloudflare Pages Live UI:** `https://marsad-intel.pages.dev` (Project: `marsad-intel`, Account: `cf1f5e9a39982cfce82575c6fa8fe411`)
- **Google Drive Folder (`Marsad Intel`):** `https://drive.google.com/drive/folders/1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A` (ID: `1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A`, Archive ID: `1vH1J2qnidT-IaANlnSdDAKWSUnVBjVKm`, Legacy_v2 ID: `1sku42geTmaXEMBjXVEW2LWNYXIpBXUfD`)
- **Google Sheets (`Marsad Intel — Live Command Sheet`):** `https://docs.google.com/spreadsheets/d/1A3ZxO2D4jUfYLSWlLkZ796Vz7JSwdL7DGOcZ8LX1_RY/edit`

## v5.0.1 Strategic Realism, Hard Signals, High-IQ Resilience & Drive Oversight
- **Hard Signals Ingestion (`scripts/lib/hardSignals.mjs`):** Keyless public JSON telemetry (`straits.live/status`, `/api/v1/chokepoints`, `/api/v1/markets?limit=15`, plus `americasoilwatch.com/api/v1/brent` & `/wti` backup failover) with `8s` timeouts, deterministic `divergence_flags`, and consistent separated AIS/UKMTO labels (`🚢 هرمز: 3 عبور AIS (4%) • UKMTO: 20%`).
- **Institutional Strategic Realism Doctrine (`docs/STRATEGIC_DOCTRINE.md`, `scripts/lib/doctrine.mjs`):** 5 mandatory analytical lenses, Anti-Slop ban list, and 2 Arabic few-shot gold anchors (strictly institutional, zero persona impersonation).
- **4 Living Regional Dossiers (`site/data/dossiers/*.json`, `scripts/lib/dossiers.mjs`):** `<= 500`-word dossiers (`iran-hormuz`, `yemen-redsea`, `levant-axis`, `gcc-power-balance`) with anti-rumor corroboration gate, `<= 35`-word shifts, and 10-entry cap.
- **Smart Prompt Compression & High-IQ-Only Failover (`scripts/lib/v5Engine.mjs`):** Compresses live input from `11,148` → **`~5,500` tokens** (`<= 7,000` target, `8,000` ceiling) using top 22 ranked tabular events + top 2 matched regional dossiers + `<= 120`-word GCC summary. Strictly blocks weak/toy models (`flash-lite`, `1.7b`–`9b`, `openrouter/free`). Fail-fast on RPD/upstream `429` (`0` retries), max `1` retry (`4s`) on `503`, `115s` Gemini timeout, `90s` OpenRouter timeout, `5.5m` AI phase budget, and post-generation `validateAnalyticalQuality` gate:
  - Tier 1: `GEMINI_PRIMARY_MODEL || 'gemini-4-hydrogen'`
  - Tier 2: `GEMINI_FALLBACK_MODELS` (`['gemini-3.8-flash', 'gemini-3.6-flash']`)
  - Tier 3 (OpenRouter Free High-IQ Rotation when `OPENROUTER_API_KEY` set): `z-ai/glm-5.3:free` → `nvidia/nemotron-3-ultra-550b-a55b:free` → `prime-intellect/intellect-4:free` → `google/gemma-4-31b-it:free` → `nvidia/nemotron-3.5-super-vl:free`.
  - Total-Failure Kill-Switch preserved (`ai_failed=true`, zero slop, zero Telegram spam).
- **Google Drive Full-Lifecycle Oversight (`scripts/sync-drive.mjs`):** Enforces `redactSecrets()` before upload, maintains append-only `00_CONTROL_TOWER_INDEX.md` + `performance-log.jsonl`, and syncs standardized folders `01_Foundation_&_Architecture/` through `05_Deliverables_&_Outputs/` via `node scripts/sync-drive.mjs --archive-session` (local `gdrive` CLI) and CI webhook.
- **Calibration `0%` Bug Fix (`scripts/notify-report.mjs`, `site/js/app.js`):** Suppresses `0%` whenever `v4Graded < 5` (`بناء سجل v5 (X/5 مقيّم)`).

## Inherited v4.0 Core Guarantees & CI (`.github/workflows/update-intel.yml`)
- **Zero AI Math / Single Source of Truth (`scripts/schema.mjs`, `scripts/ingest.mjs`):** Deterministic `computeCanonicalMetrics` locks all counts, scores, 7-day averages/deltas, and alert gating BEFORE AI synthesis.
- **GeoGuard Word-Boundary, Impact-First Geolocation & Zero-Drift Map Pins (`geoGuard.mjs`, `generate-reports.mjs`):** Exact anchor dots + short SVG leader lines (`<= 42px`), cross-lingual 12h clustering, 100% Arabic Top-5 enforcement, and RTL bidi isolation.
- **Lean 3x/Day + Catch-Up CI (`.github/workflows/update-intel.yml`):** `5 7,12,17 * * *` + `35 8,13,18 * * *` (`CATCHUP_ONLY=true`), Node 24 (`actions@v5`), `timeout-minutes: 12`, `dry_run` mode, and `$GITHUB_STEP_SUMMARY`.
- **Verification Suites:** `npm test` (21/21) + `npm run test:v4` (6/6) + `npm run test:v5` (6/6).
- **Active GitHub Secrets & Vars:** Secrets: `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GAS_DRIVE_WEBHOOK_URL`, `GAS_DRIVE_SECRET`, optional `GROQ_API_KEY`. Repo Variables: `MARSAD_API_TIER=free`, `GEMINI_PRIMARY_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_FALLBACK_MODELS`, `OPENROUTER_MODEL`, `OPENROUTER_MODELS`.


