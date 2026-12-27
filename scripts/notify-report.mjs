import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARCHIVE_DIR,
  CUMULATIVE_XLSX_PATH,
  DRIVE_FOLDER_URL,
  EXECUTION_MODES,
  LATEST_JSON_PATH,
  LIVE_SHEET_URL,
  LIVE_SITE_URL,
  MAP_PNG_PATH,
  REPORTS_DIR,
  formatArabicCount,
  formatKsaDateTime,
  formatKsaShortTime,
  formatKsaTime12Short,
  getScheduledSlotMeta,
  isValidGeminiModel,
  smartSentenceTrim,
  stripRedundantCityPrefix,
  wrapRtlBidi
} from "./schema.mjs";
import { loadCalibrationMemory } from "./lib/archive.mjs";
import { selectDistinctTopHotspots } from "./lib/dedupe.mjs";
import { containsBannedSlop } from "./lib/doctrine.mjs";
import { formatHardSignalsStripAr } from "./lib/hardSignals.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

const GULF_ENERGY_CHOKEPOINT_RE =
  /hormuz|bab[\s_-]*el[\s_-]*mandeb|red[\s_-]*sea|suez|persian[\s_-]*gulf|arabian[\s_-]*gulf|gulf|riyadh|saudi|uae|qatar|kuwait|bahrain|oman|aramco|fujairah|ras[\s_-]*tanura|هرمز|باب\s*المندب|البحر\s*الأحمر|السويس|الخليج|الرياض|السعودية|الإمارات|قطر|الكويت|البحرين|عُمان|عمان|أرامكو|الفجيرة|رأس\s*تنورة/i;

const MODEL_LABELS = Object.freeze({
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-helium": "Gemini Helium",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-3.8-flash": "Gemini 3.8 Flash",
  "z-ai/glm-5.3:free": "GLM-5.3 Free (OpenRouter)",
  "qwen/qwen3.8-27b": "Qwen 3.8 27B (Groq)"
});

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeHttpUrl(url) {
  const clean = String(url || "").trim();
  return /^https?:\/\//i.test(clean) ? clean : `${LIVE_SITE_URL}/`;
}

function getEventTier(ev) {
  const raw = String(
    ev?.sourceTier ||
      ev?.sources?.[0]?.sourceTier ||
      ev?.sources?.[0]?.source_tier ||
      "T2"
  )
    .toUpperCase()
    .trim();
  return raw === "T1" || raw === "T2" || raw === "T3" ? raw : "T2";
}

function getEventCorroborationCount(ev) {
  return Math.max(
    1,
    Number(ev?.corroborationCount ?? ev?.source_count ?? ev?.sources?.length ?? 1)
  );
}

/**
 * Single Source of Truth metric extractor — reads strictly from `data.metrics`
 * when present so Telegram, Map PNG, Dashboard, and JSON never disagree.
 */
function resolveMetrics(data) {
  const m = data?.metrics || null;
  const globalTension = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Number(m?.global_score ?? data?.global_tension ?? data?.tension_index ?? data?.run_snapshot?.globalTension) || 55
      )
    )
  );
  const gulfTension = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Number(m?.gulf_score ?? data?.gulf_tension ?? data?.run_snapshot?.gulfTension ?? globalTension) || 55
      )
    )
  );
  const ma7Global = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Number(
          m?.global_7d_avg ??
            data?.ma7_global ??
            data?.run_snapshot?.ma7Global ??
            data?.cumulative_summary?.ma7Global ??
            globalTension
        )
      )
    )
  );
  const ma7Gulf = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Number(
          m?.gulf_7d_avg ??
            data?.ma7_gulf ??
            data?.run_snapshot?.ma7Gulf ??
            data?.cumulative_summary?.ma7Gulf ??
            gulfTension
        )
      )
    )
  );
  const hasMa7Gulf = m?.gulf_7d_avg !== undefined || data?.ma7_gulf !== undefined;
  const hasMa7Global = m?.global_7d_avg !== undefined || data?.ma7_global !== undefined;
  const gulfDelta7d = Math.round(
    Number(
      m?.gulf_delta_7d ??
        data?.gulf_delta_7d ??
        (hasMa7Gulf ? gulfTension - ma7Gulf : data?.gulf_tension_delta ?? 0)
    )
  );
  const globalDelta7d = Math.round(
    Number(
      m?.global_delta_7d ??
        data?.global_delta_7d ??
        (hasMa7Global ? globalTension - ma7Global : data?.tension_delta ?? 0)
    )
  );
  const verifiedCount = Math.max(
    0,
    Math.round(Number(m?.verified_count ?? data?.meta?.events_count ?? (data?.events || []).length))
  );
  const alertLevel = String(m?.alert_level || data?.alert_level || "").trim();
  const alertHeaderAr = String(m?.alert_header_ar || data?.alert_header_ar || "").trim();

  return {
    globalTension,
    gulfTension,
    ma7Global,
    ma7Gulf,
    gulfDelta7d,
    globalDelta7d,
    verifiedCount,
    alertLevel,
    alertHeaderAr
  };
}

function formatDeltaStr(delta) {
  const d = Math.round(Number(delta) || 0);
  if (d > 0) return `▲ +${d}`;
  if (d < 0) return `▼ ${d}`;
  return "• 0";
}

function getCompactSlotHeader(data) {
  const m = resolveMetrics(data);
  if (m.alertHeaderAr) return m.alertHeaderAr;
  if (isHighPriorityEscalation(data)) {
    return "🚨 تنبيه طارئ";
  }
  if (m.gulfTension >= 75 || m.globalTension >= 75) {
    return "⚠️ استنفار مرتفع";
  }
  return "📡 الرصد الاستراتيجي الدوري";
}

