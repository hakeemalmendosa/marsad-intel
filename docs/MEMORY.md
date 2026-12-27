# Marsad Intel (مرصد) — Persistent Engineering Memory (v5.0)

## Live Production Endpoints & IDs
- **GitHub Repo:** `https://github.com/hakeemalmendosa/marsad-intel` (`main`)
- **Cloudflare Pages Live UI:** `https://marsad-intel.pages.dev` (Project: `marsad-intel`, Account: `cf1f5e9a39982cfce82575c6fa8fe411`)
- **Google Drive Folder (`Marsad Intel`):** `https://drive.google.com/drive/folders/1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A` (ID: `1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A`, Archive ID: `1vH1J2qnidT-IaANlnSdDAKWSUnVBjVKm`, Legacy_v2 ID: `1sku42geTmaXEMBjXVEW2LWNYXIpBXUfD`)
- **Google Sheets (`Marsad Intel — Live Command Sheet`):** `https://docs.google.com/spreadsheets/d/1A3ZxO2D4jUfYLSWlLkZ796Vz7JSwdL7DGOcZ8LX1_RY/edit`

## v5.0 Strategic Realism, Hard Signals & Living Dossier Memory
- **Hard Signals Ingestion (`scripts/lib/hardSignals.mjs`):** Keyless public JSON telemetry (`straits.live/status`, `/api/v1/chokepoints`, `/api/v1/markets?limit=15`, plus `americasoilwatch.com/api/v1/brent` & `/wti` backup failover) with `8s` timeouts, deterministic `divergence_flags` (`oil_shock_flag`, `hormuz_severe_restriction`, `insurance_extreme_flag`), and rolling history in `site/data/archive/hard-signals-history.json`. Rendered as a compact Arabic strip in Telegram photo caption, `marsad-map.png`, and the Web Dashboard (`#hardSignalsBar`).
- **Institutional Strategic Realism Doctrine (`docs/STRATEGIC_DOCTRINE.md`, `scripts/lib/doctrine.mjs`):** 5 mandatory analytical lenses (Hybrid Resilience, Dual-Track Diversification, Hard Signals Over Noise, Phased Operations & Audience Costs, Structural Limits & Falsifiable Caveats), Anti-Slop ban list, and 2 Arabic few-shot gold anchors (strictly institutional, zero persona impersonation).
- **4 Living Regional Dossiers (`site/data/dossiers/*.json`, `scripts/lib/dossiers.mjs`):** Structured `<= 500`-word dossiers (`iran-hormuz`, `yemen-redsea`, `levant-axis`, `gcc-power-balance`) with selective retrieval, anti-rumor corroboration gate (`>= 2` sources / `T1` OR `hard_signals` confirmation), `<= 35`-word shifts, max 1 update/dossier/run, and `verified_log` capped at 10 entries. Exposed in the Web Dashboard via accessible **«الملفات الاستراتيجية»** tab and synced to Google Drive (`scripts/sync-drive.mjs`).
- **Lean 1-Pass AI Engine & 3-Tier Free Failover (`scripts/lib/v5Engine.mjs`):** Collapses 6–8 v4 calls down to **1 unified structured JSON call** on top 35 deduplicated events (`< 12,000` input tokens, `maxOutputTokens: 8192`, `45s` timeout) to eliminate CI timeouts:
  - Tier 1: `GEMINI_PRIMARY_MODEL || 'gemini-4-hydrogen'` (3 attempts with jitter)
  - Tier 2: `GEMINI_FALLBACK_MODEL || 'gemini-3.8-flash'` (3 attempts with jitter)
  - Tier 3 (Optional): ONLY when both Gemini tiers fail AND secret is configured -> `OPENROUTER_API_KEY` (`z-ai/glm-5.3:free`) OR `GROQ_API_KEY` (`qwen/qwen3.8-27b`).
  - Total-Failure Kill-Switch preserved (`ai_failed=true`, zero slop, zero Telegram spam).
- **Calibration `0%` Bug Fix (`scripts/notify-report.mjs`, `site/js/app.js`):** `formatCalibrationFooterLine` suppresses misleading `دقة التوقعات 0%` whenever `v4Graded < 5`, displaying `بناء سجل v5 (X/5 مقيّم)` until `>= 5` graded forecasts accumulate (then shows `دقة التوقعات (v5): XX% (Brier: 0.XX)`).

## Inherited v4.0 Core Guarantees & CI (`.github/workflows/update-intel.yml`)
- **Zero AI Math / Single Source of Truth (`scripts/schema.mjs`, `scripts/ingest.mjs`):** `computeCanonicalMetrics` locks `verified_count`, `gulf_score`, `global_score`, 7-day averages/deltas, and strict alert gating (`🚨 تنبيه طارئ` vs `⚠️ استنفار مرتفع` vs `📡 الرصد الاستراتيجي الدوري`) BEFORE AI synthesis.
- **GeoGuard Word-Boundary, Impact-First Geolocation & Zero-Drift Map Pins (`geoGuard.mjs`, `generate-reports.mjs`):** Exact anchor dots + short SVG leader lines (`<= 42px`), cross-lingual 12h clustering, 100% Arabic Top-5 enforcement, and RTL bidi isolation (`\u2067...\u2069`).
- **Lean 3x/Day + Catch-Up CI (`.github/workflows/update-intel.yml`):** Strictly `5 7,12,17 * * *` (scheduled slots) + `35 8,13,18 * * *` (`CATCHUP_ONLY=true` fast `<1s` exit if slot already succeeded), `actions/checkout@v5` + `actions/setup-node@v5` (Node 24), `timeout-minutes: 12`, `dry_run` mode, and rich Markdown summary written to `$GITHUB_STEP_SUMMARY`.
- **Verification Suites:** `npm test` (21 unit tests) + `npm run test:v4` (6 v4 suites) + `npm run test:v5` (`scripts/verify-v5.mjs`, 5 v5 suites including live Hard Signals + live-feed E2E Dry Run `< 3` min).
- **Active GitHub Secrets & Vars:** Secrets: `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GAS_DRIVE_WEBHOOK_URL`, `GAS_DRIVE_SECRET`, optional `OPENROUTER_API_KEY` / `GROQ_API_KEY`. Repo Variables: `MARSAD_API_TIER=free`, optional `GEMINI_PRIMARY_MODEL` / `GEMINI_FALLBACK_MODEL` / `OPENROUTER_MODEL` / `GROQ_MODEL`.

