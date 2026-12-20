import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARCHIVE_DIR,
  CUMULATIVE_XLSX_PATH,
  DRIVE_FOLDER_URL,
  EXECUTION_MODES,
  GEMINI_4_MODEL_SET,
  LATEST_JSON_PATH,
  LIVE_SHEET_URL,
  LIVE_SITE_URL,
  MAP_PNG_PATH,
  REPORTS_DIR,
  formatKsaDateTime,
  formatKsaShortTime,
  getScheduledSlotMeta
} from "./schema.mjs";
import { loadCalibrationMemory } from "./lib/archive.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

const GULF_ENERGY_CHOKEPOINT_RE =
  /hormuz|bab[\s_-]*el[\s_-]*mandeb|red[\s_-]*sea|suez|persian[\s_-]*gulf|arabian[\s_-]*gulf|gulf|riyadh|saudi|uae|qatar|kuwait|bahrain|oman|aramco|fujairah|ras[\s_-]*tanura|هرمز|باب\s*المندب|البحر\s*الأحمر|السويس|الخليج|الرياض|السعودية|الإمارات|قطر|الكويت|البحرين|عُمان|عمان|أرامكو|الفجيرة|رأس\s*تنورة/i;

const GEN4_LABELS = Object.freeze({
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-helium": "Gemini Helium",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen"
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

function truncateText(text, maxLen) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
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

function tierRank(ev) {
  const tier = getEventTier(ev);
  if (tier === "T1") return 1;
  if (tier === "T2") return 2;
  return 3;
}

function getEventCorroborationCount(ev) {
  return Math.max(
    1,
    Number(ev?.corroborationCount ?? ev?.source_count ?? ev?.sources?.length ?? 1)
  );
}

function getGlobalTension(data) {
  return Math.max(
    0,
    Math.min(100, Math.round(Number(data?.global_tension ?? data?.tension_index ?? data?.run_snapshot?.globalTension) || 55))
  );
}

function getGulfTension(data) {
  const raw =
    data?.gulf_tension ??
    data?.run_snapshot?.gulfTension ??
    data?.tension_index ??
    55;
  return Math.max(0, Math.min(100, Math.round(Number(raw) || 55)));
}

function getMa7Global(data) {
  return Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Number(
          data?.ma7_global ??
            data?.run_snapshot?.ma7Global ??
            data?.cumulative_summary?.ma7Global ??
            data?.cumulative_summary?.baseline7dGlobal ??
            getGlobalTension(data)
        )
      )
    )
  );
}

function getMa7Gulf(data) {
  return Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Number(
          data?.ma7_gulf ??
            data?.run_snapshot?.ma7Gulf ??
            data?.cumulative_summary?.ma7Gulf ??
            data?.cumulative_summary?.baseline7dGulf ??
            getGulfTension(data)
        )
      )
    )
  );
}

function formatDeltaStr(delta) {
  const d = Math.round(Number(delta) || 0);
  if (d > 0) return `▲ +${d}`;
  if (d < 0) return `▼ ${d}`;
  return "• 0";
}

function getDynamicSlotHeader(data) {
  const runMode = data?.meta?.run_mode || data?.run_snapshot?.runMode || EXECUTION_MODES.SCHEDULED_BRIEF;
  if (runMode === EXECUTION_MODES.FLASH_CRISIS || isHighPriorityEscalation(data)) {
    return "🚨 تنبيه استراتيجي طارئ";
  }
  const slotMeta = getScheduledSlotMeta(data?.meta?.updated_at || new Date().toISOString());
  return `🧭 ${slotMeta.labelAr}`;
}

