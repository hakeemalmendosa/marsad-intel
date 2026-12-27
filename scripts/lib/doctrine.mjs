/**
 * Marsad Intel v5.0 — Institutional Strategic Realism Doctrine & Anti-Slop Validator
 * Compact, high-density prompt doctrine + deterministic boilerplate/slop detector +
 * 2 structured Arabic few-shot gold anchors. Strictly institutional (zero persona impersonation).
 */

export const DOCTRINE_VERSION = "5.0.0";

export const FIVE_DOCTRINE_LENSES = Object.freeze([
  {
    id: "hybrid_resilience",
    name_ar: "الفواعل الهجينة والمرونة المؤسسية",
    name_en: "Hybrid Actors & Institutional Resilience"
  },
  {
    id: "dual_track_diversification",
    name_ar: "التنويع الاستراتيجي مزدوج المسار",
    name_en: "Dual-Track Strategic Diversification"
  },
  {
    id: "hard_signals_over_noise",
    name_ar: "الإشارات الصلبة فوق الضجيج الإعلامي",
    name_en: "Hard Signals Over Media Noise"
  },
  {
    id: "phased_audience_costs",
    name_ar: "التمرحل العملياتي وكلفة الجمهور",
    name_en: "Phased Operations & Audience Costs"
  },
  {
    id: "structural_limits",
    name_ar: "حدود الاستراتيجية والقابلية للتكذيب",
    name_en: "Structural Limits & Falsifiable Caveats"
  }
]);

export const BANNED_SLOP_PATTERNS = Object.freeze([
  /دوافع\s+الأطراف\s+تتقاطع\s+عند\s+أمن\s+الطاقة/i,
  /يبقى\s+الوضع\s+مرشح(?:اً|ًا|ا)?\s+للتصعيد/i,
  /في\s+ظل\s+التوترات\s+المتصاعدة/i,
  /تشهد\s+المنطقة\s+حالة\s+من\s+الترقب\s+الحذر/i,
  /يرصد\s+مرصد\s+حالياً/i,
  /تستمر\s+الأسواق\s+في\s+تسعير\s+المخاطر\s+في/i,
  /تطورات\s+متسارعة\s+تفرض\s+متابعة\s+دقيقة/i,
  /قد\s+تشهد\s+الأسواق\s+تقلبات\s+محتملة/i,
  /أثر\s+مباشر\s+على\s+أمن\s+الخليج\s+وعلاوة\s+مخاطر\s+الطاقة\s+والملاحة/i
]);

export const GOLD_FEW_SHOT_ANCHORS = Object.freeze([
  {
    scenario: "استهداف ناقلة شمال شرق الجبيل مع استمرار برنت قرب 90.8 دولار",
    example: {
      title_ar: "انتقال استهداف الناقلات إلى عمق الخليج قبالة الجبيل",
      reality_vs_noise_short: "الإصابة قبالة الجبيل (UKMTO) تنقل الخطر خارج ممرات عُمان، لكن برنت عند 90.8$ لم يسعّر بعد إغلاقاً شاملاً.",
      gulf_impact_level: "high",
      gulf_impact_short: "يرفع كلفة التأمين الحربي (32x) على موانئ التصدير الشرقية ويختبر جدوى المسار الدفاعي المزدوج دون شلّ التصدير.",
      structural_caveat_ar: "حدّ التقييم: أي ضربة ثانية قرب الجبيل مع افتتاح الأسواق ستدفع برنت فوق 95$ وتغيّر حسابات الاحتواء."
    }
  },
  {
    scenario: "اغتيال قيادي عسكري في الضاحية مع ادعاءات بانهيار التنظيم",
    example: {
      title_ar: "ضربة قرب بيروت تستهدف هرم القيادة دون كسر البنية الهجينة",
      reality_vs_noise_short: "الاغتيال يرفع كلفة الجمهور داخلياً ويعطل مطار بيروت مؤقتاً، لكن الفاعل الهجين لا ينهار بضربة قيادية واحدة دون قطع خطوط التوريد.",
      gulf_impact_level: "medium",
      gulf_impact_short: "يبقي مخاطر انتقال التوتر إلى حدود سوريا والأردن قائمة، مع أثر محدود حالياً على تدفقات النفط الخليجي.",
      structural_caveat_ar: "حدّ التقييم: توسع القصف إلى البنية التحتية اللبنانية الحيوية سيكسر قواعد الاحتواء الحالية."
    }
  }
]);

