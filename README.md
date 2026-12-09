# مرصد | Marsad Intel

**Marsad Intel (مرصد)** is an automated, zero-cost, Arabic-first (with instant English toggle) Global Intelligence & Markets Situation Room powered by 18 multi-perspective RSS feeds, GDELT 2.0, and a 2-tier Gemini API pipeline running on GitHub Actions.

- **Live Frontend:** `https://marsad-intel.pages.dev`
- **Architecture:** Static HTML5 + CSS3 + modular Vanilla ES JS + Leaflet 1.9.4 (CartoDB Dark Matter / Positron) + pure Node.js 20+ native `fetch` ingestion (zero `node_modules` committed).

## 2-Tier Gemini Pipeline & Automatic Fallback Chain

1. **Tier 1 (Hourly Fast Triage):** `GEMINI_FAST_MODEL` (default `gemini-3.5-flash-lite`) enriches up to 50 deduplicated clusters with bilingual AR/EN headlines & summaries, category, severity (1–5), coordinate verification, and Multi-Perspective Framing.
2. **Tier 2 (Deep Reasoning):** `GEMINI_DEEP_MODEL` (default `gemini-4-neon`) runs when `force_deep_brief=true`, every 6 hours, or whenever any `severity >= 4` event is detected, generating:
   - 5-bullet bilingual **Executive Situation Brief (تقرير غرفة العمليات)**
   - 3–6 **Cross-Event Causal Connections (خريطة الروابط)** rendered as animated curved arcs on the map
   - 5-sector **Macro & Gulf Impact Matrix** (Oil & Energy, Global Shipping, Gold, Global Markets, MENA / Gulf)
3. **Zero-Crash Fallback Chain:** On HTTP `403`, `404`, or `429`, deep reasoning retries automatically:
   `gemini-4-neon` → `gemini-4-hydrogen` → `gemini-3.5-flash-lite` → local deterministic heuristic mode.

## GitHub Secrets Setup

Configure the following secrets under **Settings → Secrets and variables → Actions**:

| Secret | Required | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | Recommended | Google AI Studio API key (falls back gracefully to Local Mode if absent) |
| `GEMINI_DEEP_MODEL` | Optional | Override default `gemini-4-neon` |
| `GEMINI_FAST_MODEL` | Optional | Override default `gemini-3.5-flash-lite` |
| `CLOUDFLARE_API_TOKEN` | Optional | Enables automatic Cloudflare Pages deployment from GitHub Actions |
| `CLOUDFLARE_ACCOUNT_ID` | Optional | Required together with `CLOUDFLARE_API_TOKEN` for Cloudflare Pages deploys |

## Local Development & Verification

```bash
# Run live RSS + GDELT ingestion and generate site/data/latest.json + archive + CSV
node scripts/ingest.mjs

# Run Node.js unit test suite
node --test tests/unit.test.mjs
```

## Legal & Attribution
Marsad Intel stores only original headlines, source names, links, timestamps, and short RSS snippets (`<= 200` chars). All rights remain with the original publishers. Provided for informational monitoring only and does not constitute financial or investment advice.
