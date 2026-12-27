/**
 * Marsad Intel v5.0 — Living Strategic Dossier Memory Engine (Anti-Drift)
 * Manages the 4 curated regional strategic dossiers (`site/data/dossiers/*.json`):
 * - Selective retrieval: injects ONLY dossiers matching active events + compact GCC anchor
 * - Strict word budget (<= 500 words/dossier, <= 35 words/update)
 * - Controlled self-update: ONLY corroborated (>= 2 sources / T1) OR hard-signal-confirmed
 *   structural shifts may append to `verified_log` (max 1 update/dossier/run, capped at 10 entries).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SITE_DATA_DIR } from "../schema.mjs";
import { containsBannedSlop } from "./doctrine.mjs";

export const DOSSIERS_DIR = join(SITE_DATA_DIR, "dossiers");
export const DOSSIER_IDS = Object.freeze([
  "iran-hormuz",
  "yemen-redsea",
  "levant-axis",
  "gcc-power-balance"
]);

export const MAX_VERIFIED_LOG_ENTRIES = 10;
export const MAX_UPDATE_WORDS = 35;
export const MAX_DOSSIER_WORDS = 500;

const DOSSIER_MATCHERS = Object.freeze({
  "iran-hormuz": {
    locationIds: new Set(["tehran", "hormuz", "bandar-abbas", "isfahan", "qeshm", "basra", "dammam", "muscat", "manama", "kuwait"]),
    regex: /\b(iran|iranian|hormuz|irgc|tehran|natanz|fordow|isfahan|iaea|araghchi|khamenei|jubail|ukmto|tanker|lng|blockade|heu)\b|إيران|هرمز|طهران|نطنز|فوردو|الجبيل|ناقلة|ناقلات|الحرس\s*الثوري|عراقجي|خامنئي|تخصيب|اليورانيوم/i
  },
  "yemen-redsea": {
    locationIds: new Set(["sanaa", "aden", "taiz", "hodeidah", "bab-el-mandeb", "red-sea", "riyadh", "jeddah", "jazan"]),
    regex: /\b(yemen|houthi|houthis|sanaa|taiz|hodeidah|ras\s*isa|bab\s*el[\s-]*mandeb|red\s*sea|riyadh|alimi|smuggling)\b|اليمن|الحوثي|الحوثيون|صنعاء|تعز|الحديدة|رأس\s*عيسى|باب\s*المندب|البحر\s*الأحمر|الرياض|العليمي|جبل\s*المنظر/i
  },
  "levant-axis": {
    locationIds: new Set(["beirut", "tel-aviv", "jerusalem", "gaza", "damascus", "amman", "baghdad", "haifa"]),
    regex: /\b(lebanon|beirut|hezbollah|israel|israeli|eisenkot|liberman|zamir|aoun|bekaa|syria|damascus|gaza|jordan|iraq|kataib|dahieh|mea)\b|لبنان|بيروت|حزب\s*الله|إسرائيل|آيزنكوت|ليبرمان|جوزاف\s*عون|البقاع|دوحة\s*الحص|أبو\s*عيسى|النبي\s*شيت|سوريا|دمشق|الأردن|العراق|غزة/i
  },
  "gcc-power-balance": {
    locationIds: new Set(["riyadh", "abu-dhabi", "dubai", "doha", "kuwait", "manama", "muscat", "dammam", "beijing", "washington", "ankara", "islamabad"]),
    regex: /\b(saudi|gcc|gulf|opec|aramco|brent|wti|mecca\s*pact|beijing|china|pakistan|turkey|turkiye|uae|qatar|oil\s*price)\b|السعودية|الخليج|مجلس\s*التعاون|أوبك|أرامكو|برنت|ميثاق\s*مكة|بكين|الصين|باكستان|تركيا|الإمارات|قطر/i
  }
});

export function countWords(text = "") {
  const clean = String(text || "").trim();
  if (!clean) return 0;
  return clean.split(/\s+/).filter(Boolean).length;
}

export function computeDossierWordCount(dossier) {
  if (!dossier || typeof dossier !== "object") return 0;
  const chunks = [
    dossier.title_ar,
    dossier.structural_baseline,
    ...(Array.isArray(dossier.red_lines) ? dossier.red_lines : []),
    ...Object.values(dossier.key_actors_leverage || {}),
    ...(Array.isArray(dossier.active_trajectories) ? dossier.active_trajectories : []),
    ...(Array.isArray(dossier.verified_log) ? dossier.verified_log.map((v) => v?.shift_ar || "") : [])
  ];
  return countWords(chunks.join(" "));
}

export function loadAllDossiers(dossiersDir = DOSSIERS_DIR) {
  const result = [];
  for (const id of DOSSIER_IDS) {
    const filePath = join(dossiersDir, `${id}.json`);
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (parsed && parsed.id) {
        parsed.verified_log = Array.isArray(parsed.verified_log)
          ? parsed.verified_log.slice(-MAX_VERIFIED_LOG_ENTRIES)
          : [];
        result.push(parsed);
      }
    } catch (err) {
      console.warn(`[Marsad Dossiers] Failed to parse ${filePath}: ${err.message}`);
    }
  }
  return result;
}

/**
 * Selective Retrieval: matches active run events to relevant regional dossiers,
 * always including compact `gcc-power-balance` as the strategic Gulf anchor while
 * dropping unrelated dossiers to keep prompts lean (< 12k tokens).
 */