function formatGen4EngineLabel(telemetry) {
  if (!telemetry || telemetry.aiMode === "heuristic_fallback" || telemetry.aiMode === "carried_forward") {
    return "ترحيل مضبوط";
  }
  const passModels = telemetry.passModels || {};
  const candidates = [
    passModels.pass3,
    passModels.pass2,
    passModels.pass1,
    ...(Array.isArray(telemetry.modelsUsed) ? telemetry.modelsUsed : []),
    telemetry.activeDeepModel,
    telemetry.activeFastModel
  ];
  const validGen4 = candidates.find((m) => GEMINI_4_MODEL_SET.has(String(m || "").trim()));
  const tierSuffix =
    telemetry.apiTierMode === "paid_gen4"
      ? "Paid Gen-4"
      : telemetry.apiTierMode === "free_gen4"
        ? "Free Gen-4"
        : "Gen-4";
  if (validGen4) {
    return `${GEN4_LABELS[validGen4]} (${tierSuffix})`;
  }
  return telemetry.aiMode === "gemini_live" ? `Gemini Gen-4 (${tierSuffix})` : "ترحيل مضبوط";
}

/**
 * Deterministic geo-validated hotspot selector matching marsad-map.png pins 1..5 verbatim.
 */
export function selectTopHotspots(events, limit = 5) {
  const mappable = [...(events || [])].filter(
    (e) =>
      e &&
      !e.excludeFromMap &&
      e.geoValidated !== false
  );
  const pool = mappable.length > 0 ? mappable : [...(events || [])].filter((e) => e && !e.excludeFromMap);
  return pool
    .sort(
      (a, b) =>
        (Number(b?.severity) || 0) - (Number(a?.severity) || 0) ||
        (Number(b?.corroborationCount || b?.source_count || 1)) -
          (Number(a?.corroborationCount || a?.source_count || 1)) ||
        tierRank(a) - tierRank(b)
    )
    .slice(0, Math.max(0, limit));
}

/**
 * Triggers high-priority escalation banner if run_mode === FLASH_CRISIS OR global tension jumped >= 8
 * OR any confirmed (corroboration >= 2 or T1) Gulf/Energy chokepoint S5 event is active.
 */
