import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { cleanText, parseRssXml, MAX_SNIPPET_LENGTH } from "../scripts/lib/rss.mjs";
import { deduplicateAndCluster, headlineSimilarity } from "../scripts/lib/dedupe.mjs";
import { loadGazetteer, geocodeText, classifyCategory, estimateSeverity } from "../scripts/lib/geo.mjs";
import {
  parseGeminiJson,
  callGeminiWithFallback,
  runDeepBrief,
  shouldRunDeepBrief,
  DEEP_FALLBACK_CHAIN
} from "../scripts/lib/gemini.mjs";
import { eventsToCsv, sanitizeCsvCell, UTF8_BOM } from "../scripts/lib/csv.mjs";
import { buildCsvContent as clientBuildCsv, sanitizeCsvCell as clientSanitizeCsv } from "../site/js/export.js";

describe("Gazetteer & Geocoding", () => {
  it("loads 160+ curated locations including all key strategic chokepoints", () => {
    const gaz = loadGazetteer();
    const total = gaz.chokepoints.length + gaz.locations.length;
    assert.ok(total >= 160, `Expected >= 160 gazetteer entries, got ${total}`);
    const cpIds = new Set(gaz.chokepoints.map((c) => c.id));
    for (const id of ["hormuz", "bab-el-mandeb", "suez", "taiwan-strait", "malacca", "bosporus", "panama"]) {
      assert.ok(cpIds.has(id), `Missing strategic chokepoint: ${id}`);
    }
  });

  it("geocodes Arabic and English headlines accurately including MENA/Gulf hubs and chokepoints", () => {
    const hormuz = geocodeText("Tanker traffic slows near Strait of Hormuz amid Gulf tensions");
    assert.equal(hormuz.location_id, "hormuz");
    assert.equal(hormuz.is_chokepoint, true);
    assert.equal(hormuz.region, "mena");

    const riyadh = geocodeText("الرياض تستضيف قمة استثمارية كبرى بمشاركة أرامكو");
    assert.equal(riyadh.location_id, "riyadh");
    assert.equal(riyadh.region, "mena");

    const nyc = geocodeText("Wall Street rallies as Nasdaq hits record high");
    assert.equal(nyc.location_id, "new-york");
    assert.equal(nyc.region, "americas");
  });

  it("classifies categories and estimates severity accurately", () => {
    assert.equal(classifyCategory("OPEC crude tanker transits Strait of Hormuz"), "energy");
    assert.equal(classifyCategory("Federal Reserve signals interest rate hold as Nasdaq slides"), "markets");
    assert.equal(classifyCategory("TSMC and Nvidia expand AI semiconductor fabrication"), "tech");
    assert.ok(estimateSeverity("Missile attack hits tanker near Hormuz blockade", { isChokepoint: true }) >= 4);
  });
});

describe("RSS Parsing & Copyright Snippet Cap", () => {
  it("strips HTML, decodes entities, and caps snippets at <= 200 chars", () => {
    const longDesc = "<p>Breaking &amp; urgent: " + "oil shipping update ".repeat(30) + "</p>";
    const xml = `<?xml version="1.0"?><rss><channel><item>
      <title><![CDATA[Brent crude rises on Red Sea risk]]></title>
      <link>https://example.com/news/1</link>
      <description><![CDATA[${longDesc}]]></description>
      <pubDate>${new Date().toUTCString()}</pubDate>
    </item></channel></rss>`;
    const items = parseRssXml(xml, {
      id: "test-feed",
      name_ar: "تجربة",
      name_en: "Test Feed",
      region_bias: "markets_energy",
      lang: "en"
    });
    assert.equal(items.length, 1);
    assert.ok(items[0].snippet.length <= MAX_SNIPPET_LENGTH);
    assert.ok(!items[0].snippet.includes("<p>"));
    assert.ok(items[0].snippet.includes("&"));
    assert.equal(cleanText("<b>Hello</b> &quot;World&quot;"), "Hello \"World\"");
  });
});

