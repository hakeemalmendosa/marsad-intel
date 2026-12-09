export const DICT = {
  ar: {
    brandTitle: "مرصد",
    btnBrief: "تقرير غرفة العمليات",
    btnExportCsv: "تصدير Excel/CSV",
    briefFlash: "موجز",
    tabMap: "الخريطة التفاعلية",
    tabStream: "البث المباشر",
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
    footerAttribution: "مرصد (Marsad Intel) — يعرض العناوين والمقتطفات الموجزة مع روابط مباشرة للناشرين الأصليين (RSS وGDELT 2.0).",
    footerDisclaimer: "لأغراض المتابعة المعلوماتية فقط وليس نصيحة مالية أو استثمارية.",
    briefModalTitle: "تقرير غرفة العمليات ومصفوفة الأثر",
    briefSectionTitle: "أبرز 5 خلاصات استراتيجية الآن",
    matrixSectionTitle: "مصفوفة أثر الخليج والأسواق العالمية",
    linksSectionTitle: "خريطة الروابط السببية بين الأحداث",
    healthModalTitle: "حالة المصادر والتدفقات الإخبارية",
    thSource: "المصدر",
    thPerspective: "المنظور",
    thStatus: "الحالة",
    thItems: "العناصر",
    thLatency: "الاستجابة",
    feedsActive: (ok, total) => `${ok}/${total} مصدر نشط`,
    sourcesCount: (n) => (n === 1 ? "مصدر واحد" : n === 2 ? "مصدران" : `${n} مصادر`),
    perspectiveTitle: "مقارنة الزوايا والمصادر",
    connectedTitle: "أحداث مرتبطة سببياً",
    impactTitle: "نطاق التأثير الإقليمي والسوقي",
    openEvent: "عرض الحدث",
    viewSource: "فتح المصدر الأصلي ↗",
    chokepointLabel: "ممر استراتيجي",
    activeSignals: (n) => `${n} إشارات قريبة`,
    aiLinkLabel: "رابط استخباراتي سببي",
    inspectOrigin: "فحص المصدر",
    inspectTarget: "فحص الأثر",
    statusOk: "نشط",
    statusRateLimited: "حد مؤقت",
    statusError: "متعثر",
    localMode: "الوضع المحلي الذكي"
  },
  en: {
    brandTitle: "Marsad",
    btnBrief: "Situation Brief",
    btnExportCsv: "Export Excel/CSV",
    briefFlash: "BRIEF",
    tabMap: "Situation Map",
    tabStream: "Live Stream",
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
    footerAttribution: "Marsad Intel — Displays headlines and brief snippets with direct attribution links to original publishers (RSS & GDELT 2.0).",
    footerDisclaimer: "For informational monitoring only; not financial or investment advice.",
    briefModalTitle: "Situation Room Brief & Impact Matrix",
    briefSectionTitle: "Top 5 Strategic Takeaways Right Now",
    matrixSectionTitle: "Gulf & Global Macro Impact Matrix",
    linksSectionTitle: "AI Cross-Event Causal Links",
    healthModalTitle: "Source & Feed Telemetry",
    thSource: "Source",
    thPerspective: "Perspective",
    thStatus: "Status",
    thItems: "Items",
    thLatency: "Latency",
    feedsActive: (ok, total) => `${ok}/${total} Feeds Active`,
    sourcesCount: (n) => (n === 1 ? "1 source" : `${n} sources`),
    perspectiveTitle: "Multi-Perspective Framing",
    connectedTitle: "Causal Connected Events",
    impactTitle: "Regional & Market Impact",
    openEvent: "Inspect Event",
    viewSource: "Open Publisher ↗",
    chokepointLabel: "Strategic Chokepoint",
    activeSignals: (n) => `${n} nearby signals`,
    aiLinkLabel: "AI Causal Link",
    inspectOrigin: "Origin Event",
    inspectTarget: "Linked Event",
    statusOk: "Active",
    statusRateLimited: "Rate Limited",
    statusError: "Degraded",
    localMode: "Local Mode"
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
  if (!telemetry) return lang === "ar" ? DICT.ar.localMode : DICT.en.localMode;
  if (telemetry.aiMode !== "gemini_live") {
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
