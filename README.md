# مرصد | Marsad Intel v2.0

**Marsad Intel (مرصد) v2.0** is an automated, zero-cost, Arabic-first (with instant English toggle) Global Intelligence & Markets Situation Room combining 18 multi-perspective news RSS feeds, GDELT 2.0, **12+ Western & Arab Think-Tank RSS feeds**, a 100% chunked 2-tier Gemini pipeline with **4-Lens Strategic Analysis** & **14-cycle self-calibrating memory**, and automated **PDF / 4-Sheet Excel / Simplified Map PNG** reporting.

- **Live Frontend:** https://marsad-intel.pages.dev
- **Always-Latest Auto-Updated Reports:**
  - Executive Brief PDF: https://marsad-intel.pages.dev/reports/marsad-latest-brief.pdf
  - 4-Sheet Excel Workbook: https://marsad-intel.pages.dev/reports/marsad-latest-data.xlsx
  - Simplified Tactical Map PNG: https://marsad-intel.pages.dev/reports/marsad-map.png
  - Live CSV Feed (for Google Sheets `=IMPORTDATA`): https://marsad-intel.pages.dev/data/archive/latest.csv

---

## v2.0 Architecture Highlights
1. **Precision Ingestion (`scripts/ingest.mjs`):**
   - Strict pre-ingestion noise filter strips sports, entertainment, local traffic/crime, weather spectacles, and casino SEO spam before clustering.
   - Headline-first geolocation (`3x` weight over snippet mentions) with militia-alias & passing-chokepoint guards.
   - Anti-misclustering deduplication + post-AI semantic deduplication capping output to the **top 60 high-signal events**.
2. **100% Chunked 2-Tier Gemini Pipeline (`scripts/lib/gemini.mjs`):**
   - **Tier 1 (`GEMINI_FAST_MODEL`, default `gemini-3.5-flash-lite`):** Processes all 60 events in sequential chunks of 15 (`maxOutputTokens: 8192`) with clean bilingual titles (zero `[Location]` brackets), calibrated severity, verified `location_id`, framing consensus, and compact 4-lens notes for Severity 4–5 events.
   - **Tier 2 (`GEMINI_DEEP_MODEL`, default `gemini-4-neon`):** Synthesizes active events + top 12 Western & Arab think-tank papers + rolling 14-cycle `site/data/memory.json` into:
     - **Global & Gulf Tension Index (`0–100`)** + delta vs prior cycle
     - **Overall Synthesis (`التحليل العام`)**
     - **Mandatory 4-Lens Matrix (`اقتصادي` • `عسكري واستراتيجي` • `اجتماعي` • `دبلوماسي وسياسي`)**
     - **Self-Calibration Review (`معايرة التوقعات السابقة`)** + open hypotheses with confidence scores
     - **5-Sector Macro & Gulf Matrix** + **Cross-Event Causal Arcs**
   - **Zero-Crash Fallback Chain:** Automatically retries on HTTP `403`/`404`/`429`: `gemini-4-neon` → `gemini-4-hydrogen` → `gemini-3.5-flash-lite` → deterministic local heuristic mode.
3. **Automated Executive Reports (`scripts/generate-reports.mjs`):**
   - Triggered automatically every 6 hours (`hour % 6 === 0`), on Severity 5 shocks, or via `workflow_dispatch` (`force_deep_brief`, `force_reports`).
   - Installs temporary `exceljs` + `playwright` dependencies inside `/tmp/marsad-report-deps` on the GitHub Actions runner — **zero `node_modules/` committed to git**.

---

## GitHub Secrets Setup

Configure under **Settings → Secrets and variables → Actions**:

| Secret | Required | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | Recommended | Google AI Studio key for 100% chunked Tier-1, Think-Tank Arabic synthesis & Tier-2 Deep Brief |
| `GEMINI_DEEP_MODEL` | Optional | Default `gemini-4-neon` (fallback chain: `gemini-2.5-pro` → `gemini-4-hydrogen` → `gemini-2.5-flash` → `gemini-3.5-flash-lite`) |
| `GEMINI_FAST_MODEL` | Optional | Default `gemini-3.5-flash-lite` |
| `CLOUDFLARE_API_TOKEN` | Recommended | Enables hourly Cloudflare Pages deploys from GitHub Actions |
| `CLOUDFLARE_ACCOUNT_ID` | Recommended | Required with `CLOUDFLARE_API_TOKEN` |
| `GMAIL_USER` | Optional | Gmail address used to send automated PDF + Map briefing emails |
| `GMAIL_APP_PASSWORD` | Optional | 16-character Google App Password (enables automatic Gmail SMTP PDF delivery) |
| `REPORT_TO_EMAIL` | Optional | Recipient email address (defaults to `GMAIL_USER` when omitted) |
| `TELEGRAM_BOT_TOKEN` | Optional | BotFather token for automated Telegram PDF report delivery |
| `TELEGRAM_CHAT_ID` | Optional | Target Telegram chat/channel ID for automated PDF delivery |
| `GAS_DRIVE_WEBHOOK_URL` | Optional | Personal Google Drive Apps Script Web App URL |
| `GAS_DRIVE_SECRET` | Optional | Shared secret configured in Apps Script Properties |

### 30-Second Automated PDF Dispatch Setup (Gmail & Telegram)
Whenever `marsad-latest-brief.pdf` is generated (every 6 hours, on Severity 5 shock, or manual `force_reports`), [`scripts/notify-report.mjs`](scripts/notify-report.mjs) dispatches automatically to any configured channel:
- **Gmail SMTP (with PDF + Map PNG attachments):**
  1. Open https://myaccount.google.com/apppasswords (requires 2-Step Verification).
  2. Create an App Password named `Marsad Intel` and copy the 16-character code.
  3. Add `GMAIL_USER` (your Gmail) and `GMAIL_APP_PASSWORD` (the 16-char code) to GitHub Repository Secrets (and optionally `REPORT_TO_EMAIL`).
- **Telegram Bot (structured Arabic HTML briefing + on-demand PDF/Map buttons):**
  1. Message `@BotFather` → `/newbot` → copy the bot token into `TELEGRAM_BOT_TOKEN`.
  2. Message your bot once, open `https://api.telegram.org/bot<TOKEN>/getUpdates` to copy your numeric `chat.id`, and save it in `TELEGRAM_CHAT_ID`.
  3. Marsad sends a scannable Arabic HTML briefing message with on-demand inline buttons (Live Dashboard, PDF Report, Map PNG) so no automatic PDF files clutter phone storage.

### Optional 60-Second Personal Google Drive Auto-Archive Setup
Your `Marsad Intel` Google Drive folder and live `=IMPORTDATA` Google Sheet work immediately without any webhook. To also auto-archive timestamped PDF/XLSX/PNG snapshots into `Marsad Intel/Archive/` every 6 hours under your personal Drive quota:
1. Open https://script.google.com → **New project** → paste [`scripts/google-drive-webhook.gs`](scripts/google-drive-webhook.gs).
2. **Project Settings → Script Properties** → add `GAS_DRIVE_SECRET` with a random secret string.
3. **Deploy → New deployment → Web app** → Execute as: **Me** → Who has access: **Anyone** → copy the Web App URL.
4. Add `GAS_DRIVE_WEBHOOK_URL` and `GAS_DRIVE_SECRET` to your GitHub repository secrets.

---

## Legal & Attribution
Marsad Intel stores only original headlines, source/center names, links, timestamps, and short RSS snippets (`<= 200` chars). All rights remain with original publishers and research centers. Provided for informational monitoring only and does not constitute financial or investment advice.