export function selectRelevantDossiers(events = [], allDossiers = null, { dossiersDir = DOSSIERS_DIR } = {}) {
  const pool = Array.isArray(allDossiers) ? allDossiers : loadAllDossiers(dossiersDir);
  if (!pool.length) return [];

  const scoreById = new Map(pool.map((d) => [d.id, 0]));

  for (const ev of events || []) {
    const locId = String(ev?.impact_location?.id || ev?.location_id || "").toLowerCase();
    const hay = `${ev?.title_ar || ""} ${ev?.title_en || ""} ${ev?.title || ""} ${ev?.summary_ar || ""} ${ev?.snippet || ""}`;
    for (const [id, matcher] of Object.entries(DOSSIER_MATCHERS)) {
      if (!scoreById.has(id)) continue;
      let hit = 0;
      if (locId && matcher.locationIds.has(locId)) hit += 2;
      if (matcher.regex.test(hay)) hit += 2;
      if (hit > 0) {
        scoreById.set(id, (scoreById.get(id) || 0) + hit * Math.max(1, Number(ev?.severity) || 2));
      }
    }
  }

  const matched = pool
    .filter((d) => d.id !== "gcc-power-balance" && (scoreById.get(d.id) || 0) >= 4)
    .sort((a, b) => (scoreById.get(b.id) || 0) - (scoreById.get(a.id) || 0))
    .slice(0, 3);

  const gccAnchor = pool.find((d) => d.id === "gcc-power-balance");
  const selected = [...matched];
  if (gccAnchor && !selected.some((d) => d.id === "gcc-power-balance")) {
    selected.push(gccAnchor);
  }
  return selected;
}

/**
 * Compact prompt serialization of selected dossiers (~300–650 tokens total).
 */
