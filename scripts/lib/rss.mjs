import {
  formatKsaDateTime,
  formatKsaShortTime,
  computeAgeMinutes,
  getFreshnessTag,
  normalizeSourceTier
} from "../schema.mjs";

export const MAX_SNIPPET_LENGTH = 200;
export const MAX_BREAKING_AGE_HOURS = 48;

const HTML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "'",
  rsquo: "'",
  ldquo: "\"",
  rdquo: "\"",
  hellip: "…"
};

const NOISE_URL_PATTERNS = [
  /\/sports?\//i,
  /\/football\//i,
  /\/soccer\//i,
  /\/tennis\//i,
  /\/cricket\//i,
  /\/golf\//i,
  /\/rugby\//i,
  /\/boxing\//i,
  /\/basketball\//i,
  /\/formula-?1\//i,
  /\/motorsport\//i,
  /\/culture\//i,
  /\/lifestyle\//i,
  /\/entertainment\//i,
  /\/celebrity\//i,
  /\/movies?\//i,
  /\/film\//i,
  /\/music\//i,
  /\/fashion\//i,
  /\/food\//i,
  /\/travel\//i,
  /\/tv-and-radio\//i,
  /\/arts?\//i,
  /\/lifeandstyle\//i
];

const NOISE_TEXT_PATTERNS = [
  /\bchampions league\b/i,
  /\bpremier league\b/i,
  /\bla liga\b/i,
  /\bserie a\b/i,
  /\bbundesliga\b/i,
  /\bformula [123]\b/i,
  /\bgrand prix\b/i,
  /\bfifa\b/i,
  /\buefa\b/i,
  /\bnba\b/i,
  /\bnfl\b/i,
  /\bmlb\b/i,
  /\bnhl\b/i,
  /\bwimbledon\b/i,
  /\bworld cup qualifier\b/i,
  /\bgoalkeeper\b/i,
  /\bhat[- ]trick\b/i,
  /\btransfer window\b/i,
  /\bpedestrian\b/i,
  /\bdrunk(?:en)? (?:crash|driver|driving)\b/i,
  /\bhit[- ]and[- ]run\b/i,
  /\bbrick thrown\b/i,
  /\bsunrise\b/i,
  /\bsunset photos?\b/i,
  /\bdouble rainbow\b/i,
  /\bcelebrity\b/i,
  /\bred carpet\b/i,
  /\bbox office\b/i,
  /\boscar(?:s)?\b/i,
  /\bgrammy(?:s)?\b/i,
  /\bchef(?:'s|s)?\b/i,
  /\brecipe(?:s)?\b/i,
  /\bhoroscope\b/i,
  /\breality tv\b/i,
  /\btaylor swift\b/i,
  /\bkardashian\b/i,
  /\broyal baby\b/i,
  /\bmissing dog\b/i,
  /\bcat video\b/i,
  /\bhome electrification\b/i,
  /\bheat pump guide\b/i,
  /\bapartment building collapse(?:s|d)?\b/i,
  /دوري أبطال/,
  /دوري ابطال/,
  /كأس العالم/,
  /كاس العالم/,
  /الدوري الإنجليزي/,
  /الدوري الإسباني/,
  /الدوري السعودي للمحترفين/,
  /كرة القدم/,
  /ريال مدريد/,
  /برشلونة/,
  /مانشستر يونايتد/,
  /مانشستر سيتي/,
  /ليفربول/,
  /أرسنال/,
  /بايرن ميونخ/,
  /فورمولا\s*[123]/,
  /تنس/,
  /انهيار مبنى/,
  /انهيار عقار/,
  /حادث مروري/,
  /حادث سير/,
  /دهس مشاة/,
  /شروق الشمس/,
  /غروب الشمس/,
  /وصفة طبخ/,
  /شيف/,
  /مهرجان كان/,
  /حفل الأوسكار/,
  /أخبار الفن/,
  /مشاهير/
];

const SPAM_PATTERNS = [
  /\bcasinos?\b/i,
  /\bglücksspiel\b/i,
  /\bgambling\b/i,
  /\bslot machines?\b/i,
  /\bvirements? bancaires? sécurisés?\b/i,
  /\bauto-generated post_excerpt\b/i,
  /\bonline poker\b/i,
  /\bplay blackjack\b/i,
  /\bsportsbook\b/i
];

export function isNoiseItem(item) {
  if (!item) return true;
  const title = String(item.title || "");
  const text = `${title} ${item.snippet || ""}`;
  // Always strip injected casino/gambling spam even on think-tank feeds
  if (SPAM_PATTERNS.some((re) => re.test(text))) {
    return true;
  }
  if (item.is_analysis) return false;

  const url = String(item.url || "");
  if (NOISE_URL_PATTERNS.some((re) => re.test(url))) {
    return true;
  }
  if (NOISE_TEXT_PATTERNS.some((re) => re.test(text))) {
    return true;
  }
  if (
    /\b(arrested after pedestrian|seriously hurt in crash|local driver arrested|stolen car|shoplifting|bar fight|pub brawl)\b/i.test(
      title
    )
  ) {
    return true;
  }
  return false;
}

export function filterNoiseItems(items) {
  const kept = [];
  let dropped = 0;
  for (const item of items || []) {
    if (isNoiseItem(item)) {
      dropped++;
    } else {
      kept.push(item);
    }
  }
  return { kept, dropped };
}

export function decodeHtmlEntities(input) {
  if (!input) return "";
  return String(input)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&([a-zA-Z]+);/g, (match, name) => HTML_ENTITIES[name.toLowerCase()] ?? match);
}

