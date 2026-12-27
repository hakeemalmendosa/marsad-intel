export const APP_VERSION = "v5.0";

export const GEN4_MODEL_LABELS = Object.freeze({
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-helium": "Gemini Helium",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-3.8-flash": "Gemini 3.8 Flash",
  "z-ai/glm-5.3:free": "GLM-5.3 Free",
  "qwen/qwen3.8-27b": "Qwen 3.8 27B"
});

export const SOURCE_TIER_LABELS = Object.freeze({
  T1: { ar: "مصدر رئيسي T1", en: "Tier 1 Wire" },
  T2: { ar: "متخصص T2", en: "Tier 2 Outlet" },
  T3: { ar: "إشارة مبكرة T3", en: "Tier 3 Signal" }
});

export const DICT = {
  ar: {
    brandTitle: "مرصد",
    brandVersion: "MARSAD v5.0",
    pageTitle: "مرصد | Marsad Intel v5.0 — مكتب الواقعية الاستراتيجية والإشارات الصلبة",
    calibrationLessonsTitle: "دروس المعايرة الذاتية النشطة",
    hardSignalsTitle: "مؤشرات السوق والملاحة الصلبة",
    btnBrief: "تقرير الزوايا الأربع",
    btnReports: "التقارير والتصدير",
    menuAutoReports: "تقارير التحليل التراكمي",
    menuFilteredExport: "تصدير الفلتر الحالي",
    dlCumulativeXlsx: "ملف التحليل التراكمي (.xlsx)",
    dlPdf: "تقرير غرفة العمليات (PDF)",
    dlXlsx: "ملف التحليل التراكمي (.xlsx)",
    dlMap: "خريطة الموقف التكتيكي (PNG)",
    btnExportCsv: "تصدير Excel/CSV",
    btnExportJson: "تصدير JSON",
    briefFlash: "موجز",
    tabLiveEvents: "الأحداث الحية",
    tabDossiers: "الملفات الاستراتيجية",
    tabThinkTanks: "مراكز الأبحاث",
    ttFilterAll: "الكل",
    ttFilterWestern: "غربي ودولي",
    ttFilterArab: "عربي وإقليمي",
    mobMap: "الخريطة",
    mobEvents: "الأحداث",
    mobDossiers: "الملفات",
    mobThinkTanks: "المراكز",
    mobBrief: "التقرير",
    regWorld: "العالم",
    regMena: "الخليج والشرق الأوسط",
    regEurope: "أوروبا",
    regAsia: "آسيا",
    regAmericas: "أمريكا",
    layerLinks: "روابط الأحداث",
    layerChokepoints: "الممرات الاستراتيجية",
    sev5: "حرج (5)",
    sev4: "مرتفع (4)",
    sev3: "متوسط (3)",
    sevLow: "رصد (1-2)",
    searchPlaceholder: "ابحث في الأحداث، الدول، الممرات، الأسواق...",
    lensAll: "الكل",
    lensGeo: "جيوسياسة",
    lensMarkets: "أسواق واقتصاد",
    lensEnergy: "طاقة وشحن",
    lensTech: "تقنية",
    time6h: "6س",
    time24h: "24س",
    time48h: "48س",
    sevFilterAll: "الكل",
    loading: "جاري تحميل بيانات غرفة العمليات...",
    emptyStream: "لا توجد أحداث مطابقة لمعايير التصفية الحالية.",
    emptyDossiers: "جاري تحميل الملفات الاستراتيجية الحية...",
    emptyThinkTanks: "لا توجد قراءات بحثية مطابقة حالياً.",
    footerAttribution: "مرصد (Marsad Intel v5.0) — مكتب الواقعية الاستراتيجية يعرض التحليل التراكمي والإشارات الصلبة مع روابط مباشرة للناشرين الأصليين ومراكز الأبحاث.",
    footerDisclaimer: "لأغراض المتابعة المعلوماتية فقط وليس نصيحة مالية أو استثمارية.",
    briefModalTitle: "تقرير المكتب الاستراتيجي v5.0 — الواقعية الاستراتيجية والزوايا الأربع",
    overallSynthesisTitle: "التحليل العام لغرفة العمليات",
    whatChangedTitle: "ما تغيّر عن القراءة السابقة",
    fourLensesTitle: "تحليل الزوايا الأربع (اقتصادي • عسكري • اجتماعي • دبلوماسي)",
    calibrationTitle: "تطور المشهد وتقييم دقة التوقعات التراكمية",
    matrixSectionTitle: "مصفوفة أثر الخليج والأسواق العالمية",
    linksSectionTitle: "خريطة الروابط السببية بين الأحداث",
    healthModalTitle: "حالة المصادر الإخبارية ومراكز الأبحاث",
    thSource: "المصدر",
    thPerspective: "المنظور",
    thStatus: "الحالة",
    thItems: "العناصر",
    thLatency: "الاستجابة",
    globalTension: "التوتر العالمي",
    gulfTension: "توتّر الخليج",
    cumulativeTrendTitle: "الاتجاه التراكمي",
    avg7dLabel: "متوسط 7 أيام",
    forecastAccuracyLabel: "دقة التوقعات",
    ksaTimeLabel: "بتوقيت الرياض",
    newSinceLastRun: "جديد",
    sourceTierLabel: "تصنيف المصدر",
    runsLogged: (n) => `${n} رصدة`,
    tensionLabel: (idx, delta) => {
      const arrow = delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : "• 0";
      return `التوتر: ${idx}/100 ${arrow}`;
    },
    tensionWithGulfLabel: (globalIdx, gulfIdx, delta) => {
      const arrow = delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : "• 0";
      return `العالمي ${globalIdx} | الخليج ${gulfIdx} ${arrow}`;
    },
    corroborationBadge: (n) => (n >= 2 ? `✅ مؤكد (${n} مصادر)` : "⚠️ مصدر واحد"),
    corroborationShort: (n) => (n >= 2 ? `✅ مؤكد (${n})` : "⚠️ مصدر واحد"),
    feedsActive: (ok, total) => `${ok}/${total} مصدر نشط`,
    sourcesCount: (n) => (n === 1 ? "مصدر واحد" : n === 2 ? "مصدران" : `${n} مصادر`),
    perspectiveTitle: "مقارنة الزوايا والمصادر الموثقة",
    microLensesTitle: "قراءة الزوايا الأربع لهذا الحدث",
    connectedTitle: "أحداث مرتبطة سببياً",
    viewSource: "فتح المصدر الأصلي ↗",
    readPaper: "قراءة الدراسة الأصلية ↗",
    chokepointLabel: "ممر استراتيجي",
    activeSignals: (n) => `${n} إشارات قريبة`,
    inspectOrigin: "فحص المصدر",
    inspectTarget: "فحص الأثر",
    statusOk: "نشط",
    statusRateLimited: "حد مؤقت",
    statusError: "متعثر",
    localMode: "الوضع المحلي الذكي",
    freeGen4Mode: "Free Gen-4",
    paidGen4Mode: "Paid Gen-4",
    hypothesesTitle: "فرضيات وتوقعات المراقبة المفتوحة"
  },
  en: {
    brandTitle: "Marsad",
    brandVersion: "MARSAD v5.0",
    pageTitle: "Marsad Intel v5.0 (مرصد) — Strategic Realism & Hard Signals Desk",
    hardSignalsTitle: "Hard Market & Maritime Signals",
    btnBrief: "4-Lens Brief",
    btnReports: "Reports & Export",
    menuAutoReports: "Cumulative Intel Reports",
    menuFilteredExport: "Export Active View",
    dlCumulativeXlsx: "Cumulative Intel Workbook (.xlsx)",
    dlPdf: "Situation Brief (PDF)",
    dlXlsx: "Cumulative Intel Workbook (.xlsx)",
    dlMap: "Tactical Situation Map (PNG)",
    btnExportCsv: "Export Excel/CSV",
    btnExportJson: "Export JSON",
    briefFlash: "BRIEF",
    tabLiveEvents: "Live Stream",
    tabDossiers: "Strategic Dossiers",
    tabThinkTanks: "Think Tanks",
    ttFilterAll: "All",
    ttFilterWestern: "Western / Global",
    ttFilterArab: "Arab / Regional",
    mobMap: "Map",
    mobEvents: "Events",
    mobDossiers: "Dossiers",
    mobThinkTanks: "Centers",
    mobBrief: "Brief",
    regWorld: "Global",
    regMena: "Gulf & MENA",
    regEurope: "Europe",
    regAsia: "Asia",
    regAmericas: "Americas",
    layerLinks: "AI Links",
    layerChokepoints: "Chokepoints",
    sev5: "Critical (5)",
    sev4: "High (4)",
    sev3: "Elevated (3)",
    sevLow: "Watch (1-2)",
    searchPlaceholder: "Search events, countries, chokepoints, markets...",
    lensAll: "All",
    lensGeo: "Geopolitics",
    lensMarkets: "Markets",
    lensEnergy: "Energy & Shipping",
    lensTech: "Tech",
    time6h: "6h",
    time24h: "24h",
    time48h: "48h",
    sevFilterAll: "All",
    loading: "Loading situation room intelligence...",
    emptyStream: "No events match your current filters.",
    emptyDossiers: "Loading living strategic dossiers...",
    emptyThinkTanks: "No think-tank analyses match this filter.",
    footerAttribution: "Marsad Intel v5.0 — Strategic Realism Desk with Hard Signals, Living Dossiers, and direct attribution links to original publishers & think tanks.",
    footerDisclaimer: "For informational monitoring only; not financial or investment advice.",
    briefModalTitle: "Situation Room Brief v5.0 — Strategic Realism & 4-Lens Analysis",
    overallSynthesisTitle: "Overall Executive Synthesis",
    whatChangedTitle: "What Changed Since Last Run",
    fourLensesTitle: "4-Lens Strategic Matrix (Economic • Military • Social • Diplomatic)",
    calibrationTitle: "Landscape Evolution & Cumulative Forecast Accuracy",
    matrixSectionTitle: "Gulf & Global Macro Impact Matrix",
    linksSectionTitle: "AI Cross-Event Causal Links",
    healthModalTitle: "News & Think-Tank Feed Telemetry",
    thSource: "Source",
    thPerspective: "Perspective",
    thStatus: "Status",
    thItems: "Items",
    thLatency: "Latency",
    globalTension: "Global Tension",
    gulfTension: "Gulf Tension",
    cumulativeTrendTitle: "Cumulative Trend",
    avg7dLabel: "7d Avg",
    forecastAccuracyLabel: "Forecast Accuracy",
    ksaTimeLabel: "Riyadh KSA",
    newSinceLastRun: "NEW",
    sourceTierLabel: "Source Tier",
    runsLogged: (n) => `${n} runs`,
    tensionLabel: (idx, delta) => {
      const arrow = delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : "• 0";
      return `Tension: ${idx}/100 ${arrow}`;
    },
    tensionWithGulfLabel: (globalIdx, gulfIdx, delta) => {
      const arrow = delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : "• 0";
      return `Global ${globalIdx} | Gulf ${gulfIdx} ${arrow}`;
    },
    corroborationBadge: (n) => (n >= 2 ? `✅ Confirmed (${n} sources)` : "⚠️ Single Source"),
    corroborationShort: (n) => (n >= 2 ? `✅ Confirmed (${n})` : "⚠️ Single"),
    feedsActive: (ok, total) => `${ok}/${total} Feeds Active`,
    sourcesCount: (n) => (n === 1 ? "1 source" : `${n} sources`),
    perspectiveTitle: "Verified Multi-Perspective Sources",
    microLensesTitle: "4-Lens Micro-Assessment",
    connectedTitle: "Causal Connected Events",
    viewSource: "Open Publisher ↗",
    readPaper: "Read Original Analysis ↗",
    chokepointLabel: "Strategic Chokepoint",
    activeSignals: (n) => `${n} nearby signals`,
    inspectOrigin: "Origin Event",
    inspectTarget: "Linked Event",
    statusOk: "Active",
    statusRateLimited: "Rate Limited",
    statusError: "Degraded",
    localMode: "Local Mode",
    freeGen4Mode: "Free Gen-4",
    paidGen4Mode: "Paid Gen-4",
    hypothesesTitle: "Open Watch Forecasts & Confidence"
  }
};

