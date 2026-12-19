# مرصد | Marsad Intel v3.0

**Marsad Intel (مرصد) v3.0** is an automated, Arabic-first (with instant English toggle) Global & Gulf Intelligence Situation Room powered by a **strict Gemini 4-family 3-pass pipeline**, verified provenance (`T1`/`T2`/`T3` source tiers, exact `Asia/Riyadh` KSA timestamps, SHA-256 delta fingerprinting, deterministic URL gatekeeper), **true append-only longitudinal cumulative analytics** (5-tab RTL Excel + Google Drive/Sheets), and **image-first Telegram briefing delivery** (zero PDF spam).

- **Live Situation Room:** https://marsad-intel.pages.dev
- **Always-Latest Cumulative Reports & Ledgers:**
  - 5-Tab Cumulative Excel Workbook: https://marsad-intel.pages.dev/reports/marsad-cumulative-intel.xlsx
  - Phone-Readable Tactical Map PNG (`1600×900`): https://marsad-intel.pages.dev/reports/marsad-map.png
  - Cumulative Runs History CSV: https://marsad-intel.pages.dev/data/archive/runs_history.csv
  - Cumulative Verified Events Ledger CSV: https://marsad-intel.pages.dev/data/archive/events_ledger.csv
  - Forecast Accuracy Ledger CSV: https://marsad-intel.pages.dev/data/archive/forecasts_ledger.csv
  - Live Breaking CSV (`=IMPORTDATA`): https://marsad-intel.pages.dev/data/archive/latest.csv

---

## v3.0 Architecture Highlights
1. **Strict Provenance & Delta Ingestion (`scripts/ingest.mjs`, `scripts/lib/rss.mjs`, `scripts/lib/dedupe.mjs`):**
   - 18 news RSS feeds + GDELT 2.0 + 13 Western & Arab think-tank feeds tagged with explicit `sourceTier` (`T1` Major Wires/Think Tanks, `T2` Regional/Energy/Shipping, `T3` Early Signal/GDELT).
   - Rejects undated or stale (`> 48h`) breaking news; keeps fresh think-tank research briefs (`<= 7d`) in `researchBriefs`.
   - Formats exact KSA timestamps (`Asia/Riyadh`, `UTC+3`), computes stable SHA-256 `fingerprint` & `corroborationCount`, and tags `isNewSinceLastRun` vs `updateToExisting`.
2. **Strict Gemini 4-Only 3-Pass Pipeline (`scripts/lib/gemini.mjs`, `scripts/schema.mjs`):**
   - **Strict Allowlist ONLY:** `gemini-4-carbon`, `gemini-4-neon`, `gemini-helium`, `gemini-4-hydrogen`.
   - **Pass 1 (Extraction, Clustering & Source Audit):** `gemini-helium` (`MEDIUM`, fallback `gemini-4-hydrogen`).
   - **Pass 2 (Cumulative Longitudinal Analysis):** Reads last 5 runs, open forecasts & 7-day baseline from `site/data/archive/cumulative-memory.json`; runs `gemini-4-neon` (`HIGH`) in Paid mode or `gemini-helium` (`HIGH`) in Free Gen-4 mode.
   - **Pass 3 (Adversarial Self-Critique & Verification):** Audits severity scores, claims & Arabic prose using `gemini-4-carbon` (`MEDIUM`) in Paid mode or `gemini-helium` (`XHIGH` -> `gemini-4-hydrogen` `HIGH`) in Free Gen-4 mode.
   - **Deterministic URL Gatekeeper:** Pure-JS post-AI validator verifying every cited `sourceUrl` exists verbatim in the raw ingested whitelist.
3. **True Append-Only Cumulative Archive & 5-Tab Excel (`scripts/lib/archive.mjs`, `scripts/generate-reports.mjs`):**
   - Appends every run to `runs_history.csv`, deduplicated events to `events_ledger.csv`, and graded forecasts to `forecasts_ledger.csv` (never wipes history).
   - Generates `marsad-cumulative-intel.xlsx` (5 Arabic RTL tabs) and `marsad-map.png` (`1600×900` dark tactical map with numbered pins `1..5`, Global & Gulf Tension Index, and KSA timestamp).
4. **Telegram Image-First Briefing (`scripts/notify-report.mjs`):**
   - Sends **Message 1** via `sendPhoto` uploading local `marsad-map.png` directly with a crisp Arabic caption (`<= 950` chars) matching pin numbers `1..5`.
   - Sends **Message 2** via `sendMessage` (`HTML`, auto-chunked `<= 3,900` chars) with *«ما تغيّر عن القراءة السابقة»*, verified source links `[Source — T1/T2]` + exact KSA time + corroboration badge, forecast accuracy %, and inline buttons (Live Dashboard + Drive/Sheets). Zero PDF attachments.

---

## GitHub Secrets Setup

Configure under **Settings → Secrets and variables → Actions**:

| Secret | Required | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | Required | Google AI Studio key (Free or Paid tier; Gen-4 auto-routing enabled) |
| `MARSAD_API_TIER` | Optional | `auto` (default), `paid`, or `free` |
| `CLOUDFLARE_API_TOKEN` | Recommended | Enables automatic Cloudflare Pages deploys from GitHub Actions |
| `CLOUDFLARE_ACCOUNT_ID` | Recommended | Required with `CLOUDFLARE_API_TOKEN` |
| `TELEGRAM_BOT_TOKEN` | Optional | BotFather token for image-first Telegram situation briefings |
| `TELEGRAM_CHAT_ID` | Optional | Target Telegram chat/channel ID |
| `GMAIL_USER` | Optional | Optional Gmail address for HTML + Map/Excel briefing emails |
| `GMAIL_APP_PASSWORD` | Optional | 16-character Google App Password |
| `REPORT_TO_EMAIL` | Optional | Recipient email address (defaults to `GMAIL_USER`) |
| `GAS_DRIVE_WEBHOOK_URL` | Optional | Personal Google Drive Apps Script Web App URL |
| `GAS_DRIVE_SECRET` | Optional | Shared secret configured in Apps Script Properties |

---

## Legal & Attribution
Marsad Intel stores only original headlines, source/center names, verified publisher links, timestamps, and short RSS snippets (`<= 200` chars). All rights remain with original publishers and research centers. Provided for informational monitoring only and does not constitute financial or investment advice.