describe("Fuzzy Deduplication & Multi-Source Story Clustering", () => {
  it("merges near-identical headlines from multiple outlets into one cluster", () => {
    const now = new Date().toISOString();
    const sim = headlineSimilarity(
      "OPEC+ agrees to extend oil output cuts through next quarter",
      "OPEC+ agrees to extend oil production cuts into next quarter"
    );
    assert.ok(sim >= 0.44, `Expected similarity >= 0.44, got ${sim}`);

    const clusters = deduplicateAndCluster([
      {
        source_id: "cnbc",
        source_ar: "سي إن بي سي",
        source_en: "CNBC",
        region_bias: "markets_energy",
        lang: "en",
        location_id: "vienna",
        title: "OPEC+ agrees to extend oil output cuts through next quarter",
        snippet: "Ministers cite market balance.",
        url: "https://example.com/cnbc/1",
        published_at: now
      },
      {
        source_id: "bbc",
        source_ar: "بي بي سي",
        source_en: "BBC World",
        region_bias: "western",
        lang: "en",
        location_id: "vienna",
        title: "OPEC+ agrees to extend oil production cuts into next quarter",
        snippet: "Energy markets react to decision.",
        url: "https://example.com/bbc/1",
        published_at: now
      },
      {
        source_id: "aj-ar",
        source_ar: "الجزيرة",
        source_en: "Al Jazeera Arabic",
        region_bias: "arabic_mena",
        lang: "ar",
        location_id: "vienna",
        title: "أوبك تمدد خفض إنتاج النفط خلال الربع المقبل",
        snippet: "قرار مرتقب في أسواق النفط.",
        url: "https://example.com/aj/1",
        published_at: now
      }
    ]);

    assert.equal(clusters.length, 1, "All 3 multi-perspective articles should cluster into 1 story");
    assert.equal(clusters[0].source_count, 3);
    assert.equal(clusters[0].perspectives.length, 3);
  });
});