export function isHighPriorityEscalation(data) {
  if ((data?.meta?.run_mode || data?.run_snapshot?.runMode) === EXECUTION_MODES.FLASH_CRISIS) {
    return true;
  }
  if ((Number(data?.tension_delta) || 0) >= 8) {
    return true;
  }
  const events = Array.isArray(data?.events) ? data.events : [];
  return events.some((ev) => {
    const sev = Number(ev?.severity) || 0;
    if (sev < 5) return false;
    const corr = getEventCorroborationCount(ev);
    const tier = getEventTier(ev);
    const confirmed = corr >= 2 || tier === "T1";
    if (!confirmed) return false;

    const hay = [
      ev?.location_id,
      ev?.chokepoint_id,
      ev?.location_ar,
      ev?.location_en,
      ev?.title_ar,
      ev?.title_en
    ]
      .filter(Boolean)
      .join(" ");

    const isChokepoint = Boolean(ev?.is_chokepoint || ev?.chokepoint_id);
    const isGulfEnergy =
      ev?.category === "energy" && (ev?.region === "mena" || GULF_ENERGY_CHOKEPOINT_RE.test(hay));
    const isGulfChokepoint = GULF_ENERGY_CHOKEPOINT_RE.test(
      `${ev?.location_id || ""} ${ev?.chokepoint_id || ""} ${ev?.location_ar || ""} ${ev?.location_en || ""}`
    );

    return isChokepoint || isGulfEnergy || isGulfChokepoint;
  });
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
 * Message 1 (v3.5 Personal Realist Desk): Telegram sendPhoto caption — strictly <= 900 characters.
 */
export function buildTelegramPhotoCaption(data) {
  const MAX_CAPTION_LEN = 900;
  const headerTitle = getDynamicSlotHeader(data);
  const globalTension = getGlobalTension(data);
  const gulfTension = getGulfTension(data);
  const ma7Global = getMa7Global(data);
  const ma7Gulf = getMa7Gulf(data);
  const ksaStamp =
    data?.run_snapshot?.timestampKsa || formatKsaDateTime(data?.meta?.updated_at);
  const rawBluf = data?.bluf?.ar || data?.overall_synthesis?.ar || "رصد واقعي مستمر لتوازنات الخليج وأسواق الطاقة.";
  const top5 = selectTopHotspots(data?.events || [], 5);

  const buildCandidate = (blufMaxLen, pinCount, pinTitleLen) => {
    const lines = [
      `<b>${escapeHtml(headerTitle)}</b>`,
      `🕒 ${escapeHtml(ksaStamp)}`,
      "",
      `▪️ <b>الخلاصة الحاكمة:</b> ${escapeHtml(truncateText(rawBluf, blufMaxLen))}`,
      "",
      `▪️ <b>مؤشر المسار:</b> الخليج <b>${gulfTension}</b> (متوسط 7 أيام ${ma7Gulf}) | العالمي <b>${globalTension}</b> (متوسط 7 أيام ${ma7Global})`
    ];

    const slice = top5.slice(0, pinCount);
    if (slice.length) {
      lines.push("📍 <b>بؤر الخريطة:</b>");
      slice.forEach((ev, idx) => {
        const sev = Math.max(1, Math.min(5, Math.round(Number(ev?.severity) || 2)));
        const loc = truncateText(ev?.location_ar || ev?.location_en || "دولي", 20);
        const title = truncateText(ev?.title_ar || ev?.title_en || "", pinTitleLen);
        lines.push(`${idx + 1}. <b>[${escapeHtml(loc)}|S${sev}]</b> ${escapeHtml(title)}`);
      });
    }
    return lines.join("\n");
  };

  const attempts = [
    [220, 5, 62],
    [190, 5, 48],
    [175, 4, 52],
    [160, 4, 42],
    [140, 4, 34],
    [120, 3, 34]
  ];

  for (const [blufLen, pinCount, pinLen] of attempts) {
    const candidate = buildCandidate(blufLen, pinCount, pinLen);
    if (candidate.length <= MAX_CAPTION_LEN) {
      return candidate;
    }
  }

  const fallback = buildCandidate(100, 3, 26);
  if (fallback.length <= MAX_CAPTION_LEN) return fallback;
  return fallback.slice(0, MAX_CAPTION_LEN - 1).replace(/<[^>]*$/, "").trimEnd() + "…";
}

function extractWhatChangedBullets(data) {
  const wc = data?.what_changed_since_last_run;
  if (Array.isArray(wc?.bullets_ar) && wc.bullets_ar.length) {
    return wc.bullets_ar.map((b) => truncateText(b, 220)).filter(Boolean).slice(0, 4);
  }
  if (typeof wc?.ar === "string" && wc.ar.trim()) {
    return [truncateText(wc.ar, 320)];
  }
  const cal = data?.calibration_review?.summary_ar;
  if (typeof cal === "string" && cal.trim()) {
    return [truncateText(cal, 320)];
  }
  const synth = data?.overall_synthesis?.ar;
  if (typeof synth === "string" && synth.trim()) {
    return [truncateText(synth, 320)];
  }
  return ["رصد مستمر للمتغيرات الإقليمية وأسواق الطاقة والشحن العالمي."];
}

function extractForecastAccuracy(data) {
  const raw =
    data?.cumulative_summary?.forecastAccuracyPct ??
    data?.cumulative?.forecastAccuracyPct ??
    data?.calibration_review?.forecastAccuracyPct ??
    data?.meta?.forecast_accuracy_pct;
  if (raw !== null && raw !== undefined && Number.isFinite(Number(raw))) {
    return `${Math.round(Number(raw))}%`;
  }
  const grades = Array.isArray(data?.forecast_grades) ? data.forecast_grades : [];
  const graded = grades.filter((g) => ["VERIFIED", "PARTIAL", "REFUTED"].includes(String(g?.status || "").toUpperCase()));
  if (graded.length) {
    const score = graded.reduce((acc, g) => {
      const st = String(g.status).toUpperCase();
      return acc + (st === "VERIFIED" ? 1 : st === "PARTIAL" ? 0.5 : 0);
    }, 0);
    return `${Math.round((score / graded.length) * 100)}%`;
  }
  return "0% (بانتظار التقييم)";
}

function extractLatestGradedForecastText(data) {
  const grades = Array.isArray(data?.forecast_grades) ? data.forecast_grades : [];
  const graded = grades.find((g) =>
    ["VERIFIED", "PARTIAL", "REFUTED"].includes(String(g?.status || "").toUpperCase())
  );
  if (!graded) return "لا يوجد توقع مُغلق جديد في هذه الجلسة (المتابعة مستمرة للتوقعات النشطة).";
  const badge =
    graded.status === "VERIFIED" ? "✅ متحقق" : graded.status === "PARTIAL" ? "🟡 جزئي" : "❌ غير متحقق";
  return `${badge} (${graded.forecastId}) — ${truncateText(graded.note_ar || "تقييم موثق.", 130)}`;
}

function extractActiveCalibrationRule(data, archiveDir = ARCHIVE_DIR) {
  const fromPayload = Array.isArray(data?.calibration_lessons) && data.calibration_lessons.length
    ? data.calibration_lessons[data.calibration_lessons.length - 1]
    : data?.cumulative_summary?.latestCalibrationLesson || null;
  if (fromPayload?.ruleForFutureRuns) {
    return truncateText(fromPayload.ruleForFutureRuns, 175);
  }
  try {
    const calMem = loadCalibrationMemory(archiveDir);
    const last = calMem.lessons?.[calMem.lessons.length - 1];
    if (last?.ruleForFutureRuns) return truncateText(last.ruleForFutureRuns, 175);
  } catch {}
  return "تثبيت التغير الدوري ضمن نطاق مضبوط وربط كل استنتاج بمصادر ميدانية موثقة بعيداً عن الضجيج.";
}

/**
 * Safely splits atomic HTML blocks into messages strictly <= maxLen chars.
 */
function chunkHtmlBlocks(blocks, maxLen = 3900) {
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
          const safeLine =
            line.length <= maxLen
              ? line
              : line.slice(0, maxLen - 1).replace(/<[^>]*$/, "").trimEnd() + "…";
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
      if (block.length <= maxLen) {
        current = block;
      } else {
        current = block.slice(0, maxLen - 1).replace(/<[^>]*$/, "").trimEnd() + "…";
      }
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks.length ? chunks : ["🧭 <b>مرصد v3.5</b> — لا توجد بيانات متاحة حالياً."];
}

/**
 * Message 2+ (v3.5 Personal Realist Executive Memo):
 * - 3-4 Core Strategic Dossiers ONLY (الواقع مقابل الضجيج + دوافع الأطراف وأثر الخليج + verified link/KSA time/corroboration)
 * - 3 Concrete 72-Hour Signposts
 * - Self-Calibration & Forecast Accuracy scorecard
 */
export function buildTelegramBriefMessages(data, { archiveDir = ARCHIVE_DIR } = {}) {
  const headerTitle = getDynamicSlotHeader(data);
  const ksaStamp =
    data?.run_snapshot?.timestampKsa || formatKsaDateTime(data?.meta?.updated_at);
  const engineLabel = formatGen4EngineLabel(data?.telemetry);
  const eventById = new Map((data?.events || []).map((e) => [e.id || e.eventId, e]));

  const headerBlock = [
    `<b>${escapeHtml(headerTitle)} — مذكرة استراتيجية خاصة</b>`,
    `🕒 ${escapeHtml(ksaStamp)} • ${escapeHtml(engineLabel)}`
  ].join("\n");

  // Section 1: 3-4 Core Strategic Dossiers ONLY
  let dossiers = Array.isArray(data?.core_dossiers) && data.core_dossiers.length
    ? data.core_dossiers.slice(0, 4)
    : selectTopHotspots(data?.events || [], 4).map((ev) => ({
        title_ar: ev.title_ar || ev.title_en || "",
        signal_vs_noise_ar: ev.summary_ar || "وقائع ميدانية موثقة تستوجب التمييز عن الخطاب الإعلامي.",
        incentives_and_gulf_impact_ar: "أثر مباشر على أمن الخليج وعلاوة مخاطر الطاقة والملاحة.",
        event_id: ev.id || ev.eventId || "",
        source_name: ev.sourceName || ev.sources?.[0]?.source_ar || ev.sources?.[0]?.source_en || "مصدر موثق",
        source_tier: getEventTier(ev),
        source_url: ev.sourceUrl || ev.sources?.[0]?.url || "",
        published_time_ksa: ev.publishedTimeKsaShort || formatKsaShortTime(ev.publishedAtUtc || ev.published_at),
        corroboration_count: getEventCorroborationCount(ev)
      }));

  const dossierLines = ["▪️ <b>قراءة ما وراء الخبر</b>"];
  dossiers.slice(0, 4).forEach((ds, idx) => {
    const linked = eventById.get(ds.event_id) || null;
    const title = truncateText(ds.title_ar || linked?.title_ar || `ملف ${idx + 1}`, 110);
    const signalNoise = truncateText(ds.signal_vs_noise_ar || linked?.summary_ar || "", 210);
    const gulfImpact = truncateText(ds.incentives_and_gulf_impact_ar || "", 210);
    const srcName = truncateText(
      ds.source_name || linked?.sourceName || linked?.sources?.[0]?.source_ar || linked?.sources?.[0]?.source_en || "مصدر موثق",
      32
    );
    const tier = getEventTier(ds.source_tier ? { sourceTier: ds.source_tier } : linked);
    const url = safeHttpUrl(ds.source_url || linked?.sourceUrl || linked?.sources?.[0]?.url);
    const ksaTime =
      ds.published_time_ksa ||
      linked?.publishedTimeKsaShort ||
      formatKsaShortTime(linked?.publishedAtUtc || data?.meta?.updated_at);
    const corrCount = Math.max(1, Number(ds.corroboration_count || linked?.corroborationCount || linked?.source_count || 1));
    const corrBadge = corrCount >= 2 ? `✅ مؤكد من ${corrCount} مصادر` : "⚠️ مصدر واحد";

    dossierLines.push(
      `\n<b>${idx + 1}) ${escapeHtml(title)}</b>\n` +
        `• <b>الواقع مقابل الضجيج:</b> ${escapeHtml(signalNoise)}\n` +
        `• <b>دوافع الأطراف وأثر الخليج:</b> ${escapeHtml(gulfImpact)}\n` +
        `• <a href="${escapeHtml(url)}">${escapeHtml(srcName)} (${escapeHtml(tier)})</a> • ${escapeHtml(ksaTime)} • ${corrBadge}`
    );
  });

  // Section 2: 3 Concrete 72-Hour Signposts
  const rawSignposts = Array.isArray(data?.signposts_72h) && data.signposts_72h.length
    ? data.signposts_72h.slice(0, 3)
    : (data?.calibration_review?.watchpoints || []).slice(0, 3);
  const signpostLines = ["▪️ <b>ما تراقبه خلال 72 ساعة</b>"];
  if (rawSignposts.length) {
    rawSignposts.forEach((sp, i) => {
      const txt = typeof sp === "string" ? sp : sp?.ar || sp?.en || "";
      if (txt) signpostLines.push(`${i + 1}. ${escapeHtml(truncateText(txt, 160))}`);
    });
  } else {
    signpostLines.push("1. حركة الناقلات وأسعار التأمين البحري عبر مضيق هرمز وباب المندب.");
    signpostLines.push("2. أي تغير فعلي في قواعد الاشتباك أو التموضع العسكري في الإقليم.");
    signpostLines.push("3. إشارات التسعير في خام برنت والمواقف الرسمية لأوبك+.");
  }

  // Section 3: Self-Calibration & Learning
  const forecastAcc = extractForecastAccuracy(data);
  const latestGradeTxt = extractLatestGradedForecastText(data);
  const activeRuleTxt = extractActiveCalibrationRule(data, archiveDir);
  const calibrationBlock = [
    "▪️ <b>التعلّم الذاتي والمعايرة</b>",
    `• دقة التوقعات التراكمية: <b>${escapeHtml(forecastAcc)}</b>`,
    `• آخر تقييم: ${escapeHtml(latestGradeTxt)}`,
    `• قاعدة المعايرة النشطة: ${escapeHtml(activeRuleTxt)}`
  ].join("\n");

  const blocks = [
    headerBlock,
    dossierLines.join("\n"),
    signpostLines.join("\n"),
    calibrationBlock
  ];

  return chunkHtmlBlocks(blocks, 3900);
}

export function buildTelegramBriefHtml(data) {
  return buildTelegramBriefMessages(data)[0];
}

export function buildTelegramInlineKeyboard(driveUrl = DRIVE_FOLDER_URL) {
  return {
    inline_keyboard: [
      [
        { text: "🌐 غرفة العمليات الحية", url: `${LIVE_SITE_URL}/` },
        { text: "📊 الأرشيف التراكمي (Drive)", url: driveUrl || DRIVE_FOLDER_URL }
      ]
    ]
  };
}

export function buildEmailSubject(data) {
  const globalTension = getGlobalTension(data);
  const gulfTension = getGulfTension(data);
  const escalated = isHighPriorityEscalation(data);
  const date = (data?.meta?.updated_at || new Date().toISOString()).slice(0, 10);
  const prefix = escalated ? "🚨 تصعيد حرج | " : "";
  return `${prefix}مرصد v3.0 | التوتر العالمي ${globalTension}/100 • الخليج ${gulfTension}/100 (${date})`;
}

export function buildArabicEmailHtml(data) {
  const globalTension = getGlobalTension(data);
  const gulfTension = getGulfTension(data);
  const deltaStr = formatDeltaStr(data?.tension_delta);
  const tensionColor = globalTension >= 80 ? "#ef4444" : globalTension >= 65 ? "#f59e0b" : "#06b6d4";
  const ksaStamp =
    data?.run_snapshot?.timestampKsa || formatKsaDateTime(data?.meta?.updated_at);
  const escalated = isHighPriorityEscalation(data);
  const forecastAcc = extractForecastAccuracy(data);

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
            <span style="font-size:12px;color:#38bdf8;font-weight:700;">${escapeHtml(ev.location_ar || "")}</span>
            <div style="font-size:13px;font-weight:700;color:#f8fafc;margin:4px 0 3px;">${i + 1}. ${escapeHtml(ev.title_ar || "")}</div>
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
              ${escalated ? `<div style="display:inline-block;padding:4px 10px;border-radius:6px;background:#7f1d1d;color:#fecaca;font-size:12px;font-weight:700;margin-bottom:8px;">🚨 تصعيد حرج — تنبيه أولوية قصوى</div>` : ""}
              <div style="font-size:20px;font-weight:700;color:#ffffff;">مرصد | Marsad Intel v3.0</div>
              <div style="font-size:12px;color:#94a3b8;margin-top:3px;">التقرير الاستخباراتي التراكمي • ${escapeHtml(ksaStamp)}</div>
              <div style="margin-top:12px;display:inline-block;padding:6px 14px;border-radius:999px;background:rgba(239,68,68,0.16);border:1px solid ${tensionColor};color:${tensionColor};font-size:13px;font-weight:700;">
                العالمي: ${globalTension}/100 (${escapeHtml(deltaStr)}) • الخليج: ${gulfTension}/100 • دقة التوقعات: ${escapeHtml(forecastAcc)}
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
                مرصد (Marsad Intel v3.0) — لأغراض المتابعة المعلوماتية فقط وليس نصيحة مالية أو استثمارية.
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
    telegram: { skipped: true, ok: true }
  };

  if (skipAiAndTelegram) {
    console.log("[Marsad Notify] Skipped cleanly: SKIP_AI_AND_TELEGRAM=true (WATCHDOG_SILENT hour).");
    return results;
  }

  if (!existsSync(latestJsonPath)) {
    console.log("[Marsad Notify] Skipped: latest.json not found.");
    return results;
  }

  const data = JSON.parse(readFileSync(latestJsonPath, "utf8"));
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

      // Message 2+: Structured HTML briefing (auto-chunked at <= 3900 chars) + inline keyboard on final message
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

  return results;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  dispatchReports().catch((err) => {
    console.error("[Marsad Notify] Fatal error:", err.message);
    process.exitCode = 0;
  });
}