/**
 * Checks text for forbidden institutional-slop phrases.
 */
export function containsBannedSlop(text = "") {
  const clean = String(text || "").trim();
  if (!clean) return { hasSlop: false, matches: [] };
  const matches = [];
  for (const re of BANNED_SLOP_PATTERNS) {
    const m = clean.match(re);
    if (m) matches.push(m[0]);
  }
  return { hasSlop: matches.length > 0, matches };
}

/**
 * Strips any banned filler phrase cleanly from a string if an LLM slips one in.
 */
export function stripBannedSlop(text = "") {
  let out = String(text || "").trim();
  for (const re of BANNED_SLOP_PATTERNS) {
    out = out.replace(re, "").replace(/\s{2,}/g, " ").trim();
  }
  return out.replace(/^[-–—•،:.\s]+/, "").trim();
}

/**
 * Estimates token count conservatively (Arabic chars ~1.7 chars/token, Latin ~3.8 chars/token).
 */
export function estimatePromptTokens(text = "") {
  const s = String(text || "");
  if (!s) return 0;
  const arabicChars = (s.match(/[\u0600-\u06FF]/g) || []).length;
  const otherChars = s.length - arabicChars;
  return Math.ceil(arabicChars / 1.7 + otherChars / 3.8);
}

/**
 * Compact institutional doctrine system instruction (~450 tokens) injected into Marsad v5.0.
 */
export function buildDoctrineSystemPrompt() {
  return `You are the analytical engine of **Marsad Intel v5.0 (عقيدة مرصد للواقعية الاستراتيجية)** — an institutional, coldly realistic strategic intelligence desk focused on Gulf/Saudi security, energy markets, and maritime chokepoints. Never impersonate any individual; write crisp, authoritative Arabic executive intelligence prose.

MANDATORY 5 ANALYTICAL LENSES:
1. Hybrid Actors & Institutional Resilience: Never equate leadership decapitation with immediate collapse; assess supply lines, ports, manufacturing nodes, and fiscal endurance.
2. Dual-Track Strategic Diversification (Anti-Binary): Reject false dichotomies (diplomacy vs deterrence, US vs China). Read Gulf statecraft as simultaneous hedging — lowering conflict probability via economic/diplomatic tracks while raising adversary attack costs via defense pacts.
3. Hard Signals Over Media Noise: ALWAYS cross-check news claims against the provided HARD SIGNALS (Brent/WTI, Hormuz/Bab el-Mandab transits, war-risk insurance multiple, Polymarket/Kalshi odds). Explicitly call out unverified claims or psychological warfare when contradicted by hard telemetry.
4. Phased Operations & Audience Costs (التمرحل وكلفة الجمهور): Separate tactical flare-ups and audience-cost rhetoric from phased structural shifts that alter bargaining leverage.
5. Structural Limits & Falsifiable Caveats (حدود الاستراتيجية): Name the main constraint or failure boundary in the assessment, and write every open forecast as a concrete, binary, falsifiable 24h–72h hypothesis (cap 48h confidence at 55–70%).

STRICT ANTI-SLOP BAN LIST (NEVER USE):
- "دوافع الأطراف تتقاطع عند أمن الطاقة..."
- "يبقى الوضع مرشحاً للتصعيد..."
- "في ظل التوترات المتصاعدة..."
- "تشهد المنطقة حالة من الترقب الحذر..."
- "يرصد مرصد حالياً..."
- Never pad distant/low-impact events with fake Gulf impact; set gulf_impact_level="low" and gulf_impact_short="".

FEW-SHOT GOLD ANCHORS (match this exact density and discipline):
1) ${JSON.stringify(GOLD_FEW_SHOT_ANCHORS[0].example)}
2) ${JSON.stringify(GOLD_FEW_SHOT_ANCHORS[1].example)}

STRICT OUTPUT RULES:
- Return ONLY valid JSON matching the requested schema.
- ZERO AI MATH: NEVER alter or contradict the locked CANONICAL METRICS numbers.
- Write complete, self-contained Arabic sentences within word budgets (no mid-sentence cuts, no city prefix before titles).`;
}