export function formatDossiersForPrompt(selectedDossiers = []) {
  if (!Array.isArray(selectedDossiers) || !selectedDossiers.length) {
    return "LIVING STRATEGIC DOSSIERS: None matched.";
  }
  return selectedDossiers
    .map((d) => {
      const recentLog = (d.verified_log || [])
        .slice(-3)
        .map((l) => `  * [${l.date}] ${l.shift_ar}`)
        .join("\n");
      const redLines = (d.red_lines || []).slice(0, 2).join(" | ");
      return [
        `[DOSSIER id="${d.id}" — ${d.title_ar} | updated=${d.last_updated}]`,
        `Baseline: ${d.structural_baseline}`,
        `Red Lines: ${redLines}`,
        recentLog ? `Recent Verified Shifts:\n${recentLog}` : ""
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}

/**
 * Controlled Anti-Drift Self-Update Engine:
 * - Max 1 update per dossier per run
 * - Max 35 words per shift_ar entry
 * - Rejects banned slop phrases
 * - Rejects uncorroborated single-source rumors (requires corroborationCount >= 2 OR T1 verified event OR hard_signals confirmation)
 * - Auto-prunes verified_log strictly to the 10 most recent entries
 * - Skips disk writes when dryRun === true
 */
export function applyDossierUpdates(
  proposedUpdates = [],
  {
    events = [],
    hardSignals = null,
    dossiersDir = DOSSIERS_DIR,
    nowIso = new Date().toISOString(),
    dryRun = false
  } = {}
) {
  const accepted = [];
  const rejected = [];

  if (!Array.isArray(proposedUpdates) || !proposedUpdates.length) {
    return { accepted, rejected, updatedDossierIds: [] };
  }

  const eventById = new Map();
  for (const ev of events || []) {
    if (ev?.id) eventById.set(String(ev.id), ev);
    if (ev?.eventId) eventById.set(String(ev.eventId), ev);
  }

  const validDossierIdSet = new Set(DOSSIER_IDS);
  const seenDossierThisRun = new Set();
  const dateStamp = String(nowIso).slice(0, 10);
  const hasHardSignalConfirmation = Boolean(
    hardSignals &&
      hardSignals.health !== "degraded" &&
      (hardSignals.divergence_flags?.oil_shock_flag ||
        hardSignals.divergence_flags?.hormuz_severe_restriction ||
        hardSignals.divergence_flags?.insurance_extreme_flag)
  );

  for (const raw of proposedUpdates) {
    const dossierId = String(raw?.dossier_id || raw?.dossierId || "").trim();
    const shiftAr = String(raw?.shift_ar || raw?.update_ar || "").replace(/\s+/g, " ").trim();
    const evidenceEventId = String(raw?.event_id || raw?.evidence_event_id || "").trim();
    const evidenceType = String(raw?.evidence_type || "corroborated_media").trim();

    if (!validDossierIdSet.has(dossierId)) {
      rejected.push({ dossierId, shiftAr, reason: "invalid_dossier_id" });
      continue;
    }
    if (seenDossierThisRun.has(dossierId)) {
      rejected.push({ dossierId, shiftAr, reason: "max_1_update_per_dossier_per_run" });
      continue;
    }
    const wc = countWords(shiftAr);
    if (!shiftAr || wc < 5 || wc > MAX_UPDATE_WORDS) {
      rejected.push({ dossierId, shiftAr, reason: `word_budget_violation:${wc}_words` });
      continue;
    }
    if (containsBannedSlop(shiftAr).hasSlop) {
      rejected.push({ dossierId, shiftAr, reason: "banned_slop_detected" });
      continue;
    }

    // Strict Anti-Rumor Corroboration Gate:
    // Must link to an event with corroborationCount >= 2 (or T1 verified), OR be confirmed by hard_signals
    const linkedEv = evidenceEventId ? eventById.get(evidenceEventId) || null : null;
    const isCorroboratedEvent = Boolean(
      linkedEv &&
        ((Number(linkedEv.corroborationCount ?? linkedEv.source_count ?? 1) >= 2) ||
          String(linkedEv.sourceTier || "").toUpperCase() === "T1")
    );
    const isHardSignalBacked =
      evidenceType.startsWith("hard_signal") && hasHardSignalConfirmation;

    if (!isCorroboratedEvent && !isHardSignalBacked) {
      rejected.push({
        dossierId,
        shiftAr,
        reason: "uncorroborated_single_source_rumor"
      });
      continue;
    }

    const filePath = join(dossiersDir, `${dossierId}.json`);
    if (!existsSync(filePath)) {
      rejected.push({ dossierId, shiftAr, reason: "dossier_file_missing" });
      continue;
    }

    let dossier;
    try {
      dossier = JSON.parse(readFileSync(filePath, "utf8"));
    } catch {
      rejected.push({ dossierId, shiftAr, reason: "dossier_parse_error" });
      continue;
    }

    const existingLog = Array.isArray(dossier.verified_log) ? dossier.verified_log : [];
    const normalizedNew = shiftAr.slice(0, 48);
    if (existingLog.some((entry) => String(entry?.shift_ar || "").slice(0, 48) === normalizedNew)) {
      rejected.push({ dossierId, shiftAr, reason: "duplicate_shift_entry" });
      continue;
    }

    const newEntry = {
      date: dateStamp,
      shift_ar: shiftAr,
      evidence_type: isHardSignalBacked ? "hard_signal" : "corroborated_media",
      ...(linkedEv?.id ? { event_id: linkedEv.id } : {})
    };

    const nextLog = [...existingLog, newEntry].slice(-MAX_VERIFIED_LOG_ENTRIES);
    const updatedDossier = {
      ...dossier,
      last_updated: nowIso,
      verified_log: nextLog
    };

    if (!dryRun) {
      mkdirSync(dossiersDir, { recursive: true });
      writeFileSync(filePath, JSON.stringify(updatedDossier, null, 2) + "\n", "utf8");
    }

    seenDossierThisRun.add(dossierId);
    accepted.push({ dossierId, ...newEntry, persisted: !dryRun });
  }

  return {
    accepted,
    rejected,
    updatedDossierIds: accepted.map((a) => a.dossierId)
  };
}