function getCompactKsaDateTime(isoOrDate) {
  const full = formatKsaDateTime(isoOrDate);
  const m = full.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}\s+[صم])\s+بتوقيت الرياض$/);
  if (m) return `${m[1]} • ${m[2]} بتوقيت الرياض`;
  return full;
}

function clipCompleteSentences(text, maxLen = 220, maxSentences = 2) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const sentences = clean.split(/(?<=[.!؟])\s+/).filter(Boolean);
  const selected = sentences.slice(0, maxSentences).join(" ");
  return smartSentenceTrim(selected || clean, maxLen);
}

function formatEngineLabel(telemetry) {
  if (!telemetry || telemetry.aiFailed || telemetry.aiMode === "ai_failed") {
    return "متوقف (فشل AI)";
  }
  const passModels = telemetry.passModels || {};
  const candidates = [
    passModels.unified,
    passModels.pass3,
    passModels.pass2,
    passModels.pass1,
    ...(Array.isArray(telemetry.modelsUsed) ? telemetry.modelsUsed : []),
    telemetry.activeDeepModel,
    telemetry.activeFastModel
  ];
  for (const m of candidates) {
    const clean = String(m || "").trim();
    if (!clean) continue;
    if (MODEL_LABELS[clean]) return MODEL_LABELS[clean];
    if (isValidGeminiModel(clean)) return clean;
  }
  return "Marsad v5.0";
}

/**
 * Deterministic geo-validated, incident-deduplicated hotspot selector matching marsad-map.png pins 1..5 verbatim.
 */
export function selectTopHotspots(events, limit = 5) {
  return selectDistinctTopHotspots(events, limit);
}

/**
 * Strict v4.0/v5.0 Emergency Alert Gate:
 * Returns true ONLY when canonical metrics set alert_level === "emergency", OR
 * gulf_delta_7d >= 6 / global_delta_7d >= 6, OR run_mode === FLASH_CRISIS, OR
 * a verified direct kinetic/security incident hits Gulf territory or Hormuz/Bab el-Mandeb.
 */
export function isHighPriorityEscalation(data) {
  const m = resolveMetrics(data);
  if (m.alertLevel === "emergency") return true;
  if (m.alertLevel === "elevated" || m.alertLevel === "periodic") return false;

  if ((data?.meta?.run_mode || data?.run_snapshot?.runMode) === EXECUTION_MODES.FLASH_CRISIS) {
    return true;
  }
  if (m.gulfDelta7d >= 6 || m.globalDelta7d >= 6) {
    return true;
  }
  const events = Array.isArray(data?.events) ? data.events : [];
  return events.some((ev) => {
    const sev = Number(ev?.severity) || 0;
    if (sev < 5) return false;
    const corr = getEventCorroborationCount(ev);
    const tier = getEventTier(ev);
    if (!(corr >= 2 || tier === "T1")) return false;
    if (ev?.is_gulf_impact && ev?.is_kinetic) return true;
    const locHay = `${ev?.impact_location?.id || ev?.location_id || ""} ${ev?.chokepoint_id || ""} ${ev?.location_ar || ""}`;
    return GULF_ENERGY_CHOKEPOINT_RE.test(locHay) && Boolean(ev?.is_kinetic);
  });
}

/**
 * v4.0/v5.0 Total-Failure Kill-Switch check:
 * Blocks publishing whenever AI failed or legacy carried_forward/heuristic/banned slop is detected.
 */
export function shouldKillSwitchAbort(data) {
  if (!data || typeof data !== "object") return { abort: true, reason: "missing_payload" };
  if (data.ai_failed === true || data.telemetry?.aiFailed === true) {
    return { abort: true, reason: "ai_failed_flag" };
  }
  const scoreStatus = String(data.score_status || data.telemetry?.scoreStatus || "").toLowerCase();
  const aiMode = String(data.telemetry?.aiMode || "").toLowerCase();
  if (
    scoreStatus === "ai_failed" ||
    scoreStatus === "carried_forward" ||
    aiMode === "ai_failed" ||
    aiMode === "carried_forward" ||
    aiMode === "heuristic_fallback"
  ) {
    return { abort: true, reason: `slop_blocked:${aiMode || scoreStatus}` };
  }
  const blufAr = String(data.bluf?.ar || data.overall_synthesis?.ar || "");
  if (
    /يرصد\s+مرصد\s+حالياً|دوافع\s+الأطراف\s+تتقاطع\s+عند\s+أمن\s+الطاقة\s+والملاحة/i.test(blufAr) ||
    containsBannedSlop(blufAr).hasSlop
  ) {
    return { abort: true, reason: "legacy_boilerplate_detected" };
  }
  return { abort: false, reason: null };
}

function resolveNodemailer() {
  const searchBases = [
    process.env.REPORT_DEPS_DIR ? join(process.env.REPORT_DEPS_DIR, "package.json") : null,
    "/tmp/marsad-report-deps/package.json",
    join(ROOT_DIR, "package.json")
  ].filter(Boolean);

  for (const base of searchBases) {
    try {
      const req = createRequire(base);
      return req("nodemailer");
    } catch {}
  }
  throw new Error("nodemailer not found. Install into /tmp/marsad-report-deps first.");
}

export function formatKsaTimestamp(isoString) {
  return formatKsaDateTime(isoString);
}

/**
 * Message 1 (v5.0 Ultra-Clean Mobile Photo Caption):
 * Strictly <= 450 characters, Single-Source-of-Truth metrics, compact Hard Signals Strip
 * (Brent / Hormuz transits / War-Risk Insurance), RTL bidi isolation, and zero mid-word cuts.
 */
