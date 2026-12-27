#!/usr/bin/env node
/**
 * Marsad Intel v4.0 — Automated Verification & Live-Feed Dry-Run Suite
 * Run via: `npm run test:v4`
 *
 * Covers all 6 mandatory v4.0 verification gates:
 *   1. GeoGuard word-boundary, context blocks, geology noise & impact-first geolocation + zero-drift map pins
 *   2. Cross-lingual 12h clustering (AR+EN), Op-Ed Top-5 exclusion & Gulf kinetic boost
 *   3. Single Source of Truth, anti-saturation scoring, strict emergency gating, Arabic grammar, RTL bidi,
 *      zero mid-word truncation, city-prefix stripping, >20% Latin gate, and low-impact gulf_impact omission
 *   4. Primary->Fallback failover (gemini-4-hydrogen -> gemini-3.8-flash) & Total-Failure Kill-Switch
 *   5. Calibration & forecast ledger integrity (0 dupes, 0 Sheet 04<->06 mismatches, Brier Score, 48h cap, UTF-8)
 *   6. Local End-to-End Dry Run against REAL live RSS/GDELT/Think-Tank feeds (0 production mutations, 0 Telegram send)
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ARCHIVE_DIR,
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  EXECUTION_MODES,
  LATEST_JSON_PATH,
  computeCanonicalMetrics,
  createVerifiedEvent,
  formatArabicCount,
  getConfiguredModelChain,
  isLatinDominantTitle,
  isValidGeminiModel,
  smartSentenceTrim,
  stripRedundantCityPrefix,
  wrapRtlBidi
} from "./schema.mjs";
import {
  applyGeoGuard,
  filterRealistRelevance,
  isOpEdOrOpinionQuestion,
  matchAliasInText
} from "./lib/geoGuard.mjs";
import {
  deduplicateAndCluster,
  selectDistinctTopHotspots
} from "./lib/dedupe.mjs";
import {
  enforceArabicTop5Titles,
  runThreePassGen4Pipeline
} from "./lib/gemini.mjs";
import {
  computeForecastStats,
  loadCalibrationMemory,
  readForecastsLedger,
  updateCalibrationMemory
} from "./lib/archive.mjs";
import {
  buildMapHtml,
  generateReports,
  resolvePinPositions
} from "./generate-reports.mjs";
import {
  buildTelegramBriefMessages,
  buildTelegramPhotoCaption,
  dispatchReports,
  shouldKillSwitchAbort
} from "./notify-report.mjs";
import { runIngestion } from "./ingest.mjs";

const passed = [];
const failed = [];

async function runSuite(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    const ms = Date.now() - t0;
    passed.push({ name, ms });
    console.log(`✅ [PASS] ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - t0;
    failed.push({ name, error: err });
    console.error(`❌ [FAIL] ${name} (${ms}ms):\n   ${err.stack || err.message}`);
  }
}

// ============================================================================
// SUITE 1: GeoGuard Regressions, Impact-First Geolocation & Zero-Drift Map Pins
// ============================================================================
await runSuite("1. GeoGuard Regressions, Impact-First Geolocation & Zero-Drift Map Pins", async () => {
  // Strict Arabic word-boundary matching (proclitics OK, partial stems REJECTED)
  assert.equal(matchAliasInText("إرسال تعزيزات عسكرية إلى الحدود", "تعز"), false, "تعزيزات MUST NOT match تعز");
  assert.equal(matchAliasInText("تعزيز الدفاعات الجوية في المنطقة", "تعز"), false, "تعزيز MUST NOT match تعز");
  assert.equal(matchAliasInText("اشتباكات متقطعة في تعز باليمن", "تعز"), true, "Exact تعز MUST match");
  assert.equal(matchAliasInText("أزمة سيولة في البنوك الأوروبية", "سيول"), false, "سيولة MUST NOT match سيول");
  assert.equal(matchAliasInText("مناورات مشتركة قرب سيول", "سيول"), true, "Exact سيول MUST match");

  // Context blocks: Finland/Russia eastern border != Dammam; Iraqi Kataib Hezbollah != Beirut
  const guarded = applyGeoGuard([
    {
      id: "g1",
      title: "فنلندا تعزز مراقبة الحدود الشرقية مع روسيا وسط توتر في البلطيق",
      snippet: "تحركات عسكرية على الحدود الشرقية الفنلندية الروسية",
      location_id: "dammam",
      location_ar: "الدمام",
      lat: 26.42,
      lng: 50.08
    },
    {
      id: "g2",
      title: "كتائب حزب الله العراقية تعلن مسؤوليتها عن استهداف قاعدة غرب بغداد",
      snippet: "الفصيل العراقي أصدر بياناً من بغداد",
      location_id: "beirut",
      location_ar: "بيروت",
      lat: 33.89,
      lng: 35.5
    },
    {
      id: "g3",
      title: "الحوثيون يطلقون صاروخاً باليستياً من صنعاء والدفاع الجوي السعودي يعترضه فوق الرياض",
      title_en: "Houthis launch ballistic missile from Sanaa intercepted over Riyadh",
      snippet: "صاروخ أُطلق من صنعاء باتجاه الرياض",
      location_id: "sanaa",
      location_ar: "صنعاء",
      lat: 15.36,
      lng: 44.19
    }
  ]);

  const finlandEv = guarded.events.find((e) => e.id === "g1");
  assert.notEqual(finlandEv.location_id, "dammam", "Finland/Russia eastern border MUST NOT map to Dammam");

  const iraqEv = guarded.events.find((e) => e.id === "g2");
  assert.equal(iraqEv.location_id, "baghdad", "Iraqi Kataib Hezbollah MUST map to Baghdad, NOT Beirut");

  const riyadhEv = guarded.events.find((e) => e.id === "g3");
  assert.equal(riyadhEv.location_id, "riyadh", "Impact location (Riyadh) MUST take priority over origin (Sanaa)");
  assert.equal(riyadhEv.impact_location?.id, "riyadh");
  assert.equal(riyadhEv.origin_location?.id, "sanaa");
  assert.equal(riyadhEv.is_gulf_impact, true);
  assert.equal(riyadhEv.location_display_ar, "الرياض (إطلاق من صنعاء)");

  // Science / geology noise rejection
  const rel = filterRealistRelevance([
    {
      title: "حبيبات الرمل تروي سيرة جبال البحر الأحمر منذ 350 مليون سنة",
      snippet: "دراسة جيولوجية جديدة تكشف تاريخ الرواسب القديمة",
      url: "https://ex.com/geology-sand"
    },
    {
      title: "استهداف ناقلة نفط قرب مضيق هرمز وارتفاع أقساط التأمين البحري",
      snippet: "البحرية البريطانية تؤكد حادثاً أمنياً",
      url: "https://ex.com/hormuz-tanker"
    }
  ]);
  assert.equal(rel.kept.length, 1, "Geology sand-grains article MUST be dropped");
  assert.equal(rel.kept[0].url, "https://ex.com/hormuz-tanker");

  // Zero-drift map pins (Beirut & Tel Aviv must NOT drift east into Iraq/Iran)
  const pins = resolvePinPositions(
    [
      { id: "p1", location_id: "beirut", lat: 33.8938, lng: 35.5018, severity: 5 },
      { id: "p2", location_id: "tel-aviv", lat: 32.0853, lng: 34.7818, severity: 5 }
    ],
    20,
    18,
    976,
    812
  );
  assert.equal(pins.length, 2);
  for (const pin of pins) {
    assert.ok(pin.offsetPx <= 42, `Pin offset must stay <= 42px (no drift into Iraq/Iran), got ${pin.offsetPx}`);
  }
  const displacedPin = pins.find((p) => p.displaced);
  assert.ok(displacedPin, "Close Beirut + Tel Aviv pins must cleanly offset badge with leader line");
  assert.ok(displacedPin.x <= displacedPin.origX + 5, "Levant displaced pin should open west/north-west toward Mediterranean, NOT east into Iraq/Iran");

  const mapHtml = buildMapHtml({
    meta: { updated_at: new Date().toISOString() },
    metrics: {
      verified_count: 2,
      gulf_score: 74,
      global_score: 70,
      gulf_7d_avg: 72,
      global_7d_avg: 69,
      gulf_delta_7d: 2,
      global_delta_7d: 1,
      alert_level: "periodic",
      alert_header_ar: "📡 الرصد الاستراتيجي الدوري",
      tension_level_ar: "مرتفع"
    },
    events: [
      createVerifiedEvent({
        eventId: "p1",
        title_ar: "بيروت: غارات على الضاحية الجنوبية",
        location_id: "beirut",
        location_ar: "بيروت",
        lat: 33.8938,
        lng: 35.5018,
        severity: 5,
        sourceUrl: "https://bbc.com/beirut-1"
      }),
      createVerifiedEvent({
        eventId: "p2",
        title_ar: "تل أبيب: اعتراض صواريخ شمالاً",
        location_id: "tel-aviv",
        location_ar: "تل أبيب",
        lat: 32.0853,
        lng: 34.7818,
        severity: 5,
        sourceUrl: "https://reuters.com/telaviv-1"
      })
    ],
    connections: [],
    chokepoints: []
  });
  assert.ok(mapHtml.includes('class="pin-anchor"'), "Map SVG must render exact coordinate anchor dots");
  assert.ok(mapHtml.includes('class="pin-leader"'), "Map SVG must render leader line for displaced close pins");
  assert.ok(!mapHtml.includes("بيروت: غارات"), "Map cards must strip redundant city prefix");
});

// ============================================================================
// SUITE 2: Cross-Lingual 12h Clustering, Op-Ed Exclusion & Gulf Priority Boost
// ============================================================================
await runSuite("2. Cross-Lingual 12h Clustering, Op-Ed Exclusion & Gulf Priority Boost", async () => {
  const baseMs = new Date("2026-12-27T06:00:00Z").getTime();
  const clusters = deduplicateAndCluster(
    [
      {
        source_id: "aljazeera-ar",
        source_ar: "الجزيرة",
        source_en: "Al Jazeera",
        sourceTier: "T2",
        region_bias: "arabic_mena",
        lang: "ar",
        location_id: "beirut",
        title: "غارات إسرائيلية عنيفة تستهدف الضاحية الجنوبية في بيروت",
        snippet: "قصف جوي مكثف على بيروت والرد الصاروخي باتجاه شمال إسرائيل",
        url: "https://aljazeera.net/news/beirut-strike-1",
        published_at: new Date(baseMs - 2 * 3600 * 1000).toISOString()
      },
      {
        source_id: "bbc",
        source_ar: "بي بي سي",
        source_en: "BBC World",
        sourceTier: "T1",
        region_bias: "western",
        lang: "en",
        location_id: "tel-aviv",
        title: "Israeli airstrikes hit Beirut southern suburbs amid rocket barrage toward Tel Aviv",
        snippet: "Heavy strikes in Dahieh Beirut after cross-border fire",
        url: "https://bbc.com/news/beirut-strike-2",
        published_at: new Date(baseMs - 1 * 3600 * 1000).toISOString()
      }
    ],
    { nowMs: baseMs }
  );
  assert.equal(clusters.length, 1, "AR Beirut + EN Tel Aviv reports of same strike within 12h must merge into 1 cluster");
  assert.equal(clusters[0].corroborationCount, 2, "Merged cross-lingual cluster must have corroborationCount === 2");
  assert.equal(clusters[0].sourceTier, "T1", "Merged cluster must promote T1 over T2");

  // Op-Ed exclusion + Gulf kinetic priority boost in Top-5
  assert.equal(isOpEdOrOpinionQuestion("هل ينذر التصعيد في مضيق هرمز بحرب شاملة؟"), true);
  assert.equal(isOpEdOrOpinionQuestion("رأي: مستقبل الردع في الخليج"), true);
  assert.equal(isOpEdOrOpinionQuestion("الدفاع الجوي السعودي يعترض مسيّرة فوق الرياض"), false);

  const top = selectDistinctTopHotspots(
    [
      createVerifiedEvent({
        eventId: "oped-1",
        title_ar: "هل ينذر التصعيد في مضيق هرمز بحرب شاملة؟",
        location_id: "hormuz",
        location_ar: "مضيق هرمز",
        severity: 5,
        sourceTier: "T1",
        corroborationCount: 4,
        sourceUrl: "https://ex.com/oped"
      }),
      createVerifiedEvent({
        eventId: "far-1",
        title_ar: "اشتباكات حدودية في شرق أوكرانيا",
        location_id: "kyiv",
        location_ar: "كييف",
        region: "europe",
        severity: 5,
        sourceTier: "T1",
        corroborationCount: 3,
        sourceUrl: "https://ex.com/kyiv"
      }),
      createVerifiedEvent({
        eventId: "gulf-1",
        title_ar: "اعتراض صاروخ باليستي فوق الرياض",
        location_id: "riyadh",
        location_ar: "الرياض",
        region: "mena",
        is_gulf_impact: true,
        is_kinetic: true,
        severity: 5,
        sourceTier: "T1",
        corroborationCount: 2,
        sourceUrl: "https://ex.com/riyadh"
      })
    ],
    5
  );
  assert.ok(!top.some((e) => e.eventId === "oped-1"), "Op-Ed opinion question MUST be excluded from Top-5");
  assert.equal(top[0].eventId, "gulf-1", "Verified Gulf kinetic impact MUST rank #1 in Top-5");
});

// ============================================================================
// SUITE 3: Single Source of Truth, Anti-Saturation, Alert Gating & Formatting
// ============================================================================
await runSuite("3. Single Source of Truth, Anti-Saturation, Alert Gating & Telegram Formatting", async () => {
  // Normal elevated week: 8 events (none direct Gulf S5 kinetic) -> anti-saturation range 55..82
  const normalWeekEvents = [
    createVerifiedEvent({ eventId: "e1", region: "mena", location_id: "beirut", severity: 4, title_ar: "توتر جنوب لبنان", sourceUrl: "https://ex.com/1" }),
    createVerifiedEvent({ eventId: "e2", region: "mena", location_id: "gaza", severity: 4, title_ar: "اشتباكات غزة", sourceUrl: "https://ex.com/2" }),
    createVerifiedEvent({ eventId: "e3", region: "mena", location_id: "baghdad", severity: 3, title_ar: "تحركات أمنية بغداد", sourceUrl: "https://ex.com/3" }),
    createVerifiedEvent({ eventId: "e4", region: "mena", location_id: "tehran", severity: 3, title_ar: "تصريحات طهران حول التخصيب", sourceUrl: "https://ex.com/4" }),
    createVerifiedEvent({ eventId: "e5", region: "europe", location_id: "kyiv", severity: 4, title_ar: "ضربات شرق أوكرانيا", sourceUrl: "https://ex.com/5" }),
    createVerifiedEvent({ eventId: "e6", region: "asia", location_id: "taipei", severity: 3, title_ar: "مناورات قرب تايوان", sourceUrl: "https://ex.com/6" }),
    createVerifiedEvent({ eventId: "e7", region: "americas", location_id: "washington", severity: 3, title_ar: "قرارات الفيدرالي", sourceUrl: "https://ex.com/7" }),
    createVerifiedEvent({ eventId: "e8", region: "mena", location_id: "hormuz", category: "energy", severity: 3, title_ar: "متابعة ملاحة هرمز", sourceUrl: "https://ex.com/8" })
  ];
  const pastRuns = [
    { timestampUtc: "2026-12-24T07:00:00Z", globalTension: 68, gulfTension: 70, scoreStatus: "deterministic_v4" },
    { timestampUtc: "2026-12-25T07:00:00Z", globalTension: 70, gulfTension: 72, scoreStatus: "deterministic_v4" },
    { timestampUtc: "2026-12-26T07:00:00Z", globalTension: 69, gulfTension: 71, scoreStatus: "deterministic_v4" }
  ];
  const normalMetrics = computeCanonicalMetrics({
    events: normalWeekEvents,
    runsHistory: pastRuns,
    runMode: EXECUTION_MODES.SCHEDULED_BRIEF
  });
  assert.equal(normalMetrics.verified_count, 8);
  assert.ok(normalMetrics.gulf_score >= 45 && normalMetrics.gulf_score <= 84, `Anti-saturation Gulf score expected <= 84, got ${normalMetrics.gulf_score}`);
  assert.ok(normalMetrics.global_score >= 45 && normalMetrics.global_score <= 84, `Anti-saturation Global score expected <= 84, got ${normalMetrics.global_score}`);
  assert.notEqual(normalMetrics.alert_level, "emergency", "Normal elevated week without Gulf kinetic or +6 jump MUST NOT trigger 🚨 تنبيه طارئ");

  // Acute Gulf kinetic incident -> MUST trigger 🚨 تنبيه طارئ
  const acuteMetrics = computeCanonicalMetrics({
    events: [
      ...normalWeekEvents,
      createVerifiedEvent({
        eventId: "e9",
        region: "mena",
        location_id: "riyadh",
        impact_location: { id: "riyadh", name_ar: "الرياض", name_en: "Riyadh" },
        is_gulf_impact: true,
        is_kinetic: true,
        severity: 5,
        corroborationCount: 3,
        sourceTier: "T1",
        title_ar: "اعتراض هجوم صاروخي فوق الرياض",
        sourceUrl: "https://ex.com/9"
      })
    ],
    runsHistory: pastRuns,
    runMode: EXECUTION_MODES.SCHEDULED_BRIEF
  });
  assert.equal(acuteMetrics.alert_level, "emergency");
  assert.equal(acuteMetrics.alert_header_ar, "🚨 تنبيه طارئ");

  // Arabic pluralization
  assert.equal(formatArabicCount(1), "حدث واحد");
  assert.equal(formatArabicCount(2), "حدثان");
  assert.equal(formatArabicCount(5), "5 أحداث");
  assert.equal(formatArabicCount(34), "34 حدثاً");

  // RTL bidi isolation & smartSentenceTrim (no mid-word cuts, balanced parens)
  const bidi = wrapRtlBidi("(متوسط 7أ: 72)");
  assert.ok(bidi.startsWith("\u2067") && bidi.endsWith("\u2069"));

  const longAr = "أعلنت وزارة الطاقة استمرار تدفق الشحنات النفطية عبر المضيق (بمعدل طبيعي ومستقر دون أي انقطاع في الإمدادات الدولية حالياً).";
  const trimmed = smartSentenceTrim(longAr, 72);
  assert.ok(trimmed.length <= 72);
  assert.ok(!trimmed.includes("..."), "No ugly raw '...' slicing");
  const openP = (trimmed.match(/\(/g) || []).length;
  const closeP = (trimmed.match(/\)/g) || []).length;
  assert.equal(openP, closeP, "smartSentenceTrim MUST balance parentheses");

  // Redundant city prefix stripping
  assert.equal(stripRedundantCityPrefix("تل أبيب: اعتراض طائرات مسيرة", "تل أبيب"), "اعتراض طائرات مسيرة");
  assert.equal(stripRedundantCityPrefix("هافانا - انقطاع واسع للكهرباء", "هافانا"), "انقطاع واسع للكهرباء");

  // >20% Latin gate
  assert.equal(isLatinDominantTitle("US Navy deploys carrier strike group near Hormuz"), true);
  assert.equal(isLatinDominantTitle("تعزيزات بحرية قرب مضيق هرمز بالتنسيق مع NATO"), false);

  const latinEvents = [
    createVerifiedEvent({
      eventId: "lat-1",
      title_ar: "US sanctions Iranian shadow tanker network in Hormuz",
      title_en: "US sanctions Iranian shadow tanker network in Hormuz",
      location_id: "hormuz",
      location_ar: "مضيق هرمز",
      severity: 5,
      sourceUrl: "https://ex.com/lat1"
    })
  ];
  const translatedGate = await enforceArabicTop5Titles({
    events: latinEvents,
    coreDossiers: [],
    apiKey: "fake-key",
    paceMs: 0,
    backoffMs: [0],
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                items: [{ kind: "event", id: "lat-1", title_ar: "عقوبات أمريكية على شبكة ناقلات إيرانية في هرمز" }]
              })
            }]
          }
        }]
      })
    })
  });
  assert.equal(translatedGate.translatedCount, 1);
  assert.equal(isLatinDominantTitle(latinEvents[0].title_ar), false);

  // Low-impact Gulf omission in Telegram (e.g., Cuba dossier must NOT print أثر الخليج)
  const testPayload = {
    meta: { updated_at: "2026-12-27T07:05:00Z", run_mode: EXECUTION_MODES.SCHEDULED_BRIEF, events_count: 34 },
    metrics: { ...normalMetrics, verified_count: 34 },
    bluf: { ar: "توازنات الردع تبقى ضمن حدود الضبط العملياتي مع ثبات إمدادات النفط." },
    core_dossiers: [
      {
        title_ar: "هافانا: اضطرابات محلية في شبكة الكهرباء الكوبية",
        reality_vs_noise_short: "أزمة داخلية في بنية الطاقة الكوبية دون انعكاس على أسواق الخام العالمية.",
        gulf_impact_level: "low",
        gulf_impact_short: "",
        source_name: "بي بي سي",
        source_tier: "T1",
        source_url: "https://bbc.com/cuba-1",
        published_at: "2026-12-27T06:00:00Z",
        corroboration_count: 2
      },
      {
        title_ar: "تصاعد المخاطر البحرية قرب مضيق هرمز",
        reality_vs_noise_short: "حركة الناقلات مستمرة مع تشديد إجراءات الحماية البحرية.",
        gulf_impact_level: "high",
        gulf_impact_short: "يرفع علاوة التأمين الحربي على شحنات الخليج ويضغط على هوامش التصدير.",
        source_name: "رويترز",
        source_tier: "T1",
        source_url: "https://reuters.com/hormuz-1",
        published_at: "2026-12-27T06:30:00Z",
        corroboration_count: 3
      }
    ],
    signposts_72h: [{ ar: "متابعة أقساط التأمين الحربي عبر مضيق هرمز خلال 72 ساعة." }],
    events: []
  };

  const caption = buildTelegramPhotoCaption(testPayload);
  assert.ok(caption.includes("34 حدثاً موثقاً"), `Caption must use proper Arabic pluralization, got: ${caption}`);
  assert.ok(caption.includes(`${normalMetrics.gulf_score}`), "Caption must match canonical metrics.gulf_score");
  assert.ok(caption.includes("\u2067"), "Caption must apply RTL bidi isolation");

  const msgs = buildTelegramBriefMessages(testPayload);
  const fullBrief = msgs.join("\n");
  assert.ok(!fullBrief.includes("هافانا:"), "Must strip redundant city prefix from dossier title");
  const blocks = fullBrief.split("\n\n");
  assert.ok(!blocks[0].includes("أثر الخليج"), "Low-impact Cuba dossier MUST omit أثر الخليج line");
  assert.ok(blocks[1].includes("أثر الخليج"), "High-impact Hormuz dossier MUST include أثر الخليج line");
});

// ============================================================================
// SUITE 4: Primary->Fallback Failover & Total-Failure Kill-Switch
// ============================================================================
await runSuite("4. Primary->Fallback Failover & Total-Failure Kill-Switch", async () => {
  assert.equal(DEFAULT_PRIMARY_MODEL, "gemini-4-hydrogen");
  assert.equal(DEFAULT_FALLBACK_MODEL, "gemini-3.8-flash");
  assert.deepEqual(getConfiguredModelChain(), ["gemini-4-hydrogen", "gemini-3.8-flash"]);
  assert.equal(isValidGeminiModel("gemini-4-argon"), false, "Retired gemini-4-argon MUST be rejected");
  assert.equal(isValidGeminiModel("gemini-4-neon"), true, "Env swap to gemini-4-neon MUST be supported");

  const nowIso = new Date().toISOString();
  const sampleClusters = [
    {
      cluster_id: "evt-1",
      sourceTier: "T1",
      corroborationCount: 2,
      corroboratedSources: ["BBC", "Reuters"],
      publishedAtUtc: nowIso,
      lead: {
        title: "Gulf tanker escort mission expanded near Strait of Hormuz",
        snippet: "Coalition naval escorts increase patrols near Hormuz.",
        url: "https://bbc.com/hormuz-escort",
        source_ar: "بي بي سي",
        source_en: "BBC World",
        location_id: "hormuz",
        location_ar: "مضيق هرمز",
        location_en: "Strait of Hormuz",
        region: "mena",
        lat: 26.56,
        lng: 56.25,
        severity: 4,
        category: "energy"
      },
      sources: [
        { source_ar: "بي بي سي", source_en: "BBC World", sourceTier: "T1", url: "https://bbc.com/hormuz-escort" }
      ]
    }
  ];

  // 4A: Primary (gemini-4-hydrogen) returns 429 -> seamless failover to Fallback (gemini-3.8-flash)
  const hitModels = [];
  const failoverRes = await runThreePassGen4Pipeline({
    clusters: sampleClusters,
    apiKey: "fake-key",
    primaryModel: "gemini-4-hydrogen",
    fallbackModel: "gemini-3.8-flash",
    paceMs: 0,
    backoffMs: [0, 0, 0],
    fetchImpl: async (url, init) => {
      const m = String(url).match(/models\/([^:]+):/)?.[1] || "";
      hitModels.push(m);
      if (m === "gemini-4-hydrogen") {
        return { ok: false, status: 429, text: async () => "rate limited" };
      }
      const bodyText = String(init?.body || "");
      const isPass1 = bodyText.includes("Triage these") || bodyText.includes("EVENTS TO ANALYZE");
      const isPass3 = bodyText.includes("PASS 3") || bodyText.includes("Adversarial") || bodyText.includes("المرحلة الثالثة");
      if (isPass1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    events: [{
                      id: "evt-1",
                      drop: false,
                      title_ar: "توسيع مهام مرافقة الناقلات قرب مضيق هرمز",
                      title_en: "Naval escorts expanded near Hormuz",
                      summary_ar: "تشديد الدوريات البحرية لتأمين إمدادات الطاقة الخليجية.",
                      summary_en: "Naval patrols expanded to secure Gulf energy shipments.",
                      category: "energy",
                      severity: 4,
                      location_id: "hormuz"
                    }]
                  })
                }]
              }
            }]
          })
        };
      }
      if (isPass3) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    audit_summary: { ar: "تدقيق مكتمل.", en: "Audit complete." },
                    bluf: { ar: "تستمر الملاحة في مضيق هرمز تحت حماية دوريات بحرية معززة.", en: "Hormuz transit continues under enhanced naval escort." },
                    core_dossiers: [{
                      title_ar: "تعزيز الحماية البحرية قرب مضيق هرمز",
                      reality_vs_noise_short: "الدوريات الإضافية إجراء وقائي لا يعكس إغلاقاً للمضيق.",
                      gulf_impact_level: "high",
                      gulf_impact_short: "يحافظ على استمرارية الصادرات الخليجية مع ارتفاع محدود في التأمين.",
                      event_id: "evt-1",
                      source_url: "https://bbc.com/hormuz-escort"
                    }],
                    signposts_72h: [{ ar: "رصد حركة الناقلات وأقساط التأمين خلال 72 ساعة." }]
                  })
                }]
              }
            }]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  bluf: { ar: "الملاحة مستمرة عبر مضيق هرمز تحت حماية بحرية.", en: "Hormuz transit continues." },
                  overall_synthesis: { ar: "استمرار الملاحة مع رفع الجاهزية البحرية.", en: "Continued transit with elevated readiness." },
                  core_dossiers: [{
                    title_ar: "حماية الملاحة قرب مضيق هرمز",
                    reality_vs_noise_short: "تعزيز الدوريات إجراء ردعي مستقر.",
                    gulf_impact_level: "high",
                    gulf_impact_short: "يدعم استقرار الصادرات النفطية الخليجية.",
                    event_id: "evt-1",
                    source_url: "https://bbc.com/hormuz-escort"
                  }],
                  signposts_72h: [{ ar: "مراقبة أسعار التأمين البحري خلال 72 ساعة." }],
                  open_forecasts: [{
                    actor: "القوات البحرية في الخليج",
                    claim: "استمرار عبور الناقلات عبر مضيق هرمز دون إغلاق خلال 48 ساعة",
                    claim_en: "Tanker transit continues through Hormuz without closure for 48h",
                    region: "mena",
                    horizonHours: 48,
                    confidence: 92, // Intentionally overconfident -> MUST be capped to <= 70!
                    falsificationCondition: "توقف عبور الناقلات التجارية لأكثر من 6 ساعات"
                  }],
                  four_lenses: {
                    economic: { risk_level: "elevated", headline_ar: "استقرار الخام", analysis_ar: "تأثير محدود على الأسعار." },
                    military_strategic: { risk_level: "elevated", headline_ar: "ردع بحري", analysis_ar: "جاهزية دوريات المرافقة." },
                    social: { risk_level: "low", headline_ar: "أثر محدود", analysis_ar: "لا اضطراب في الإمدادات." },
                    diplomatic_political: { risk_level: "elevated", headline_ar: "تنسيق إقليمي", analysis_ar: "اتصالات أمنية متواصلة." }
                  },
                  macro_matrix: [{ sector_id: "oil_energy", direction: "volatile", rationale_ar: "تذبذب طفيف.", rationale_en: "Mild volatility." }],
                  connections: []
                })
              }]
            }
          }]
        })
      };
    }
  });
  assert.equal(failoverRes.aiFailed, false);
  assert.ok(hitModels.includes("gemini-4-hydrogen"), "Must attempt Primary gemini-4-hydrogen first");
  assert.ok(hitModels.includes("gemini-3.8-flash"), "Must fail over automatically to Fallback gemini-3.8-flash");
  assert.equal(failoverRes.passModels.pass2, "gemini-3.8-flash");
  assert.ok(
    failoverRes.open_forecasts[0].confidence >= 55 && failoverRes.open_forecasts[0].confidence <= 70,
    `48h forecast confidence 92 MUST be capped into [55, 70], got ${failoverRes.open_forecasts[0].confidence}`
  );

  // 4B: Total AI failure across BOTH Primary & Fallback -> Kill-Switch trips cleanly, Telegram aborted with 0 calls
  const ksRes = await runThreePassGen4Pipeline({
    clusters: sampleClusters,
    apiKey: "fake-key",
    primaryModel: "gemini-4-hydrogen",
    fallbackModel: "gemini-3.8-flash",
    paceMs: 0,
    backoffMs: [0, 0, 0],
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => "service unavailable" })
  });
  assert.equal(ksRes.aiFailed, true, "Total AI failure MUST trip Kill-Switch");
  assert.equal(ksRes.scoreStatus, "ai_failed");

  const tmpDir = mkdtempSync(join(tmpdir(), "marsad-v4-ks-"));
  try {
    const badJsonPath = join(tmpDir, "latest.json");
    writeFileSync(
      badJsonPath,
      JSON.stringify({
        ai_failed: true,
        score_status: "carried_forward",
        telemetry: { aiMode: "carried_forward", aiFailed: true },
        bluf: { ar: "يرصد مرصد حالياً دوافع الأطراف تتقاطع عند أمن الطاقة والملاحة" }
      }),
      "utf8"
    );
    assert.equal(shouldKillSwitchAbort(JSON.parse(readFileSync(badJsonPath, "utf8"))).abort, true);

    let outboundCalls = 0;
    const notifyRes = await dispatchReports({
      latestJsonPath: badJsonPath,
      telegramBotToken: "fake-token",
      telegramChatId: "12345",
      fetchImpl: async () => {
        outboundCalls += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });
    assert.equal(notifyRes.killed, true, "notify-report.mjs MUST abort when Kill-Switch is active");
    assert.equal(outboundCalls, 0, "Kill-Switch MUST guarantee 0 outbound Telegram HTTP calls");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// SUITE 5: Calibration & Forecast Archive Integrity (Live Disk + Synthetic)
// ============================================================================
await runSuite("5. Calibration & Forecast Archive Integrity (Zero Dupes, Sheet 04<->06 Sync, Brier Score)", async () => {
  const forecastsLedger = readForecastsLedger(ARCHIVE_DIR);
  const calMem = loadCalibrationMemory(ARCHIVE_DIR);

  // Zero duplicate forecastId entries in live site/data/archive/calibration-memory.json
  const seenFcIds = new Set();
  for (const lesson of calMem.lessons) {
    if (!lesson.forecastId) continue;
    assert.ok(
      !seenFcIds.has(lesson.forecastId),
      `Duplicate forecastId found in calibration-memory.json: ${lesson.forecastId}`
    );
    seenFcIds.add(lesson.forecastId);
  }

  // Zero verdict mismatches between Sheet 04 (forecasts_ledger.csv) and Sheet 06 (calibration-memory.json)
  const ledgerById = new Map(forecastsLedger.map((f) => [f.forecastId, String(f.status || "").toUpperCase()]));
  for (const lesson of calMem.lessons) {
    if (lesson.forecastId && ledgerById.has(lesson.forecastId)) {
      assert.equal(
        String(lesson.outcome).toUpperCase(),
        ledgerById.get(lesson.forecastId),
        `Verdict mismatch for ${lesson.forecastId}: Sheet 06=${lesson.outcome} vs Sheet 04=${ledgerById.get(lesson.forecastId)}`
      );
    }
  }

  // Explicit UTF-8 integrity check (no mojibake in calibration-memory.json or forecasts_ledger.csv)
  const calRaw = readFileSync(join(ARCHIVE_DIR, "calibration-memory.json"), "utf8");
  assert.ok(!/Ã|â€|Ø§Ù/.test(calRaw), "calibration-memory.json must have clean UTF-8 without mojibake");

  // Separated open_active vs expired_ungraded + Brier Score + strict v4 vs legacy separation
  const stats = computeForecastStats([
    { forecastId: "f-leg", createdAtUtc: "2026-12-10T00:00:00Z", status: "VERIFIED", confidence: 80 },
    { forecastId: "f-v4-1", createdAtUtc: "2026-12-21T00:00:00Z", status: "VERIFIED", confidence: 70 },
    { forecastId: "f-v4-2", createdAtUtc: "2026-12-22T00:00:00Z", status: "PARTIAL", confidence: 60 },
    { forecastId: "f-v4-3", createdAtUtc: "2026-12-23T00:00:00Z", status: "REFUTED", confidence: 65 },
    { forecastId: "f-open", createdAtUtc: "2026-12-27T00:00:00Z", status: "PENDING", confidence: 60 },
    { forecastId: "f-exp", createdAtUtc: "2026-12-12T00:00:00Z", status: "EXPIRED_UNGRADED", confidence: 70 }
  ]);
  assert.equal(stats.open_active, 1, "open_active must count ONLY PENDING");
  assert.equal(stats.expired_ungraded, 1, "expired_ungraded must be counted separately from open_active");
  assert.equal(stats.v4Graded, 3, "v4Graded must isolate post-Dec-20 graded rows");
  assert.equal(stats.legacyGraded, 1);
  assert.equal(stats.v4AccuracyPct, 50, "(1 + 0.5 + 0) / 3 = 50%");
  assert.ok(stats.brierScore >= 0 && stats.brierScore <= 1, `Brier Score must be in [0,1], got ${stats.brierScore}`);

  // Deduplication on updateCalibrationMemory even when conflicting duplicates are fed in
  const tmpArch = mkdtempSync(join(tmpdir(), "marsad-v4-cal-"));
  try {
    const res = updateCalibrationMemory(
      [
        { lessonId: "l1", forecastId: "fc-dup", outcome: "VERIFIED", biasPattern: "old", ruleForFutureRuns: "rule 1" },
        { lessonId: "l2", forecastId: "fc-dup", outcome: "REFUTED", biasPattern: "new", ruleForFutureRuns: "rule 2" }
      ],
      {
        archiveDir: tmpArch,
        forecastsLedger: [{ forecastId: "fc-dup", status: "PARTIAL" }]
      }
    );
    assert.equal(res.lessons.length, 1, "updateCalibrationMemory must deduplicate strictly by forecastId");
    assert.equal(res.lessons[0].outcome, "PARTIAL", "Outcome must sync to forecasts_ledger authoritative verdict");
  } finally {
    rmSync(tmpArch, { recursive: true, force: true });
  }
});

// ============================================================================
// SUITE 6: Full Local End-to-End Dry Run Against Real Live Feeds
// ============================================================================
let dryRunSummary = null;
await runSuite("6. Local End-to-End Dry Run (Real Live Feeds, Zero Prod Mutations, Zero Telegram Send)", async () => {
  const beforeLatestRaw = existsSync(LATEST_JSON_PATH) ? readFileSync(LATEST_JSON_PATH, "utf8") : null;
  const tmpDry = mkdtempSync(join(tmpdir(), "marsad-v4-dryrun-"));

  try {
    const dryJsonPath = join(tmpDry, "latest.json");
    const dryReportsDir = join(tmpDry, "reports");
    const hasLiveGeminiKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 10);

    // If GEMINI_API_KEY is unset in the local dev sandbox, intercept ONLY Gemini API calls with a
    // clean v4.0 structured responder while letting ALL real RSS, GDELT & Think-Tank HTTP fetches run live!
    const hybridFetch = hasLiveGeminiKey
      ? fetch
      : async (url, init) => {
          const urlStr = String(url);
          if (!urlStr.includes("generativelanguage.googleapis.com")) {
            return fetch(url, init);
          }
          const bodyStr = String(init?.body || "");
          // Extract event IDs from Pass 1 prompt if present
          if (bodyStr.includes("EVENTS TO ANALYZE") || bodyStr.includes("Triage these")) {
            const idMatches = [...bodyStr.matchAll(/"id"\s*:\s*"(evt-\d+)"/g)].map((m) => m[1]);
            const uniqueIds = [...new Set(idMatches)];
            return {
              ok: true,
              status: 200,
              json: async () => ({
                candidates: [{
                  content: {
                    parts: [{
                      text: JSON.stringify({
                        events: uniqueIds.map((id) => ({
                          id,
                          drop: false,
                          title_ar: `رصد استراتيجي موثق (${id}) في مسرح التوترات الإقليمية`,
                          title_en: `Verified strategic development (${id})`,
                          summary_ar: "متابعة ميدانية موثقة لتطورات الأمن الإقليمي وأسواق الطاقة.",
                          summary_en: "Verified field tracking of regional security and energy markets."
                        }))
                      })
                    }]
                  }
                }]
              })
            };
          }
          if (bodyStr.includes("THINK-TANK") || bodyStr.includes("مراكز الأبحاث") && bodyStr.includes("tt-")) {
            const ttIds = [...new Set([...bodyStr.matchAll(/"id"\s*:\s*"(tt-\d+)"/g)].map((m) => m[1]))];
            return {
              ok: true,
              status: 200,
              json: async () => ({
                candidates: [{
                  content: {
                    parts: [{
                      text: JSON.stringify({
                        insights: ttIds.map((id) => ({
                          id,
                          title_ar: `تحليل بحثي دولي (${id}) حول توازنات الطاقة والردع`,
                          takeaway_ar: "تقدير بحثي يسلط الضوء على توازنات الأمن الإقليمي وممرات الطاقة.",
                          takeaway_en: "Policy assessment highlighting regional security and energy corridors."
                        }))
                      })
                    }]
                  }
                }]
              })
            };
          }
          // Pass 2 or Pass 3
          const topUrl = bodyStr.match(/https?:\/\/[^\s"\\]+/)?.[0] || "";
          return {
            ok: true,
            status: 200,
            json: async () => ({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      bluf: {
                        ar: "تظل معادلة الردع في الإقليم محكومة بحسابات ضبط التصعيد واستمرارية تدفق الطاقة. الأولوية للمراقبة الميدانية المباشرة لممرات الخليج والبحر الأحمر بعيداً عن الضجيج الإعلامي.",
                        en: "Regional deterrence remains bounded by escalation management and energy flow continuity."
                      },
                      overall_synthesis: {
                        ar: "يعكس المسح الحي للمصادر استمرار التوترات المضبوطة في مسارح الشرق الأوسط مع بقاء إمدادات الطاقة الخليجية مستقرة تحت مراقبة بحرية مشددة.",
                        en: "Live source sweep shows contained Middle East tensions with Gulf energy exports remaining steady."
                      },
                      core_dossiers: [
                        {
                          title_ar: "توازن الردع وأمن الملاحة في الخليج والبحر الأحمر",
                          reality_vs_noise_short: "الإجراءات البحرية الراهنة وقائية ولا تشير إلى إغلاق فوري للممرات.",
                          gulf_impact_level: "high",
                          gulf_impact_short: "يؤثر مباشرة على علاوة التأمين الحربي ومسار إمدادات الطاقة الخليجية.",
                          event_id: "evt-1",
                          source_url: topUrl
                        },
                        {
                          title_ar: "حسابات القوى الكبرى وتداعياتها على أسواق النفط",
                          reality_vs_noise_short: "التحركات الدبلوماسية تسبق أي تغيير عملياتي واسع في سلاسل الإمداد.",
                          gulf_impact_level: "medium",
                          gulf_impact_short: "ينعكس على تذبذب خام برنت وتوقعات أوبك+ للفصل القادم.",
                          event_id: "evt-2",
                          source_url: topUrl
                        }
                      ],
                      signposts_72h: [
                        { ar: "متابعة أقساط التأمين الحربي وحركة الناقلات في هرمز وباب المندب." },
                        { ar: "رصد أي استهداف مباشر لمنشآت الطاقة أو البنية التحتية الخليجية." },
                        { ar: "تتبع إشارات أوبك+ وتدفقات خام برنت خلال 72 ساعة." }
                      ],
                      four_lenses: {
                        economic: { risk_level: "elevated", headline_ar: "تقلب مضبوط في الطاقة", analysis_ar: "تذبذب الأسعار ضمن نطاق علاوة المخاطر الجيوسياسية." },
                        military_strategic: { risk_level: "elevated", headline_ar: "ردع متبادل", analysis_ar: "استمرار قواعد الاشتباك المحسوبة دون توسع إقليمي شامل." },
                        social: { risk_level: "moderate", headline_ar: "ضغوط تضخمية محدودة", analysis_ar: "استقرار داخلي في دول الخليج مع متابعة كلفة الشحن." },
                        diplomatic_political: { risk_level: "elevated", headline_ar: "قنوات احتواء نشطة", analysis_ar: "اتصالات إقليمية ودولية لمنع انزلاق الممرات البحرية." }
                      },
                      macro_matrix: [
                        { sector_id: "oil_energy", direction: "volatile", rationale_ar: "علاوة مخاطر محدودة.", rationale_en: "Bounded risk premium." },
                        { sector_id: "shipping", direction: "volatile", rationale_ar: "حذر في البحر الأحمر.", rationale_en: "Red Sea caution." },
                        { sector_id: "gold", direction: "up", rationale_ar: "تحوط دفاعي.", rationale_en: "Defensive hedging." },
                        { sector_id: "markets", direction: "neutral", rationale_ar: "تسعير حذر.", rationale_en: "Cautious pricing." },
                        { sector_id: "gulf", direction: "neutral", rationale_ar: "مرونة مالية وأمنية.", rationale_en: "Fiscal and security resilience." }
                      ],
                      open_forecasts: [
                        {
                          actor: "سوق الشحن البحري في مضيق هرمز",
                          claim: "استمرار عبور الناقلات التجارية دون انقطاع كامل خلال 48 ساعة",
                          claim_en: "Commercial tankers continue Hormuz transit without full disruption for 48h",
                          region: "mena",
                          horizonHours: 48,
                          confidence: 65,
                          falsificationCondition: "تعليق حركة الناقلات لأكثر من 6 ساعات متواصلة"
                        }
                      ],
                      connections: [],
                      audit_summary: { ar: "تم تدقيق المخرجات وفق معايير v4.0.", en: "Audited to v4.0 standards." }
                    })
                  }]
                }
              }]
            })
          };
        };

    const payload = await runIngestion({
      cliMode: "scheduled",
      dryRun: true,
      dryRunOutputPath: dryJsonPath,
      apiKey: hasLiveGeminiKey ? process.env.GEMINI_API_KEY : "dry-run-local-mock-key",
      fetchImpl: hybridFetch
    });

    assert.equal(payload.aiFailed, undefined);
    assert.equal(payload.meta.schema_version, "4.0.0");
    assert.ok(payload.meta.raw_items_count > 10, `Expected real live feeds to return >10 items, got ${payload.meta.raw_items_count}`);
    assert.ok(payload.metrics && Number.isFinite(payload.metrics.gulf_score), "Canonical metrics object must be present");
    assert.equal(payload.gulf_tension, payload.metrics.gulf_score, "Single Source of Truth: gulf_tension === metrics.gulf_score");
    assert.equal(payload.global_tension, payload.metrics.global_score, "Single Source of Truth: global_tension === metrics.global_score");
    assert.equal(payload.meta.events_count, payload.metrics.verified_count, "Single Source of Truth: events_count === metrics.verified_count");

    // Generate map PNG + 6-tab Excel in isolated dryRun directory
    const rep = await generateReports({
      latestJsonPath: dryJsonPath,
      reportsDir: dryReportsDir,
      dryRun: true,
      skipPdf: true
    });
    assert.ok(existsSync(rep.mapPngPath), "Dry-run tactical map PNG must be generated");
    assert.ok(existsSync(rep.cumulativeExcelPath), "Dry-run 6-tab Excel workbook must be generated");

    // Render Telegram preview WITHOUT calling Telegram API
    const tgPreview = await dispatchReports({
      latestJsonPath: dryJsonPath,
      reportsDir: dryReportsDir,
      dryRun: true
    });
    assert.equal(tgPreview.dryRun, true);
    assert.equal(tgPreview.killed, false);
    assert.ok(tgPreview.caption.length <= 450, `Dry-run caption must be <= 450 chars, got ${tgPreview.caption.length}`);
    assert.ok(tgPreview.messages[0].length <= 2200, `Dry-run brief must be <= 2200 chars, got ${tgPreview.messages[0].length}`);

    // Verify ZERO mutation of production site/data/latest.json
    const afterLatestRaw = existsSync(LATEST_JSON_PATH) ? readFileSync(LATEST_JSON_PATH, "utf8") : null;
    assert.equal(afterLatestRaw, beforeLatestRaw, "Dry-run MUST NOT mutate production site/data/latest.json");

    dryRunSummary = {
      liveAiKeyUsed: hasLiveGeminiKey,
      rawItemsFetched: payload.meta.raw_items_count,
      feedsHealthy: `${payload.meta.sources_healthy}/${payload.meta.sources_total}`,
      metrics: payload.metrics,
      modelsUsed: payload.telemetry.modelsUsed,
      captionLength: tgPreview.caption.length,
      briefLength: tgPreview.messages[0].length
    };
  } finally {
    rmSync(tmpDry, { recursive: true, force: true });
  }
});

console.log("\n======================================================================");
console.log(`MARSAD INTEL v4.0 VERIFICATION SUMMARY: ${passed.length} passed, ${failed.length} failed`);
if (dryRunSummary) {
  console.log("\n[Canonical JSON Metrics Summary from Live-Feed Dry Run]:");
  console.log(JSON.stringify(dryRunSummary, null, 2));
}
console.log("======================================================================");

if (failed.length > 0) {
  process.exitCode = 1;
}
