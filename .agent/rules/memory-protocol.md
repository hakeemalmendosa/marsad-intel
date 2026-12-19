---
trigger: always_on
---

# Marsad Intel Memory Protocol

1. **Read First:** Before changing pipeline logic, schemas, or deployment configs, read `docs/MEMORY.md` (`<= 120` lines) for active Gen-4 model tiers, canonical archive paths, and Google Drive/Cloudflare IDs.
2. **Strict Gen-4 Allowlist:** Never introduce Gemini 2.x, Gemini 3.x, or retired `gemini-4-argon`. Allowed API models ONLY: `gemini-4-carbon`, `gemini-4-neon`, `gemini-helium`, `gemini-4-hydrogen` (`scripts/schema.mjs`).
3. **Append-Only History:** Never wipe `site/data/archive/runs_history.csv`, `events_ledger.csv`, `forecasts_ledger.csv`, or `cumulative-memory.json`.
4. **Zero Telegram PDF Spam:** Telegram delivers `marsad-map.png` via `sendPhoto` (`caption <= 950`) followed by structured HTML `sendMessage` with verified whitelisted source URLs only.
5. **Update After Releases:** Record major releases and verification metrics in `docs/MEMORY.md` and `docs/ARCHIVE_LOG.md`, and sync key artifacts to Google Drive `Marsad Intel` (`1LwXgQ95rytFRfKgvYbLAXL8O5SLI3a0A`).