export function buildTelegramPhotoCaption(data) {
  const MAX_CAPTION_LEN = 450;
  const headerTitle = getCompactSlotHeader(data);
  const m = resolveMetrics(data);
  const ksaStamp = getCompactKsaDateTime(data?.meta?.updated_at || new Date().toISOString());
  const rawBluf =
    data?.bluf?.ar ||
    data?.overall_synthesis?.ar ||
    "رصد واقعي مستمر لتوازنات الخليج وأسواق الطاقة.";

  const gulfAvgParen = wrapRtlBidi(`(متوسط 7أ: ${m.ma7Gulf})`);
  const globalAvgParen = wrapRtlBidi(`(متوسط 7أ: ${m.ma7Global})`);
  const verifiedLabel = formatArabicCount(m.verifiedCount, {
    one: "حدث واحد موثق",
    two: "حدثان موثقان",
    few: "أحداث موثقة",
    many: "حدثاً موثقاً",
    zero: "0 أحداث موثقة"
  });
  const hardStrip = formatHardSignalsStripAr(data?.hard_signals);

  const buildCandidate = (blufMaxLen, includeStrip = true) => {
    const blufText = clipCompleteSentences(rawBluf, blufMaxLen, 2);
    const lines = [
      `<b>${escapeHtml(headerTitle)}</b> • ${escapeHtml(ksaStamp)}`,
      "",
      `الخليج: <b>${m.gulfTension}</b> ${escapeHtml(gulfAvgParen)} | العالمي: <b>${m.globalTension}</b> ${escapeHtml(globalAvgParen)} • ${escapeHtml(verifiedLabel)}`
    ];
    if (includeStrip && hardStrip) {
      lines.push(escapeHtml(hardStrip));
    }
    lines.push("", `▪️ <b>الخلاصة الحاكمة:</b> ${escapeHtml(blufText)}`);
    return lines.join("\n");
  };

  for (const blufLen of [210, 185, 160, 135, 115, 95, 75]) {
    const candidate = buildCandidate(blufLen, true);
    if (candidate.length <= MAX_CAPTION_LEN) {
      return candidate;
    }
  }
  for (const blufLen of [140, 100, 70]) {
    const candidate = buildCandidate(blufLen, false);
    if (candidate.length <= MAX_CAPTION_LEN) {
      return candidate;
    }
  }

  return buildCandidate(55, false);
}

function extractWhatChangedBullets(data) {
  const wc = data?.what_changed_since_last_run;
  if (Array.isArray(wc?.bullets_ar) && wc.bullets_ar.length) {
    return wc.bullets_ar.map((b) => smartSentenceTrim(b, 220)).filter(Boolean).slice(0, 4);
  }
  if (typeof wc?.ar === "string" && wc.ar.trim()) {
    return [smartSentenceTrim(wc.ar, 300)];
  }
  const cal = data?.calibration_review?.summary_ar;
  if (typeof cal === "string" && cal.trim()) {
    return [smartSentenceTrim(cal, 300)];
  }
  const synth = data?.overall_synthesis?.ar;
  if (typeof synth === "string" && synth.trim()) {
    return [smartSentenceTrim(synth, 300)];
  }
  return ["رصد مستمر للمتغيرات الإقليمية وأسواق الطاقة والشحن العالمي."];
}

function extractForecastAccuracy(data) {
  const stats = data?.cumulative_summary?.forecastStats;
  const raw =
    stats?.v4Graded > 0
      ? stats.v4AccuracyPct
      : data?.cumulative_summary?.forecastAccuracyPct ??
        data?.cumulative?.forecastAccuracyPct ??
        data?.calibration_review?.forecastAccuracyPct ??
        data?.meta?.forecast_accuracy_pct;
  if (raw !== null && raw !== undefined && Number.isFinite(Number(raw))) {
    return `${Math.round(Number(raw))}%`;
  }
  const grades = Array.isArray(data?.forecast_grades) ? data.forecast_grades : [];
  const graded = grades.filter((g) =>
    ["VERIFIED", "PARTIAL", "REFUTED"].includes(String(g?.status || "").toUpperCase())
  );
  if (graded.length) {
    const score = graded.reduce((acc, g) => {
      const st = String(g.status).toUpperCase();
      return acc + (st === "VERIFIED" ? 1 : st === "PARTIAL" ? 0.5 : 0);
    }, 0);
    return `${Math.round((score / graded.length) * 100)}%`;
  }
  return null;
}

/**
 * v5.0 Calibration Footer Formatter — permanently kills the misleading `دقة التوقعات 0%` bug:
 * - When `forecastStats` is present and `v4Graded < 5`, displays `بناء سجل v5 (X/5 مقيّم)`.
 * - When `v4Graded >= 5`, displays `دقة التوقعات (v5): XX%` + optional Brier score.
 * - NEVER renders `0%` when no meaningful v4/v5 graded sample exists.
 */
export function formatCalibrationFooterLine(data, { archiveDir = ARCHIVE_DIR, ruleMax = 120 } = {}) {
  const activeRuleTxt = smartSentenceTrim(extractActiveCalibrationRule(data, archiveDir), ruleMax);
  const stats = data?.cumulative_summary?.forecastStats;

  if (stats && typeof stats === "object") {
    const v4Graded = Math.max(0, Number(stats.v4Graded ?? stats.v4GradedCount ?? 0));
    const v4Acc = Number(stats.v4AccuracyPct);
    const brier = Number(stats.brierScore);
    const brierPart = Number.isFinite(brier) ? ` ${wrapRtlBidi(`(Brier: ${brier.toFixed(2)})`)}` : "";
    if (v4Graded >= 5 && Number.isFinite(v4Acc)) {
      return `<b>📊 المعايرة:</b> دقة التوقعات (v5): <b>${Math.round(v4Acc)}%</b>${escapeHtml(brierPart)} • ${escapeHtml(activeRuleTxt)}`;
    }
    return `<b>📊 المعايرة:</b> بناء سجل v5 ${escapeHtml(wrapRtlBidi(`(${v4Graded}/5 مقيّم)`))} • ${escapeHtml(activeRuleTxt)}`;
  }

  const acc = extractForecastAccuracy(data);
  if (!acc || acc === "0%") {
    return `<b>📊 المعايرة:</b> بناء سجل v5 ${escapeHtml(wrapRtlBidi("(0/5 مقيّم)"))} • ${escapeHtml(activeRuleTxt)}`;
  }
  return `<b>📊 المعايرة:</b> دقة التوقعات <b>${escapeHtml(acc)}</b> • ${escapeHtml(activeRuleTxt)}`;
}

