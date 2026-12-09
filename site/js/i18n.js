export const DICT = {
  ar: {
    brandTitle: "مرصد",
    btnBrief: "تقرير الزوايا الأربع",
    btnReports: "التقارير والتصدير",
    menuAutoReports: "تقارير تنفيذية جاهزة",
    menuFilteredExport: "تصدير الفلتر الحالي",
    dlPdf: "تقرير غرفة العمليات (PDF)",
    dlXlsx: "ملف البيانات الشامل (4 أوراق)",
    dlMap: "خريطة الموقف المبسطة (HD)",
    btnExportCsv: "تصدير Excel/CSV",
    btnExportJson: "تصدير JSON",
    briefFlash: "موجز",
    tabLiveEvents: "الأحداث الحية",
    tabThinkTanks: "مراكز الأبحاث",
    ttFilterAll: "الكل",
    ttFilterWestern: "غربي ودولي",
    ttFilterArab: "عربي وإقليمي",
    mobMap: "الخريطة",
    mobEvents: "الأحداث",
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
    emptyThinkTanks: "لا توجد قراءات بحثية مطابقة حالياً.",
    footerAttribution: "مرصد (Marsad Intel) — يعرض العناوين والمقتطفات الموجزة مع روابط مباشرة للناشرين الأصليين ومراكز الأبحاث.",
    footerDisclaimer: "لأغراض المتابعة المعلوماتية فقط وليس نصيحة مالية أو استثمارية.",
    briefModalTitle: "تقرير غرفة العمليات — تحليل الزوايا الأربع",
    overallSynthesisTitle: "التحليل العام لغرفة العمليات",
    fourLensesTitle: "تحليل الزوايا الأربع (اقتصادي • عسكري • اجتماعي • دبلوماسي)",
    calibrationTitle: "تطور المشهد ومعايرة التوقعات السابقة",
    matrixSectionTitle: "مصفوفة أثر الخليج والأسواق العالمية",
    linksSectionTitle: "خريطة الروابط السببية بين الأحداث",
    healthModalTitle: "حالة المصادر الإخبارية ومراكز الأبحاث",
    thSource: "المصدر",
    thPerspective: "المنظور",
    thStatus: "الحالة",
    thItems: "العناصر",
    thLatency: "الاستجابة",
    tensionLabel: (idx, delta) => {
      const arrow = delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : "• 0";
      return `مؤشر التوتر: ${idx}/100 ${arrow}`;
    },
    feedsActive: (ok, total) => `${ok}/${total} مصدر نشط`,
    sourcesCount: (n) => (n === 1 ? "مصدر واحد" : n === 2 ? "مصدران" : `${n} مصادر`),
    perspectiveTitle: "مقارنة الزوايا والمصادر",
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
    hypothesesTitle: "فرضيات المراقبة المفتوحة ومستوى الثقة"
  },
  en: {
    brandTitle: "Marsad",
    btnBrief: "4-Lens Brief",
    btnReports: "Reports & Export",
    menuAutoReports: "Executive Reports",
    menuFilteredExport: "Export Active View",
    dlPdf: "Situation Brief (PDF)",
    dlXlsx: "Full Intelligence Workbook (XLSX)",
    dlMap: "Simplified Tactical Map (PNG)",
    btnExportCsv: "Export Excel/CSV",
    btnExportJson: "Export JSON",
    briefFlash: "BRIEF",
    tabLiveEvents: "Live Stream",
    tabThinkTanks: "Think Tanks",
    ttFilterAll: "All",
    ttFilterWestern: "Western / Global",
    ttFilterArab: "Arab / Regional",
    mobMap: "Map",
    mobEvents: "Events",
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
    emptyThinkTanks: "No think-tank analyses match this filter.",
    footerAttribution: "Marsad Intel — Displays headlines and brief snippets with direct attribution links to original publishers & think tanks.",
    footerDisclaimer: "For informational monitoring only; not financial or investment advice.",
    briefModalTitle: "Situation Room Brief — 4-Lens Strategic Analysis",
    overallSynthesisTitle: "Overall Executive Synthesis",
    fourLensesTitle: "4-Lens Strategic Matrix (Economic • Military • Social • Diplomatic)",
    calibrationTitle: "Landscape Evolution & Prior-Cycle Calibration",
    matrixSectionTitle: "Gulf & Global Macro Impact Matrix",
    linksSectionTitle: "AI Cross-Event Causal Links",
    healthModalTitle: "News & Think-Tank Feed Telemetry",
    thSource: "Source",
    thPerspective: "Perspective",
    thStatus: "Status",
    thItems: "Items",
    thLatency: "Latency",
    tensionLabel: (idx, delta) => {
      const arrow = delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : "• 0";
      return `Tension: ${idx}/100 ${arrow}`;
    },
    feedsActive: (ok, total) => `${ok}/${total} Feeds Active`,
    sourcesCount: (n) => (n === 1 ? "1 source" : `${n} sources`),
    perspectiveTitle: "Multi-Perspective Framing",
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
    hypothesesTitle: "Open Watch Hypotheses & Confidence"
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

export function formatRelativeAge(isoString, lang = "ar") {
  if (!isoString) return "--";
  const ms = Date.now() - new Date(isoString).getTime();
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
  if (!telemetry || telemetry.aiMode !== "gemini_live") {
    return lang === "ar" ? DICT.ar.localMode : DICT.en.localMode;
  }
  const raw = telemetry.activeDeepModel && telemetry.activeDeepModel !== "heuristic"
    ? telemetry.activeDeepModel
    : telemetry.activeFastModel;
  if (!raw || raw === "heuristic") {
    return lang === "ar" ? DICT.ar.localMode : DICT.en.localMode;
  }
  return raw
    .split("-")
    .map((part) => (part.length ? part[0].toUpperCase() + part.slice(1) : ""))
    .join(" ");
}