export const CATEGORY_LABELS = {
  geopolitics: { ar: "جيوسياسة", en: "Geopolitics" },
  markets: { ar: "أسواق واقتصاد", en: "Markets" },
  energy: { ar: "طاقة وشحن", en: "Energy & Shipping" },
  tech: { ar: "تقنية", en: "Tech" }
};

export const BIAS_LABELS = {
  arabic_mena: { ar: "عربي / إقليمي", en: "Arabic / MENA" },
  western: { ar: "غربي / دولي", en: "Western / Global" },
  markets_energy: { ar: "أسواق وطاقة", en: "Markets & Energy" },
  asian_global: { ar: "آسيوي / عالمي", en: "Asian / Global" }
};

export const DIRECTION_META = {
  up: { symbol: "↑", ar: "صعود", en: "Bullish / Up", cls: "dir-up" },
  down: { symbol: "↓", ar: "تراجع", en: "Bearish / Down", cls: "dir-down" },
  volatile: { symbol: "⚡", ar: "تقلب", en: "Volatile", cls: "dir-volatile" },
  neutral: { symbol: "—", ar: "مستقر", en: "Neutral", cls: "dir-neutral" }
};

export const LENS_STYLE_META = [
  { key: "economic", cls: "lens-economic", ar: "اقتصادي", en: "Economic", icon: "◈" },
  { key: "military_strategic", cls: "lens-military", ar: "عسكري / استراتيجي", en: "Military & Strategic", icon: "⛨" },
  { key: "social", cls: "lens-social", ar: "اجتماعي وإنساني", en: "Social", icon: "◉" },
  { key: "diplomatic_political", cls: "lens-diplomatic", ar: "دبلوماسي وسياسي", en: "Diplomatic & Political", icon: "⚖" }
];