describe("Gemini JSON Parser & Mandatory 403/429 Model Fallback Chain", () => {
  it("parses raw JSON, markdown fenced JSON, and wrapped JSON cleanly", () => {
    assert.deepEqual(parseGeminiJson('{"ok":true,"n":5}'), { ok: true, n: 5 });
    assert.deepEqual(parseGeminiJson("```json\n{\"items\":[1,2]}\n```"), { items: [1, 2] });
    assert.deepEqual(parseGeminiJson("Analysis complete:\n{\"status\":\"ready\"}\nThanks."), { status: "ready" });
  });

  it("retries gemini-4-neon (403) -> gemini-4-hydrogen (429) -> gemini-3.5-flash-lite (200)", async () => {
    const calledModels = [];
    const mockFetch = async (url) => {
      const m = url.match(/models\/([^:]+):generateContent/)?.[1];
      calledModels.push(m);
      if (m === "gemini-4-neon") {
        return { ok: false, status: 403, text: async () => "Billing required" };
      }
      if (m === "gemini-4-hydrogen") {
        return { ok: false, status: 429, text: async () => "Quota exceeded" };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ status: "recovered", model: m }) }] } }]
        })
      };
    };

    const res = await callGeminiWithFallback({
      models: DEEP_FALLBACK_CHAIN,
      prompt: "test",
      apiKey: "fake-key-for-unit-test",
      fetchImpl: mockFetch
    });

    assert.deepEqual(calledModels, ["gemini-4-neon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"]);
    assert.equal(res.ok, true);
    assert.equal(res.mode, "gemini_live");
    assert.equal(res.modelUsed, "gemini-3.5-flash-lite");
    assert.equal(res.data.status, "recovered");
  });

  it("falls back to local heuristic mode without crashing when all Gemini models return 403/404/429", async () => {
    const calledModels = [];
    const mockFetch = async (url) => {
      const m = url.match(/models\/([^:]+):generateContent/)?.[1];
      calledModels.push(m);
      const statusMap = {
        "gemini-4-neon": 403,
        "gemini-4-hydrogen": 404,
        "gemini-3.5-flash-lite": 429
      };
      return { ok: false, status: statusMap[m] || 429, text: async () => "Unavailable" };
    };

    const sampleEvents = [
      {
        id: "evt-1",
        title_ar: "تصعيد في مضيق هرمز",
        title_en: "Tensions rise in Strait of Hormuz",
        category: "energy",
        severity: 5,
        region: "mena",
        location_ar: "مضيق هرمز",
        location_en: "Strait of Hormuz",
        lat: 26.56,
        lng: 56.25,
        is_chokepoint: true,
        source_count: 3
      },
      {
        id: "evt-2",
        title_ar: "تذبذب الأسهم في نيويورك",
        title_en: "Wall Street stocks volatile on crude spike",
        category: "markets",
        severity: 4,
        region: "americas",
        location_ar: "نيويورك",
        location_en: "New York",
        lat: 40.71,
        lng: -74.0,
        is_chokepoint: false,
        source_count: 2
      }
    ];

    const brief = await runDeepBrief(sampleEvents, {
      apiKey: "fake-key-for-unit-test",
      deepModel: "gemini-4-neon",
      fetchImpl: mockFetch
    });

    assert.deepEqual(calledModels, ["gemini-4-neon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"]);
    assert.equal(brief.aiMode, "heuristic_fallback");
    assert.equal(brief.activeDeepModel, "heuristic");
    assert.ok(brief.executive_brief.length >= 2);
    assert.equal(brief.macro_matrix.length, 5);
    assert.ok(brief.connections.length >= 1);
  });

  it("triggers deep brief on force_deep, severity >= 4, or 6h cadence", () => {
    assert.equal(shouldRunDeepBrief({ forceDeep: true }).run, true);
    assert.equal(shouldRunDeepBrief({ events: [{ severity: 4 }] }).run, true);
    const recent = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    assert.equal(
      shouldRunDeepBrief({
        forceDeep: false,
        events: [{ severity: 2 }],
        previousDeepAt: recent,
        now: new Date("2026-12-09T01:00:00Z")
      }).run,
      false
    );
  });
});

describe("UTF-8 BOM CSV & Formula-Injection Guard", () => {
  it("prepends UTF-8 BOM and neutralizes Excel formula injection in backend and client exporters", () => {
    assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
    assert.equal(sanitizeCsvCell("+1+1"), "'+1+1");
    assert.equal(sanitizeCsvCell("-2+3"), "'-2+3");
    assert.equal(sanitizeCsvCell("@SUM(A1:A5)"), "'@SUM(A1:A5)");
    assert.equal(clientSanitizeCsv("=HYPERLINK(\"http://evil\")"), "\"'=HYPERLINK(\"\"http://evil\"\")\"");

    const sample = [
      {
        id: "evt-1",
        published_at: "2026-12-09T10:00:00Z",
        severity: 5,
        category: "energy",
        region: "mena",
        location_ar: "الرياض",
        location_en: "Riyadh",
        lat: 24.71,
        lng: 46.67,
        title_ar: "=تقرير عاجل، اختبار",
        title_en: "+Alert, \"quoted\" headline",
        summary_ar: "ملخص آمن",
        summary_en: "@Summary",
        source_count: 1,
        sources: [{ source_en: "BBC World", url: "https://example.com" }]
      }
    ];

    const backendCsv = eventsToCsv(sample);
    const clientCsv = clientBuildCsv(sample);

    for (const csv of [backendCsv, clientCsv]) {
      assert.equal(csv.charCodeAt(0), UTF8_BOM.charCodeAt(0), "CSV must start with UTF-8 BOM");
      assert.ok(csv.includes("'=تقرير عاجل، اختبار"));
      assert.ok(csv.includes("\"'+Alert, \"\"quoted\"\" headline\""));
      assert.ok(csv.includes("'@Summary"));
    }
  });
});