function extractActiveCalibrationRule(data, archiveDir = ARCHIVE_DIR) {
  const fromPayload =
    Array.isArray(data?.calibration_lessons) && data.calibration_lessons.length
      ? data.calibration_lessons[data.calibration_lessons.length - 1]
      : data?.cumulative_summary?.latestCalibrationLesson || null;
  if (fromPayload?.ruleForFutureRuns) {
    return smartSentenceTrim(fromPayload.ruleForFutureRuns, 120);
  }
  try {
    const calMem = loadCalibrationMemory(archiveDir);
    const last = calMem.lessons?.[calMem.lessons.length - 1];
    if (last?.ruleForFutureRuns) return smartSentenceTrim(last.ruleForFutureRuns, 120);
  } catch {}
  return "تقييد المؤشرات بوقائع ميدانية مزدوجة المصدر وإشارات السوق الصلبة.";
}

/**
 * Safely splits atomic HTML blocks into messages strictly <= maxLen chars without mid-word cuts.
 */
function chunkHtmlBlocks(blocks, maxLen = 2200) {
  const chunks = [];
  let current = "";

  for (const rawBlock of blocks) {
    const block = String(rawBlock || "").trim();
    if (!block) continue;

    if (!current) {
      if (block.length <= maxLen) {
        current = block;
      } else {
        const subLines = block.split("\n");
        let sub = "";
        for (const line of subLines) {
          const safeLine = line.length <= maxLen ? line : smartSentenceTrim(line, maxLen);
          if (!sub) {
            sub = safeLine;
          } else if (sub.length + 1 + safeLine.length <= maxLen) {
            sub += `\n${safeLine}`;
          } else {
            chunks.push(sub);
            sub = safeLine;
          }
        }
        current = sub;
      }
      continue;
    }

    if (current.length + 2 + block.length <= maxLen) {
      current += `\n\n${block}`;
    } else {
      chunks.push(current);
      current = block.length <= maxLen ? block : smartSentenceTrim(block, maxLen);
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks.length ? chunks : ["📡 <b>مرصد v4.0</b> — لا توجد بيانات متاحة حالياً."];
}

const NUMBER_EMOJIS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣"];

/**
 * Message 2 (v4.0 Airy, Scannable Mobile Executive Memo, target <= 2,200 chars):
 * - 3 Core Strategic Dossiers ONLY (4 ONLY if emergency/FLASH_CRISIS)
 * - Strips redundant city prefixes from titles
 * - Omits `• أثر الخليج:` line completely when `gulf_impact_level === "low"` or empty
 * - Uses smartSentenceTrim (ZERO mid-word truncation / ZERO unclosed parentheses)
 * - Uses Arabic pluralization & RTL bidi isolation (`\u2067...\u2069`)
 */
export function buildTelegramBriefMessages(data, { archiveDir = ARCHIVE_DIR } = {}) {
  const runMode = data?.meta?.run_mode || data?.run_snapshot?.runMode || EXECUTION_MODES.SCHEDULED_BRIEF;
  const isEmergency =
    runMode === EXECUTION_MODES.FLASH_CRISIS || data?.metrics?.alert_level === "emergency";
  const maxDossiers = isEmergency ? 4 : 3;
  const eventById = new Map((data?.events || []).map((e) => [e.id || e.eventId, e]));

  const rawDossiers =
    Array.isArray(data?.core_dossiers) && data.core_dossiers.length
      ? data.core_dossiers.slice(0, maxDossiers)
      : selectTopHotspots(data?.events || [], maxDossiers).map((ev) => ({
          title_ar: stripRedundantCityPrefix(
            ev.title_ar || ev.title_en || "",
            ev.location_ar || "",
            ev.location_en || ""
          ),
          reality_vs_noise_short: smartSentenceTrim(
            ev.summary_ar || "وقائع ميدانية موثقة تتقدم على الضجيج الإعلامي.",
            150
          ),
          gulf_impact_level: ev.region === "mena" || ev.is_gulf_impact ? "high" : "low",
          gulf_impact_short:
            ev.region === "mena" || ev.is_gulf_impact
              ? "يمس أمن الخليج وعلاوة مخاطر الطاقة والملاحة مباشرة."
              : "",
          event_id: ev.id || ev.eventId || "",
          source_name:
            ev.sourceName || ev.sources?.[0]?.source_ar || ev.sources?.[0]?.source_en || "مصدر موثق",
          source_tier: getEventTier(ev),
          source_url: ev.sourceUrl || ev.sources?.[0]?.url || "",
          published_at: ev.publishedAtUtc || ev.published_at || "",
          corroboration_count: getEventCorroborationCount(ev)
        }));

  const rawSignposts =
    Array.isArray(data?.signposts_72h) && data.signposts_72h.length
      ? data.signposts_72h.slice(0, 3)
      : (data?.calibration_review?.watchpoints || []).slice(0, 3);

  const renderMessage = (realityMax, impactMax, signpostMax, ruleMax) => {
    const blocks = [];

    rawDossiers.slice(0, maxDossiers).forEach((ds, idx) => {
      const linked = eventById.get(ds.event_id) || null;
      const numIcon = NUMBER_EMOJIS[idx] || `${idx + 1}.`;
      const rawTitle = ds.title_ar || linked?.title_ar || `ملف استراتيجي ${idx + 1}`;
      const cleanTitle = stripRedundantCityPrefix(
        rawTitle,
        linked?.location_ar || "",
        linked?.location_en || ""
      );
      const title = smartSentenceTrim(cleanTitle, 78);
      const reality = smartSentenceTrim(
        ds.reality_vs_noise_short || ds.signal_vs_noise_ar || linked?.summary_ar || "تطور ميداني موثق.",
        realityMax
      );

      const impactLevel = String(ds.gulf_impact_level || "").toLowerCase();
      const rawImpact =
        impactLevel === "low"
          ? ""
          : String(ds.gulf_impact_short || ds.incentives_and_gulf_impact_ar || "").trim();
      const impact = rawImpact ? smartSentenceTrim(rawImpact, impactMax) : "";

      const srcName = smartSentenceTrim(
        ds.source_name ||
          linked?.sourceName ||
          linked?.sources?.[0]?.source_ar ||
          linked?.sources?.[0]?.source_en ||
          "مصدر موثق",
        32
      );
      const tier = getEventTier(ds.source_tier ? { sourceTier: ds.source_tier } : linked);
      const url = safeHttpUrl(ds.source_url || linked?.sourceUrl || linked?.sources?.[0]?.url);
      const pubIso =
        ds.published_at || linked?.publishedAtUtc || linked?.published_at || data?.meta?.updated_at;
      const time12 = formatKsaTime12Short(pubIso) || formatKsaTime12Short(data?.meta?.updated_at);
      const corrCount = Math.max(
        1,
        Number(ds.corroboration_count || linked?.corroborationCount || linked?.source_count || 1)
      );
      const corrLabel = formatArabicCount(corrCount, {
        one: "مصدر واحد",
        two: "مصدران",
        few: "مصادر",
        many: "مصدراً",
        zero: "0 مصادر"
      });
      const corrBadge =
        corrCount >= 2 ? `✅ مؤكد ${wrapRtlBidi(`(${corrLabel})`)}` : "⚠️ مصدر واحد";

      const lines = [
        `<b>${numIcon} ${escapeHtml(title)}</b>`,
        `• <b>الواقع:</b> ${escapeHtml(reality)}`
      ];
      if (impact && impactLevel !== "low") {
        lines.push(`• <b>أثر الخليج:</b> ${escapeHtml(impact)}`);
      }
      lines.push(
        `• 🔗 <a href="${escapeHtml(url)}">${escapeHtml(srcName)} ${escapeHtml(wrapRtlBidi(`(${tier})`))}</a> • ${escapeHtml(time12)} • ${escapeHtml(corrBadge)}`
      );

      blocks.push(lines.join("\n"));
    });

    const spLines = ["<b>🎯 تراقبه خلال 72 ساعة:</b>"];
    if (rawSignposts.length) {
      rawSignposts.forEach((sp) => {
        const txt = typeof sp === "string" ? sp : sp?.ar || sp?.en || "";
        if (txt) spLines.push(`• ${escapeHtml(smartSentenceTrim(txt, signpostMax))}`);
      });
    } else {
      spLines.push("• حركة الناقلات وأقساط التأمين الحربي عبر هرمز وباب المندب.");
      spLines.push("• أي تغير عملياتي في قواعد الاشتباك أو التموضع العسكري الإقليمي.");
      spLines.push("• مسار خام برنت والإشارات الرسمية لأوبك+.");
    }
    blocks.push(spLines.join("\n"));

    blocks.push(formatCalibrationFooterLine(data, { archiveDir, ruleMax }));

    return blocks.join("\n\n");
  };

  // Fit cleanly in a single ultra-scannable message <= 2,200 chars using sentence/word-safe trim
  const budgets = [
    [165, 155, 115, 125],
    [145, 138, 100, 110],
    [125, 120, 90, 95],
    [110, 105, 80, 82]
  ];
  for (const [rLen, iLen, sLen, cLen] of budgets) {
    const single = renderMessage(rLen, iLen, sLen, cLen);
    if (single.length <= 2200) {
      return [single];
    }
  }

  const compact = renderMessage(110, 105, 80, 82);
  return chunkHtmlBlocks(compact.split("\n\n"), 2200);
}

export function buildTelegramBriefHtml(data) {
  return buildTelegramBriefMessages(data)[0];
}

export function buildTelegramInlineKeyboard(driveUrl = DRIVE_FOLDER_URL) {
  return {
    inline_keyboard: [
      [
        { text: "🌐 غرفة العمليات", url: `${LIVE_SITE_URL}/` },
        { text: "📊 الأرشيف التراكمي", url: driveUrl || DRIVE_FOLDER_URL }
      ]
    ]
  };
}

export function buildEmailSubject(data) {
  const m = resolveMetrics(data);
  const escalated = isHighPriorityEscalation(data);
  const date = (data?.meta?.updated_at || new Date().toISOString()).slice(0, 10);
  const prefix = escalated ? "🚨 تصعيد حرج | " : "";
  return `${prefix}مرصد v5.0 | الخليج ${m.gulfTension}/100 • العالمي ${m.globalTension}/100 (${date})`;
}

export function buildArabicEmailHtml(data) {
  const m = resolveMetrics(data);
  const deltaStr = formatDeltaStr(m.globalDelta7d);
  const tensionColor = m.globalTension >= 80 ? "#ef4444" : m.globalTension >= 65 ? "#f59e0b" : "#06b6d4";
  const ksaStamp =
    data?.run_snapshot?.timestampKsa || formatKsaDateTime(data?.meta?.updated_at);
  const escalated = isHighPriorityEscalation(data);
  const forecastAcc = extractForecastAccuracy(data) || "بناء سجل v5";

  const changedHtml = extractWhatChangedBullets(data)
    .map((b) => `<li style="margin-bottom:5px;">${escapeHtml(b)}</li>`)
    .join("");

  const lenses = [
    { key: "economic", label: "الزاوية الاقتصادية", color: "#10b981" },
    { key: "military_strategic", label: "الزاوية العسكرية والاستراتيجية", color: "#ef4444" },
    { key: "social", label: "الزاوية الاجتماعية والإنسانية", color: "#f59e0b" },
    { key: "diplomatic_political", label: "الزاوية الدبلوماسية والسياسية", color: "#06b6d4" }
  ];

  const lensesRows = lenses
    .map((cfg) => {
      const l = data?.four_lenses?.[cfg.key] || {};
      return `
        <tr>
          <td style="padding:10px 14px;background:#111a2b;border-radius:8px;border-right:4px solid ${cfg.color};">
            <div style="font-size:13px;font-weight:700;color:${cfg.color};margin-bottom:4px;">${escapeHtml(cfg.label)}</div>
            <div style="font-size:13px;font-weight:700;color:#f1f5f9;margin-bottom:3px;">${escapeHtml(l.headline_ar || "")}</div>
            <div style="font-size:12px;color:#cbd5e1;line-height:1.6;">${escapeHtml(l.analysis_ar || "")}</div>
          </td>
        </tr>
        <tr><td style="height:8px;"></td></tr>
      `;
    })
    .join("");

  const top5 = selectTopHotspots(data?.events || [], 5);
  const top5Html = top5
    .map((ev, i) => {
      const url = safeHttpUrl(ev?.sourceUrl || ev?.sources?.[0]?.url);
      const src = ev?.sourceName || ev?.sources?.[0]?.source_ar || ev?.sources?.[0]?.source_en || "المصدر";
      const tier = getEventTier(ev);
      const corrCount = getEventCorroborationCount(ev);
      const corrBadge = corrCount >= 2 ? `✅ مؤكد (${corrCount} مصادر)` : "⚠️ مصدر واحد";
      const ksaShort = ev?.publishedTimeKsaShort || formatKsaShortTime(ev?.publishedAtUtc || ev?.published_at);
      const badgeColor = ev.severity >= 5 ? "#dc2626" : ev.severity === 4 ? "#d97706" : "#0284c7";
      return `
        <tr>
          <td style="padding:9px 12px;background:#0e1726;border-bottom:1px solid #1e293b;">
            <span style="display:inline-block;background:${badgeColor};color:#ffffff;font-family:monospace;font-size:11px;font-weight:700;padding:2px 6px;border-radius:4px;margin-left:6px;">S${ev.severity}</span>
            <span style="display:inline-block;background:#1e293b;color:#34d399;font-family:monospace;font-size:11px;font-weight:700;padding:2px 6px;border-radius:4px;margin-left:6px;">${escapeHtml(tier)}</span>
            <span style="font-size:12px;color:#38bdf8;font-weight:700;">${escapeHtml(ev.location_display_ar || ev.location_ar || "")}</span>
            <div style="font-size:13px;font-weight:700;color:#f8fafc;margin:4px 0 3px;">${i + 1}. ${escapeHtml(stripRedundantCityPrefix(ev.title_ar || "", ev.location_ar || "", ev.location_en || ""))}</div>
            <div style="font-size:12px;color:#94a3b8;line-height:1.5;">${escapeHtml(ev.summary_ar || "")}</div>
            <div style="margin-top:5px;font-size:11px;color:#94a3b8;">
              <a href="${escapeHtml(url)}" style="color:#38bdf8;text-decoration:none;">[${escapeHtml(src)} — ${escapeHtml(tier)}] ↗</a>
              • ${escapeHtml(ksaShort)} • ${escapeHtml(corrBadge)}
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#060a12;font-family:'IBM Plex Sans Arabic',Tahoma,Arial,sans-serif;direction:rtl;text-align:right;color:#e2e8f0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#060a12;padding:20px 10px;">
    <tr>
      <td align="center">
        <table role="presentation" width="660" cellpadding="0" cellspacing="0" style="max-width:660px;width:100%;background:#0b1220;border:1px solid #1e293b;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:20px 22px;background:linear-gradient(135deg,#070d18,#10203a);border-bottom:2px solid #06b6d4;">
              ${escalated ? `<div style="display:inline-block;padding:4px 10px;border-radius:6px;background:#7f1d1d;color:#fecaca;font-size:12px;font-weight:700;margin-bottom:8px;">🚨 تنبيه طارئ — أولوية قصوى</div>` : ""}
              <div style="font-size:20px;font-weight:700;color:#ffffff;">مرصد | Marsad Intel v4.0</div>
              <div style="font-size:12px;color:#94a3b8;margin-top:3px;">${escapeHtml(getCompactSlotHeader(data))} • ${escapeHtml(ksaStamp)} • ${escapeHtml(formatEngineLabel(data?.telemetry))}</div>
              <div style="margin-top:12px;display:inline-block;padding:6px 14px;border-radius:999px;background:rgba(239,68,68,0.16);border:1px solid ${tensionColor};color:${tensionColor};font-size:13px;font-weight:700;">
                الخليج: ${m.gulfTension}/100 • العالمي: ${m.globalTension}/100 (${escapeHtml(deltaStr)}) • دقة التوقعات: ${escapeHtml(forecastAcc)}
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 22px 8px;">
              <div style="font-size:14px;font-weight:700;color:#06b6d4;margin-bottom:8px;">ما تغيّر عن القراءة السابقة</div>
              <ul style="margin:0;padding:12px 24px 12px 14px;background:#111a2b;border:1px solid #1e3a5f;border-radius:8px;font-size:13px;color:#f1f5f9;line-height:1.7;">
                ${changedHtml}
              </ul>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 22px 4px;">
              <div style="font-size:14px;font-weight:700;color:#06b6d4;margin-bottom:8px;">تحليل الزوايا الأربع</div>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                ${lensesRows}
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 22px 14px;">
              <div style="font-size:14px;font-weight:700;color:#06b6d4;margin-bottom:8px;">الأحداث الموثقة (أبرز 5 بؤر)</div>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
                ${top5Html}
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:14px 22px 20px;background:#080e1a;border-top:1px solid #1e293b;">
              <div style="font-size:13px;font-weight:700;color:#f8fafc;margin-bottom:10px;">روابط غرفة العمليات والتحليل التراكمي</div>
              <div style="line-height:2;">
                <a href="${LIVE_SITE_URL}/" style="display:inline-block;padding:6px 12px;margin:2px 0 2px 6px;background:#06b6d4;color:#04111d;font-size:12px;font-weight:700;border-radius:6px;text-decoration:none;">غرفة العمليات الحية</a>
                <a href="${LIVE_SITE_URL}/reports/marsad-cumulative-intel.xlsx" style="display:inline-block;padding:6px 12px;margin:2px 0 2px 6px;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:700;border-radius:6px;text-decoration:none;border:1px solid #334155;">ملف التحليل التراكمي (.xlsx)</a>
                <a href="${escapeHtml(LIVE_SHEET_URL || DRIVE_FOLDER_URL)}" style="display:inline-block;padding:6px 12px;margin:2px 0 2px 6px;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:700;border-radius:6px;text-decoration:none;border:1px solid #334155;">جدول البيانات التراكمي (Drive/Sheets)</a>
                <a href="${LIVE_SITE_URL}/reports/marsad-map.png" style="display:inline-block;padding:6px 12px;margin:2px 0 2px 6px;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:700;border-radius:6px;text-decoration:none;border:1px solid #334155;">خريطة الموقف PNG</a>
              </div>
              <div style="font-size:11px;color:#64748b;margin-top:12px;">
                مرصد (Marsad Intel v4.0) — لأغراض المتابعة المعلوماتية فقط وليس نصيحة مالية أو استثمارية.
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function dispatchReports({
  latestJsonPath = LATEST_JSON_PATH,
  reportsDir = REPORTS_DIR,
  mapPngPath = null,
  dryRun = String(process.env.DRY_RUN || "").toLowerCase() === "true",
  skipAiAndTelegram = process.env.SKIP_AI_AND_TELEGRAM === "true",
  gmailUser = process.env.GMAIL_USER || "",
  gmailAppPassword = process.env.GMAIL_APP_PASSWORD || "",
  reportToEmail = process.env.REPORT_TO_EMAIL || "",
  telegramBotToken = process.env.TELEGRAM_BOT_TOKEN || "",
  telegramChatId = process.env.TELEGRAM_CHAT_ID || "",
  fetchImpl = fetch,
  createTransportImpl = null
} = {}) {
  const results = {
    email: { skipped: true, ok: true },
    telegram: { skipped: true, ok: true },
    killed: false,
    dryRun: Boolean(dryRun)
  };

  if (skipAiAndTelegram && !dryRun) {
    console.log("[Marsad Notify] Skipped cleanly: SKIP_AI_AND_TELEGRAM=true.");
    return results;
  }

  if (!existsSync(latestJsonPath)) {
    console.log("[Marsad Notify] Skipped: latest.json not found.");
    return results;
  }

  const data = JSON.parse(readFileSync(latestJsonPath, "utf8"));

  const writeStepSummary = (res) => {
    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (!summaryFile) return;
    try {
      const tg = res.telegram || {};
      const statusTxt = res.killed
        ? `🛑 Kill-Switch Aborted (${res.killReason})`
        : res.dryRun
          ? "🧪 Dry-Run Preview Only (Zero Telegram Sends)"
          : tg.skipped
            ? `⏭️ Telegram Skipped (${tg.reason || "unconfigured"})`
            : tg.ok
              ? `✅ Telegram Sent (photo=${tg.photoSent ? "ok" : "none"}, msgs=${tg.chunksCount || 1})`
              : `❌ Telegram Failed (${tg.error || "unknown"})`;
      appendFileSync(summaryFile, `\n### 📨 Dispatch Status\n- ${statusTxt}\n`, "utf8");
    } catch {}
  };

  // v4.0/v5.0 Kill-Switch: NEVER publish broken AI / carried_forward / boilerplate slop to Telegram or Gmail
  const ks = shouldKillSwitchAbort(data);
  if (ks.abort) {
    console.error(
      `[Marsad Notify KILL-SWITCH] Aborted dispatch cleanly (${ks.reason}). Zero slop sent to Telegram/Email.`
    );
    const killRes = {
      email: { skipped: true, ok: true, reason: `kill_switch:${ks.reason}` },
      telegram: { skipped: true, ok: true, reason: `kill_switch:${ks.reason}` },
      killed: true,
      killReason: ks.reason,
      dryRun: Boolean(dryRun)
    };
    writeStepSummary(killRes);
    return killRes;
  }

  // v5.0 Dry-Run Preview Mode: render full Telegram payload & log preview WITHOUT sending
  if (dryRun) {
    const caption = buildTelegramPhotoCaption(data);
    const messages = buildTelegramBriefMessages(data);
    const inlineKeyboard = buildTelegramInlineKeyboard();
    console.log("================ [Marsad v5.0 DRY-RUN TELEGRAM PREVIEW] ================");
    console.log(`[Photo Caption (${caption.length} chars)]\n${caption}\n`);
    messages.forEach((msg, idx) => {
      console.log(`[HTML Brief Message ${idx + 1} (${msg.length} chars)]\n${msg}\n`);
    });
    console.log("========================================================================");
    const dryRes = {
      email: { skipped: true, ok: true, reason: "dry_run" },
      telegram: { skipped: true, ok: true, reason: "dry_run" },
      killed: false,
      dryRun: true,
      caption,
      messages,
      inlineKeyboard
    };
    writeStepSummary(dryRes);
    return dryRes;
  }

  const resolvedMapPath = mapPngPath || (reportsDir ? join(reportsDir, "marsad-map.png") : MAP_PNG_PATH);
  const cumulativeXlsxPath = reportsDir
    ? join(reportsDir, "marsad-cumulative-intel.xlsx")
    : CUMULATIVE_XLSX_PATH;

  // Channel A: Optional Gmail SMTP (nodemailer) — map PNG attachment + cumulative dashboard/Excel links
  if (gmailUser && gmailAppPassword) {
    const to = reportToEmail || gmailUser;
    const subject = buildEmailSubject(data);
    const html = buildArabicEmailHtml(data);
    const attachments = [];
    if (existsSync(resolvedMapPath)) {
      attachments.push({
        filename: "marsad-map.png",
        path: resolvedMapPath,
        contentType: "image/png"
      });
    }
    if (existsSync(cumulativeXlsxPath)) {
      attachments.push({
        filename: "marsad-cumulative-intel.xlsx",
        path: cumulativeXlsxPath,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      });
    }

    try {
      const transport = createTransportImpl
        ? createTransportImpl()
        : resolveNodemailer().createTransport({
            service: "gmail",
            auth: { user: gmailUser, pass: gmailAppPassword }
          });

      const info = await transport.sendMail({
        from: `"Marsad Intel (مرصد)" <${gmailUser}>`,
        to,
        subject,
        html,
        attachments
      });
      console.log(
        `[Marsad Notify] Gmail SMTP sent to ${to} (${info?.messageId || "ok"}, ${attachments.length} attachments).`
      );
      results.email = {
        skipped: false,
        ok: true,
        to,
        messageId: info?.messageId || "ok",
        attachmentsCount: attachments.length
      };
    } catch (err) {
      console.error(`[Marsad Notify] Gmail SMTP error: ${err.message}`);
      results.email = { skipped: false, ok: false, error: err.message };
    }
  } else {
    console.log("[Marsad Notify] Gmail SMTP skipped (GMAIL_USER / GMAIL_APP_PASSWORD not configured).");
  }

  // Channel B: Telegram Image-First Delivery — Message 1: sendPhoto (PNG) + Message 2+: sendMessage (HTML + Inline Keyboard)
  if (telegramBotToken && telegramChatId) {
    const encodedToken = encodeURIComponent(telegramBotToken);
    let photoSent = false;
    let photoMessageId = null;
    const messageIds = [];

    try {
      // Message 1: Direct multipart/form-data upload of local marsad-map.png
      if (existsSync(resolvedMapPath)) {
        const caption = buildTelegramPhotoCaption(data);
        const form = new FormData();
        form.append("chat_id", String(telegramChatId));
        form.append(
          "photo",
          new Blob([readFileSync(resolvedMapPath)], { type: "image/png" }),
          "marsad-map.png"
        );
        form.append("caption", caption);
        form.append("parse_mode", "HTML");

        const photoUrl = `https://api.telegram.org/bot${encodedToken}/sendPhoto`;
        const photoRes = await fetchImpl(photoUrl, {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(30000)
        });
        const photoBody = await photoRes.json().catch(() => ({}));
        if (!photoRes.ok || photoBody.ok === false) {
          console.error(
            `[Marsad Notify] Telegram sendPhoto warning: HTTP ${photoRes.status}: ${photoBody.description || "Telegram photo error"}`
          );
        } else {
          photoSent = true;
          photoMessageId = photoBody?.result?.message_id || null;
          console.log(
            `[Marsad Notify] Telegram map photo sent to chat ${telegramChatId} (msg_id=${photoMessageId || "ok"}, caption=${caption.length} chars).`
          );
        }
      } else {
        console.log(`[Marsad Notify] Tactical map not found at ${resolvedMapPath}; sending HTML briefing only.`);
      }

      // Message 2+: Structured HTML briefing + inline keyboard on final message
      const messages = buildTelegramBriefMessages(data);
      const reply_markup = buildTelegramInlineKeyboard();
      const msgUrl = `https://api.telegram.org/bot${encodedToken}/sendMessage`;

      for (let i = 0; i < messages.length; i++) {
        const isFinal = i === messages.length - 1;
        const payload = {
          chat_id: String(telegramChatId),
          text: messages[i],
          parse_mode: "HTML",
          disable_web_page_preview: true,
          ...(isFinal ? { reply_markup } : {})
        };

        const res = await fetchImpl(msgUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30000)
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.ok === false) {
          throw new Error(`HTTP ${res.status}: ${body.description || "Telegram error"}`);
        }
        messageIds.push(body?.result?.message_id || null);
      }

      const lastMessageId = messageIds[messageIds.length - 1] || null;
      console.log(
        `[Marsad Notify] Telegram HTML briefing sent to chat ${telegramChatId} (${messages.length} msg(s), last_id=${lastMessageId || "ok"}).`
      );
      results.telegram = {
        skipped: false,
        ok: true,
        photoSent,
        photoMessageId,
        messageIds,
        messageId: lastMessageId,
        chunksCount: messages.length,
        escalationAlert: isHighPriorityEscalation(data)
      };
    } catch (err) {
      console.error(`[Marsad Notify] Telegram error: ${err.message}`);
      results.telegram = { skipped: false, ok: false, photoSent, error: err.message };
    }
  } else {
    console.log("[Marsad Notify] Telegram skipped (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not configured).");
  }

  writeStepSummary(results);
  return results;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  dispatchReports().catch((err) => {
    console.error("[Marsad Notify] Fatal error:", err.message);
    process.exitCode = 0;
  });
}