export const MAX_THINK_TANK_AGE_DAYS = 7;

export function isWithinAgeDays(isoString, maxDays = MAX_THINK_TANK_AGE_DAYS, nowMs = Date.now()) {
  if (!isoString) return false;
  const ts = new Date(isoString).getTime();
  if (!Number.isFinite(ts)) return false;
  const ageMs = nowMs - ts;
  // Reject items older than maxDays or absurdly far in future
  return ageMs <= maxDays * 24 * 3600 * 1000 && ageMs >= -48 * 3600 * 1000;
}

export function filterStaleAndUndatedItems(
  items,
  { maxAgeHours = MAX_BREAKING_AGE_HOURS, nowMs = Date.now() } = {}
) {
  const kept = [];
  let droppedStale = 0;
  let droppedUndated = 0;
  const maxAgeMs = maxAgeHours * 3600 * 1000;

  for (const item of items || []) {
    if (!item) continue;
    const iso = item.publishedAtUtc ?? item.published_at ?? null;
    const ts = iso ? new Date(iso).getTime() : Number.NaN;
    if (item.hasValidDate === false || !iso || !Number.isFinite(ts)) {
      droppedUndated++;
      continue;
    }
    const ageMs = nowMs - ts;
    if (ageMs > maxAgeMs || ageMs < -48 * 3600 * 1000) {
      droppedStale++;
      continue;
    }
    const ageMinutes =
      item.ageMinutes !== undefined && item.ageMinutes !== null
        ? item.ageMinutes
        : computeAgeMinutes(iso, nowMs);
    kept.push({
      ...item,
      hasValidDate: true,
      publishedAtUtc: iso,
      published_at: iso,
      publishedAtKsa: item.publishedAtKsa || formatKsaDateTime(iso),
      publishedTimeKsaShort: item.publishedTimeKsaShort || formatKsaShortTime(iso),
      ageMinutes,
      freshness: item.freshness || getFreshnessTag(ageMinutes)
    });
  }

  return { kept, droppedStale, droppedUndated };
}

export function stripWordPressBoilerplate(input) {
  if (!input) return "";
  return String(input)
    .replace(/\bAuto-generated post_excerpt\b[:\s]*/gi, "")
    .replace(/\s*The post\s+[\s\S]*?\s+appeared first on\s+[^.\n]+\.?\s*$/gi, "")
    .replace(/\s*appeared first on\s+[^.\n]+\.?\s*$/gi, "")
    .replace(/\s*Continue reading\s+(?:on|at)\s+[^.\n]+\.?\s*$/gi, "")
    .replace(/\s*Read more\s+at\s+[^.\n]+\.?\s*$/gi, "")
    .replace(/\[&#8230;\]|\[\u2026\]|\[\.\.\.\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanText(input, maxLen = 0) {
  if (!input) return "";
  const withoutCdata = String(input).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const decoded = decodeHtmlEntities(withoutCdata);
  const stripped = decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const withoutBoilerplate = stripWordPressBoilerplate(decodeHtmlEntities(stripped));
  const normalized = withoutBoilerplate
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (maxLen > 0 && normalized.length > maxLen) {
    return normalized.slice(0, maxLen - 1).trimEnd() + "…";
  }
  return normalized;
}

function extractTag(block, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(":", "\\:");
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
    const match = block.match(regex);
    if (match && match[1]) {
      return match[1];
    }
  }
  return "";
}

function extractLink(block) {
  const atomHref = block.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/i);
  if (atomHref && atomHref[1]) {
    return decodeHtmlEntities(atomHref[1].trim());
  }
  const rssLink = extractTag(block, ["link", "guid"]);
  const cleaned = cleanText(rssLink);
  if (/^https?:\/\//i.test(cleaned)) {
    return cleaned;
  }
  return "";
}

