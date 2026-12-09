export const MAX_SNIPPET_LENGTH = 200;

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

export function cleanText(input, maxLen = 0) {
  if (!input) return "";
  const withoutCdata = String(input).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const decoded = decodeHtmlEntities(withoutCdata);
  const stripped = decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const normalized = decodeHtmlEntities(stripped)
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
  // Atom <link rel="alternate" href="..."/> or <link href="..."/>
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

export function parseDateToIso(rawDate) {
  if (!rawDate) return new Date().toISOString();
  const cleaned = cleanText(rawDate);
  // GDELT compact format: 20261209T093000Z
  const gdeltMatch = cleaned.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i);
  if (gdeltMatch) {
    const [, y, m, d, hh, mm, ss] = gdeltMatch;
    const dt = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  const parsed = new Date(cleaned);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString();
  }
  return new Date().toISOString();
}

export function parseRssXml(xml, feedMeta) {
  if (!xml || typeof xml !== "string") return [];
  const items = [];
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi) || [];

  for (const block of blocks) {
    const title = cleanText(extractTag(block, ["title"]), 240);
    const url = extractLink(block);
    if (!title || !url || !/^https?:\/\//i.test(url)) continue;

    const rawDesc = extractTag(block, ["description", "summary", "media:description"]);
    const snippet = cleanText(rawDesc, MAX_SNIPPET_LENGTH);
    const rawDate = extractTag(block, ["pubDate", "published", "updated", "dc:date"]);
    const published_at = parseDateToIso(rawDate);

    items.push({
      source_id: feedMeta.id,
      source_ar: feedMeta.name_ar,
      source_en: feedMeta.name_en,
      region_bias: feedMeta.region_bias,
      lang: feedMeta.lang,
      default_lens: feedMeta.default_lens || "geopolitics",
      title,
      snippet,
      url,
      published_at
    });
  }
  return items;
}

export async function fetchRssFeed(feed, { userAgent, timeoutMs = 10000, fetchImpl = fetch } = {}) {
  const started = Date.now();
  try {
    const res = await fetchImpl(feed.url, {
      headers: {
        "User-Agent": userAgent || "MarsadIntelBot/1.0",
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
          region_bias: feed.region_bias,
          status: "error",
          http_status: res.status,
          items_count: 0,
          latency_ms: Date.now() - started,
          error: `HTTP ${res.status}`
        }
      };
    }
    const xml = await res.text();
    const items = parseRssXml(xml, feed);
    return {
      ok: items.length > 0,
      feed,
      items,
      health: {
        id: feed.id,
        name_ar: feed.name_ar,
        name_en: feed.name_en,
        region_bias: feed.region_bias,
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
        region_bias: feed.region_bias,
        status: "error",
        http_status: 0,
        items_count: 0,
        latency_ms: Date.now() - started,
        error: err?.name === "TimeoutError" ? "Timeout" : (err?.message || "Fetch error")
      }
    };
  }
}

export async function fetchGdeltArticles(gdeltConfig, { userAgent, timeoutMs = 10000, fetchImpl = fetch } = {}) {
  const started = Date.now();
  try {
    const res = await fetchImpl(gdeltConfig.url, {
      headers: {
        "User-Agent": userAgent || "MarsadIntelBot/1.0",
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
          region_bias: gdeltConfig.region_bias,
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
          region_bias: gdeltConfig.region_bias,
          status: "error",
          http_status: res.status,
          items_count: 0,
          latency_ms: Date.now() - started,
          error: "Invalid JSON"
        }
      };
    }
    const rawArticles = Array.isArray(parsed?.articles) ? parsed.articles : [];
    const items = rawArticles
      .filter((a) => a?.title && a?.url && /^https?:\/\//i.test(a.url))
      .slice(0, 30)
      .map((a) => ({
        source_id: gdeltConfig.id,
        source_ar: a.domain ? `GDELT (${a.domain})` : gdeltConfig.name_ar,
        source_en: a.domain ? `GDELT (${a.domain})` : gdeltConfig.name_en,
        region_bias: gdeltConfig.region_bias,
        lang: "en",
        default_lens: "geopolitics",
        title: cleanText(a.title, 240),
        snippet: cleanText(
          a.sourcecountry ? `GDELT global spike monitor — ${a.sourcecountry}` : "GDELT 2.0 global event spike",
          MAX_SNIPPET_LENGTH
        ),
        url: a.url,
        published_at: parseDateToIso(a.seendate)
      }));

    return {
      ok: items.length > 0,
      items,
      health: {
        id: gdeltConfig.id,
        name_ar: gdeltConfig.name_ar,
        name_en: gdeltConfig.name_en,
        region_bias: gdeltConfig.region_bias,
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
        region_bias: gdeltConfig.region_bias,
        status: "error",
        http_status: 0,
        items_count: 0,
        latency_ms: Date.now() - started,
        error: err?.name === "TimeoutError" ? "Timeout" : (err?.message || "Fetch error")
      }
    };
  }
}