export function getEventTier(ev) {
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

export function getCorroborationCount(ev) {
  return Math.max(
    1,
    Number(ev?.corroborationCount ?? ev?.source_count ?? ev?.sources?.length ?? 1)
  );
}

const RIYADH_CLIENT_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Riyadh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23"
});

function getClientRiyadhParts(isoString) {
  if (!isoString) return null;
  const dt = new Date(isoString);
  if (!Number.isFinite(dt.getTime())) return null;
  const parts = {};
  for (const p of RIYADH_CLIENT_FMT.formatToParts(dt)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  const h24 = Number(parts.hour) % 24;
  return {
    y: parts.year,
    m: parts.month,
    d: parts.day,
    h24,
    hh: String(h24).padStart(2, "0"),
    min: parts.minute
  };
}

export function formatKsaClientTime(isoString, lang = "ar") {
  const p = getClientRiyadhParts(isoString);
  if (!p) return "--";
  if (lang === "ar") {
    const period = p.h24 < 12 ? "ص" : "م";
    const h12 = String(p.h24 % 12 === 0 ? 12 : p.h24 % 12).padStart(2, "0");
    return `${p.y}-${p.m}-${p.d} ${h12}:${p.min} ${period} بتوقيت الرياض`;
  }
  return `${p.y}-${p.m}-${p.d} ${p.hh}:${p.min} KSA`;
}

export function formatKsaClientShort(isoString, lang = "ar") {
  const p = getClientRiyadhParts(isoString);
  if (!p) return "--";
  return lang === "ar" ? `${p.hh}:${p.min} بتوقيت الرياض` : `${p.hh}:${p.min} KSA`;
}

export function formatRelativeAge(isoString, lang = "ar") {
  if (!isoString) return "--";
  const ms = Date.now() - new Date(isoString).getTime();
  if (!Number.isFinite(ms)) return "--";
  const mins = Math.max(0, Math.floor(ms / 60000));
  if (lang === "ar") {
    if (mins < 1) return "الآن";
    if (mins < 60) return `منذ ${mins} دقيقة`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `منذ ${hours} ساعة`;
    const days = Math.floor(hours / 24);
    return `منذ ${days} يوم`;
  }
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function formatModelBadge(telemetry, lang = "ar") {
  const t = DICT[lang] || DICT.ar;
  if (!telemetry || telemetry.aiMode === "heuristic_fallback") {
    return t.localMode;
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
  const matchedId = candidates.find((id) => Boolean(GEN4_MODEL_LABELS[String(id || "").trim()]));
  const tierLabel =
    telemetry.apiTierMode === "paid_gen4"
      ? t.paidGen4Mode
      : telemetry.apiTierMode === "free_gen4"
        ? t.freeGen4Mode
        : "";

  if (matchedId) {
    const base = GEN4_MODEL_LABELS[matchedId];
    return tierLabel ? `${base} • ${tierLabel}` : base;
  }

  if (telemetry.aiMode === "gemini_live") {
    return tierLabel || t.freeGen4Mode;
  }

  return t.localMode;
}