/**
 * Parse raw RSS/Atom/GDELT date string into strict ISO-8601 UTC.
 * NEVER fabricates `new Date()` when missing or invalid — returns null so undated items are flagged.
 */
export function parseDateToIso(rawDate) {
  if (!rawDate) return null;
  const cleaned = cleanText(rawDate);
  if (!cleaned) return null;

  const gdeltMatch = cleaned.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i);
  if (gdeltMatch) {
    const [, y, m, d, hh, mm, ss] = gdeltMatch;
    const dt = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`);
    if (Number.isFinite(dt.getTime()) && dt.getUTCFullYear() >= 1990) {
      return dt.toISOString();
    }
    return null;
  }

  const parsed = new Date(cleaned);
  if (Number.isFinite(parsed.getTime()) && parsed.getUTCFullYear() >= 1990) {
    return parsed.toISOString();
  }
  return null;
}

function buildProvenanceFields(rawDate, sourceTierInput, defaultTier = "T2", nowMs = Date.now()) {
  const publishedAtUtc = parseDateToIso(rawDate);
  const hasValidDate = Boolean(publishedAtUtc);
  const ingestedAtUtc = new Date(nowMs).toISOString();
  const ageMinutes = hasValidDate ? computeAgeMinutes(publishedAtUtc, nowMs) : null;
  const freshness = getFreshnessTag(ageMinutes);
  const sourceTier = normalizeSourceTier(sourceTierInput, defaultTier);

  return {
    sourceTier,
    hasValidDate,
    publishedAtUtc,
    published_at: publishedAtUtc,
    publishedAtKsa: hasValidDate ? formatKsaDateTime(publishedAtUtc) : "",
    publishedTimeKsaShort: hasValidDate ? formatKsaShortTime(publishedAtUtc) : "",
    ingestedAtUtc,
    ingestedAtKsa: formatKsaDateTime(ingestedAtUtc),
    ageMinutes,
    freshness
  };
}

export function parseRssXml(xml, feedMeta, { nowMs = Date.now() } = {}) {
  if (!xml || typeof xml !== "string") return [];
  const items = [];
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi) || [];
  const defaultTier = feedMeta?.id === "gdelt-global" ? "T3" : "T2";

  for (const block of blocks) {
    const title = cleanText(extractTag(block, ["title"]), 240);
    const url = extractLink(block);
    if (!title || !url || !/^https?:\/\//i.test(url)) continue;

    const rawDesc = extractTag(block, ["description", "summary", "media:description"]);
    const snippet = cleanText(rawDesc, MAX_SNIPPET_LENGTH);
    const rawDate = extractTag(block, ["pubDate", "isoDate", "published", "updated", "dc:date"]);
    const provenance = buildProvenanceFields(
      rawDate,
      feedMeta?.sourceTier || feedMeta?.source_tier,
      defaultTier,
      nowMs
    );

    items.push({
      source_id: feedMeta.id,
      source_ar: feedMeta.name_ar,
      source_en: feedMeta.name_en,
      region_bias: feedMeta.region_bias,
      lang: feedMeta.lang,
      is_analysis: Boolean(feedMeta.is_analysis),
      default_lens: feedMeta.default_lens || "geopolitics",
      title,
      snippet,
      url,
      ...provenance
    });
  }
  return items;
}

export async function fetchRssFeed(feed, { userAgent, timeoutMs = 10000, fetchImpl = fetch, nowMs } = {}) {
  const started = Date.now();
  const sourceTier = normalizeSourceTier(feed?.sourceTier || feed?.source_tier, "T2");
  try {
    const res = await fetchImpl(feed.url, {
      headers: {
        "User-Agent": userAgent || "MarsadIntelBot/3.0",
        "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      return {
        ok: false,
        feed,
        items: [],
        health: {
          id: feed.id,
          name_ar: feed.name_ar,
          name_en: feed.name_en,
          sourceTier,
          region_bias: feed.region_bias,
          is_analysis: Boolean(feed.is_analysis),
          status: "error",
          http_status: res.status,
          items_count: 0,
          latency_ms: Date.now() - started,
          error: `HTTP ${res.status}`
        }
      };
    }
    const xml = await res.text();
    const items = parseRssXml(xml, feed, { nowMs: nowMs ?? Date.now() });
    return {
      ok: items.length > 0,
      feed,
      items,
      health: {
        id: feed.id,
        name_ar: feed.name_ar,
        name_en: feed.name_en,
        sourceTier,
        region_bias: feed.region_bias,
        is_analysis: Boolean(feed.is_analysis),
        status: items.length > 0 ? "ok" : "empty",
        http_status: res.status,
        items_count: items.length,
        latency_ms: Date.now() - started
      }
    };
  } catch (err) {
    return {
      ok: false,
      feed,
      items: [],
      health: {
        id: feed.id,
        name_ar: feed.name_ar,
        name_en: feed.name_en,
        sourceTier,
        region_bias: feed.region_bias,
        is_analysis: Boolean(feed.is_analysis),
        status: "error",
        http_status: 0,
        items_count: 0,
        latency_ms: Date.now() - started,
        error: err?.name === "TimeoutError" ? "Timeout" : (err?.message || "Fetch error")
      }
    };
  }
}

export async function fetchGdeltArticles(gdeltConfig, { userAgent, timeoutMs = 10000, fetchImpl = fetch, nowMs } = {}) {
  const started = Date.now();
  const sourceTier = normalizeSourceTier(gdeltConfig?.sourceTier || gdeltConfig?.source_tier, "T3");
  try {
    const res = await fetchImpl(gdeltConfig.url, {
      headers: {
        "User-Agent": userAgent || "MarsadIntelBot/3.0",
        "Accept": "application/json"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      return {
        ok: false,
        items: [],
        health: {
          id: gdeltConfig.id,
          name_ar: gdeltConfig.name_ar,
          name_en: gdeltConfig.name_en,
          sourceTier,
          region_bias: gdeltConfig.region_bias,
          is_analysis: false,
          status: res.status === 429 ? "rate_limited" : "error",
          http_status: res.status,
          items_count: 0,
          latency_ms: Date.now() - started,
          error: `HTTP ${res.status}`
        }
      };
    }
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return {
        ok: false,
        items: [],
        health: {
          id: gdeltConfig.id,
          name_ar: gdeltConfig.name_ar,
          name_en: gdeltConfig.name_en,
          sourceTier,
          region_bias: gdeltConfig.region_bias,
          is_analysis: false,
          status: "error",
          http_status: res.status,
          items_count: 0,
          latency_ms: Date.now() - started,
          error: "Invalid JSON"
        }
      };
    }
    const effectiveNowMs = nowMs ?? Date.now();
    const rawArticles = Array.isArray(parsed?.articles) ? parsed.articles : [];
    const items = rawArticles
      .filter((a) => a?.title && a?.url && /^https?:\/\//i.test(a.url))
      .slice(0, 30)
      .map((a) => {
        const provenance = buildProvenanceFields(
          a.seendate || a.isoDate || a.published || a.pubDate,
          gdeltConfig?.sourceTier || gdeltConfig?.source_tier,
          "T3",
          effectiveNowMs
        );
        return {
          source_id: gdeltConfig.id,
          source_ar: a.domain ? `GDELT (${a.domain})` : gdeltConfig.name_ar,
          source_en: a.domain ? `GDELT (${a.domain})` : gdeltConfig.name_en,
          region_bias: gdeltConfig.region_bias,
          lang: "en",
          is_analysis: false,
          default_lens: "geopolitics",
          title: cleanText(a.title, 240),
          snippet: cleanText(
            a.sourcecountry ? `GDELT global spike monitor — ${a.sourcecountry}` : "GDELT 2.0 global event spike",
            MAX_SNIPPET_LENGTH
          ),
          url: a.url,
          ...provenance
        };
      });

    return {
      ok: items.length > 0,
      items,
      health: {
        id: gdeltConfig.id,
        name_ar: gdeltConfig.name_ar,
        name_en: gdeltConfig.name_en,
        sourceTier,
        region_bias: gdeltConfig.region_bias,
        is_analysis: false,
        status: items.length > 0 ? "ok" : "empty",
        http_status: res.status,
        items_count: items.length,
        latency_ms: Date.now() - started
      }
    };
  } catch (err) {
    return {
      ok: false,
      items: [],
      health: {
        id: gdeltConfig.id,
        name_ar: gdeltConfig.name_ar,
        name_en: gdeltConfig.name_en,
        sourceTier,
        region_bias: gdeltConfig.region_bias,
        is_analysis: false,
        status: "error",
        http_status: 0,
        items_count: 0,
        latency_ms: Date.now() - started,
        error: err?.name === "TimeoutError" ? "Timeout" : (err?.message || "Fetch error")
      }
    };
  }
}
