# Marsad Intel (مرصد) — Persistent Engineering Memory (v3.0)

## Live Production Endpoints & IDs
- **GitHub Repo:** `https://github.com/hakeemalmendosa/marsad-intel` (`main`)
- **Cloudflare Pages Live UI:** `https://marsad-intel.pages.dev` (Project: `marsad-intel`, Account: `cf1f5e9a39982cfce82575c6fa8fe411`)
- **Google Drive Folder (`Marsad Intel`):** `https://drive.google.com/drive/folders/1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A` (ID: `1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A`, Archive subfolder ID: `1vH1J2qnidT-IaANlnSdDAKWSUnVBjVKm`)
- **Google Sheets (`Marsad Intel — Live Command Sheet`):** `https://docs.google.com/spreadsheets/d/1A3ZxO2D4jUfYLSWlLkZ796Vz7JSwdL7DGOcZ8LX1_RY/edit`
- **Google Docs (`Marsad Intel — Executive Brief`):** `https://docs.google.com/document/d/1OPVsDXJM-E7PeNU0_KNG1Wo1H-hgym7h1lCx_8lLsz4/edit`

## Strict Gemini 4-Family Architecture (`scripts/schema.mjs`, `scripts/lib/gemini.mjs`)
- **Allowed Models ONLY:** `gemini-4-carbon`, `gemini-4-neon`, `gemini-helium`, `gemini-4-hydrogen`.
- **Forbidden:** All legacy non-Gen-4 families and retired variants (enforced by `assertAllowedGemini4Model` pre-fetch guard).
- **3-Pass Sequential Pipeline (`MARSAD_API_TIER` = `auto` | `paid` | `free`):**
  - **Paid / Auto Initial:** Pass 1 `gemini-helium` (`MEDIUM`) → Pass 2 `gemini-4-neon` (`HIGH`) → Pass 3 `gemini-4-carbon` (`MEDIUM`).
  - **Free Gen-4 Auto-Downgrade:** Triggered cleanly on HTTP `400/403/404/429` paid-tier restriction → Pass 1 `gemini-helium` (`MEDIUM`) → Pass 2 `gemini-helium` (`HIGH`) → Pass 3 `gemini-helium` (`XHIGH`, fallback `gemini-4-hydrogen` `HIGH`).
- **Post-AI URL Gatekeeper:** `enforceUrlGatekeeper` validates every cited URL verbatim against the pre-AI raw ingested whitelist (`0` hallucinated links allowed).

## Canonical Storage & Append-Only Ledgers (`site/data/archive/`)
- `site/data/latest.json` (`schema_version: "3.0.0"`): Active 48h verified events, Global & Gulf Tension, What Changed, 4-Lens Matrix, `researchBriefs` (`<= 7d`), `forecasts`, `runSnapshot`, `urlAudit`.
- `site/data/archive/runs_history.csv`: Append-only longitudinal run log (never wiped).
- `site/data/archive/events_ledger.csv`: Append-only deduplicated verified events ledger keyed by SHA-256 `fingerprint`.
- `site/data/archive/forecasts_ledger.csv`: Append-only forecast ledger + rolling verification accuracy %.
- `site/data/archive/cumulative-memory.json`: Compact rolling 10-run context + 7-day baseline fed into Pass 2.
- `site/reports/marsad-cumulative-intel.xlsx`: 5-tab Arabic RTL Excel workbook (also mirrored to `marsad-latest-data.xlsx`).
- `site/reports/marsad-map.png`: `1600×900` dark tactical map with numbered pins `1..5`, Global/Gulf Tension HUD, and `Asia/Riyadh` KSA timestamp.

## Delivery & Automation (`.github/workflows/update-intel.yml`)
- **Schedule:** `cron: "17 * * * *"` (preserved strictly; `timeout-minutes: 15`; zero `secrets.*` in YAML `if:`).
- **API Tier Variable:** GitHub repo variable `MARSAD_API_TIER=free` set (and workflow defaults to `'free'` when unset) → skips paid `gemini-4-neon`/`gemini-4-carbon` 429 retries and runs directly on `gemini-helium` (`MEDIUM` → `HIGH` → `XHIGH`).
- **KSA Time Formatting:** Canonical `Intl.DateTimeFormat(..., { timeZone: "Asia/Riyadh" })` across `scripts/schema.mjs` & `site/js/i18n.js`; `meta.updated_at` reflects exact completion/publish time.
- **Telegram (`scripts/notify-report.mjs`):** Image-first `sendPhoto` (`marsad-map.png`, caption `<= 950` chars, `🚨 تصعيد حرج` trigger) + HTML `sendMessage` (`<= 3,900` chars auto-chunked, `[Source — T1/T2]` links, KSA time, corroboration badge, 2 inline buttons). **Zero PDF attachments.**
- **Active GitHub Secrets & Vars:** Secrets: `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GAS_DRIVE_WEBHOOK_URL`, `GAS_DRIVE_SECRET` (verified live: 9 v3.0 files synced). Repo Variable: `MARSAD_API_TIER=free`. Optional: `GMAIL_*`.
