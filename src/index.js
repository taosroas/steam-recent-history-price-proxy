const ITAD_BASE = "https://api.isthereanydeal.com";
const STEAM_SHOP_ID = 61;
const HISTORY_SINCE = "2012-01-01T00:00:00Z";
const DEFAULT_CACHE_TTL_SECONDS = 21600; // 6 hours
const SALE_GAP_SPLIT_MS = 21 * 24 * 60 * 60 * 1000;

function parseAmount(priceObj) {
  if (priceObj == null) return null;
  if (typeof priceObj === "number" && Number.isFinite(priceObj)) {
    return priceObj;
  }
  if (typeof priceObj === "object") {
    if (typeof priceObj.amount === "number" && Number.isFinite(priceObj.amount)) {
      return priceObj.amount;
    }
    if (typeof priceObj.amountInt === "number" && Number.isFinite(priceObj.amountInt)) {
      return priceObj.amountInt / 100;
    }
  }
  return null;
}

function formatDate(isoString) {
  if (typeof isoString !== "string") return "未知日期";
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return "未知日期";
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

export function normalizeHistoryEntry(entry) {
  if (!entry || typeof entry !== "object") return null;

  const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : null;
  const tsMs = timestamp ? Date.parse(timestamp) : NaN;
  if (!timestamp || !Number.isFinite(tsMs)) return null;

  const source = entry.deal && typeof entry.deal === "object" ? entry.deal : entry;
  const price = parseAmount(source.price);
  if (price === null) return null;

  const regular = parseAmount(source.regular);
  const currency =
    (source.price && typeof source.price.currency === "string" && source.price.currency.toUpperCase()) ||
    (source.regular && typeof source.regular.currency === "string" && source.regular.currency.toUpperCase()) ||
    "USD";

  let cut = typeof source.cut === "number" && Number.isFinite(source.cut) ? Math.round(source.cut) : null;
  if (cut === null) {
    if (regular !== null && regular > 0 && price < regular) {
      cut = Math.round(((regular - price) / regular) * 100);
    } else {
      cut = 0;
    }
  }

  const shopId = entry.shop && typeof entry.shop.id === "number" ? entry.shop.id : null;

  return {
    timestamp,
    tsMs,
    shopId,
    price,
    regular,
    currency,
    cut
  };
}

export function extractRecentSales(rawHistory, limit = 3, steamShopId = STEAM_SHOP_ID) {
  if (!Array.isArray(rawHistory) || limit <= 0) return [];

  const normalized = rawHistory
    .map(normalizeHistoryEntry)
    .filter((item) => item !== null && (item.shopId === null || item.shopId === steamShopId))
    .sort((a, b) => a.tsMs - b.tsMs);

  if (normalized.length === 0) return [];

  const events = [];
  let currentEvent = null;
  let lastSaleEntryTs = null;

  for (const entry of normalized) {
    if (entry.cut > 0) {
      const shouldStartNew =
        !currentEvent ||
        (lastSaleEntryTs !== null && entry.tsMs - lastSaleEntryTs > SALE_GAP_SPLIT_MS);

      if (shouldStartNew) {
        currentEvent = {
          startTimestamp: entry.timestamp,
          startTsMs: entry.tsMs,
          price: entry.price,
          regular: entry.regular,
          currency: entry.currency,
          cut: entry.cut,
          lastTsMs: entry.tsMs
        };
        events.push(currentEvent);
      } else {
        currentEvent.lastTsMs = entry.tsMs;
        if (
          entry.price < currentEvent.price ||
          (entry.price === currentEvent.price && entry.cut > currentEvent.cut)
        ) {
          currentEvent.price = entry.price;
          currentEvent.regular = entry.regular;
          currentEvent.currency = entry.currency;
          currentEvent.cut = entry.cut;
        }
      }
      lastSaleEntryTs = entry.tsMs;
    } else {
      currentEvent = null;
      lastSaleEntryTs = null;
    }
  }

  if (events.length === 0) return [];

  const latestEntry = normalized[normalized.length - 1];
  const isLatestActive = latestEntry.cut > 0;

  return events
    .slice()
    .sort((a, b) => b.startTsMs - a.startTsMs)
    .slice(0, limit)
    .map((ev, index) => ({
      timestamp: ev.startTimestamp,
      dateLabel: formatDate(ev.startTimestamp),
      price: ev.price,
      regular: ev.regular,
      currency: ev.currency,
      cut: ev.cut,
      isCurrent: index === 0 && isLatestActive
    }));
}

export function extractHistoricalLow(storelowResponse, rawHistory, steamShopId = STEAM_SHOP_ID) {
  if (Array.isArray(storelowResponse) && storelowResponse.length > 0) {
    const firstItem = storelowResponse[0];
    const lows = firstItem && Array.isArray(firstItem.lows) ? firstItem.lows : [];
    if (lows.length > 0) {
      const steamLow = lows.find((l) => l && l.shop && l.shop.id === steamShopId) || lows[0];
      const price = parseAmount(steamLow && steamLow.price);
      if (price !== null) {
        const regular = parseAmount(steamLow.regular);
        const currency =
          (steamLow.price && steamLow.price.currency && steamLow.price.currency.toUpperCase()) ||
          (steamLow.regular && steamLow.regular.currency && steamLow.regular.currency.toUpperCase()) ||
          "USD";
        const timestamp = typeof steamLow.timestamp === "string" ? steamLow.timestamp : null;
        let cut =
          typeof steamLow.cut === "number" && Number.isFinite(steamLow.cut)
            ? Math.round(steamLow.cut)
            : 0;
        if (cut === 0 && regular && regular > 0 && price < regular) {
          cut = Math.round(((regular - price) / regular) * 100);
        }
        return {
          timestamp,
          dateLabel: formatDate(timestamp),
          price,
          regular,
          currency,
          cut
        };
      }
    }
  }

  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return null;

  const normalized = rawHistory
    .map(normalizeHistoryEntry)
    .filter((item) => item !== null && (item.shopId === null || item.shopId === steamShopId));

  if (normalized.length === 0) return null;

  const discounted = normalized.filter((e) => e.cut > 0);
  const pool = discounted.length > 0 ? discounted : normalized;

  let best = pool[0];
  for (let i = 1; i < pool.length; i++) {
    const candidate = pool[i];
    if (
      candidate.price < best.price ||
      (candidate.price === best.price && candidate.tsMs > best.tsMs)
    ) {
      best = candidate;
    }
  }

  return {
    timestamp: best.timestamp,
    dateLabel: formatDate(best.timestamp),
    price: best.price,
    regular: best.regular,
    currency: best.currency,
    cut: best.cut
  };
}

function getCorsHeaders(request, env) {
  const allowed = (env && env.ALLOWED_ORIGINS ? String(env.ALLOWED_ORIGINS) : "*").trim();
  let allowOrigin = "*";
  if (allowed !== "*") {
    const requestOrigin = request.headers.get("Origin") || "";
    const list = allowed.split(",").map((s) => s.trim()).filter(Boolean);
    allowOrigin = list.includes(requestOrigin) ? requestOrigin : list[0] || "*";
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400"
  };
}

function jsonResponse(body, status, request, env, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...getCorsHeaders(request, env),
      ...extraHeaders
    }
  });
}

function parseCacheTtl(env) {
  const raw = env && env.CACHE_TTL_SECONDS ? Number(env.CACHE_TTL_SECONDS) : DEFAULT_CACHE_TTL_SECONDS;
  if (!Number.isFinite(raw) || raw < 60) return DEFAULT_CACHE_TTL_SECONDS;
  return Math.min(Math.floor(raw), 86400);
}

async function fetchJson(url, options, fetchImpl) {
  const resp = await fetchImpl(url, options);
  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (_) {
    json = null;
  }
  return { ok: resp.ok, status: resp.status, json };
}

function mapUpstreamStatus(status) {
  if (status === 401 || status === 403) {
    return {
      status: 502,
      body: {
        ok: false,
        code: "UPSTREAM_AUTH_ERROR",
        message: "代理伺服器持有的 ITAD API Key 無效或已失效。"
      }
    };
  }
  if (status === 429) {
    return {
      status: 429,
      body: {
        ok: false,
        code: "RATE_LIMITED",
        message: "上游 IsThereAnyDeal API 請求過於頻繁（429），請稍後再試。"
      }
    };
  }
  return {
    status: 502,
    body: {
      ok: false,
      code: "UPSTREAM_ERROR",
      message: `上游 IsThereAnyDeal 回應錯誤（HTTP ${status}）。`
    }
  };
}

function hasAnyData(storelowRes, historyRes) {
  const hasLow =
    storelowRes.ok &&
    Array.isArray(storelowRes.json) &&
    storelowRes.json[0] &&
    Array.isArray(storelowRes.json[0].lows) &&
    storelowRes.json[0].lows.length > 0;
  const hasHistory =
    historyRes.ok &&
    Array.isArray(historyRes.json) &&
    historyRes.json.length > 0;
  return hasLow || hasHistory;
}

async function lookupGame(apiKey, { appId, editionTitle, isBundle }, fetchImpl) {
  if (isBundle && editionTitle) {
    const titleUrl = `${ITAD_BASE}/games/lookup/v1?key=${encodeURIComponent(apiKey)}&title=${encodeURIComponent(editionTitle)}`;
    const titleRes = await fetchJson(titleUrl, undefined, fetchImpl);
    if (!titleRes.ok) {
      return { error: mapUpstreamStatus(titleRes.status) };
    }
    if (titleRes.json && titleRes.json.found && titleRes.json.game && titleRes.json.game.id) {
      return {
        game: titleRes.json.game,
        matchedType: "bundle"
      };
    }
  }

  const appUrl = `${ITAD_BASE}/games/lookup/v1?key=${encodeURIComponent(apiKey)}&appid=${encodeURIComponent(appId)}`;
  const appRes = await fetchJson(appUrl, undefined, fetchImpl);
  if (!appRes.ok) {
    return { error: mapUpstreamStatus(appRes.status) };
  }
  if (!appRes.json || !appRes.json.found || !appRes.json.game || !appRes.json.game.id) {
    return {
      error: {
        status: 404,
        body: {
          ok: false,
          code: "NOT_FOUND",
          message: "在 IsThereAnyDeal 找不到此遊戲的價格紀錄。"
        }
      }
    };
  }

  return {
    game: appRes.json.game,
    matchedType: isBundle ? "base_fallback" : "app"
  };
}

async function fetchLowAndHistory(apiKey, gameId, country, fetchImpl) {
  const storelowUrl = `${ITAD_BASE}/games/storelow/v2?key=${encodeURIComponent(apiKey)}&country=${encodeURIComponent(country)}&shops=${STEAM_SHOP_ID}`;
  const historyUrl = `${ITAD_BASE}/games/history/v2?key=${encodeURIComponent(apiKey)}&id=${encodeURIComponent(gameId)}&country=${encodeURIComponent(country)}&shops=${STEAM_SHOP_ID}&since=${encodeURIComponent(HISTORY_SINCE)}`;

  const [storelowRes, historyRes] = await Promise.all([
    fetchJson(
      storelowUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([gameId])
      },
      fetchImpl
    ),
    fetchJson(historyUrl, undefined, fetchImpl)
  ]);

  return { storelowRes, historyRes };
}

function getEdgeCache(env) {
  if (env && env.__TEST_CACHE) return env.__TEST_CACHE;
  if (typeof caches !== "undefined" && caches && caches.default) {
    return caches.default;
  }
  return null;
}

export async function handleRequest(request, env = {}, ctx = null, deps = {}) {
  const fetchImpl = deps.fetch || fetch;
  const url = new URL(request.url);
  const path = url.pathname;
  const cacheTtlSeconds = parseCacheTtl(env);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: getCorsHeaders(request, env)
    });
  }

  if (request.method !== "GET") {
    return jsonResponse(
      { ok: false, code: "METHOD_NOT_ALLOWED", message: "僅支援 GET 與 OPTIONS 請求。" },
      405,
      request,
      env
    );
  }

  if (path === "/health") {
    return jsonResponse(
      {
        ok: true,
        service: "steam-recent-history-price-proxy",
        configured: Boolean(env && env.ITAD_API_KEY),
        cacheTtlSeconds
      },
      200,
      request,
      env,
      { "Cache-Control": "no-store" }
    );
  }

  if (path !== "/api/price") {
    return jsonResponse(
      { ok: false, code: "NOT_FOUND", message: "找不到對應的 API 路徑。" },
      404,
      request,
      env
    );
  }

  const appId = (url.searchParams.get("appId") || "").trim();
  if (!/^\d{1,10}$/.test(appId)) {
    return jsonResponse(
      { ok: false, code: "INVALID_APP_ID", message: "appId 必須為有效的純數字 Steam AppID。" },
      400,
      request,
      env
    );
  }

  const rawCountry = url.searchParams.get("country");
  const country = rawCountry === null || rawCountry.trim() === "" ? "US" : rawCountry.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    return jsonResponse(
      { ok: false, code: "INVALID_COUNTRY", message: "country 必須為 2 碼 ISO 國別代碼（例如 US、TW）。" },
      400,
      request,
      env
    );
  }

  const isBundle = url.searchParams.get("isBundle") === "1";
  const editionTitle = (url.searchParams.get("title") || "").trim().slice(0, 120);
  const rawDetectedCurrency = (url.searchParams.get("detectedCurrency") || "").trim().toUpperCase();
  const detectedCurrency = /^[A-Z]{3}$/.test(rawDetectedCurrency)
    ? rawDetectedCurrency
    : country === "US"
      ? "USD"
      : "USD";

  const apiKey = env && typeof env.ITAD_API_KEY === "string" ? env.ITAD_API_KEY.trim() : "";
  if (!apiKey) {
    return jsonResponse(
      {
        ok: false,
        code: "PROXY_NOT_CONFIGURED",
        message: "代理伺服器尚未設定 ITAD_API_KEY Secret。"
      },
      503,
      request,
      env,
      { "Cache-Control": "no-store" }
    );
  }

  // Deterministic normalized cache key ignoring arbitrary extra query parameters
  const cacheUrl = new URL("https://cache.steam-recent-history-price.internal/api/price");
  cacheUrl.searchParams.set("appId", appId);
  cacheUrl.searchParams.set("country", country);
  cacheUrl.searchParams.set("isBundle", isBundle ? "1" : "0");
  if (isBundle && editionTitle) {
    cacheUrl.searchParams.set("title", editionTitle);
  }
  const cacheKeyRequest = new Request(cacheUrl.toString(), { method: "GET" });
  const cache = getEdgeCache(env);

  if (cache) {
    try {
      const cachedResp = await cache.match(cacheKeyRequest);
      if (cachedResp) {
        const clonedHeaders = new Headers(cachedResp.headers);
        const cors = getCorsHeaders(request, env);
        for (const [k, v] of Object.entries(cors)) {
          clonedHeaders.set(k, v);
        }
        clonedHeaders.set("X-Cache", "HIT");
        console.log(JSON.stringify({ event: "price_lookup", appId, country, cache: "HIT" }));
        return new Response(cachedResp.body, {
          status: cachedResp.status,
          headers: clonedHeaders
        });
      }
    } catch (err) {
      console.error(JSON.stringify({
        event: "cache_match_error",
        error: err instanceof Error ? err.message : String(err)
      }));
    }
  }

  try {
    const lookup = await lookupGame(apiKey, { appId, editionTitle, isBundle }, fetchImpl);
    if (lookup.error) {
      return jsonResponse(lookup.error.body, lookup.error.status, request, env);
    }

    const game = lookup.game;
    let usedCountry = country;
    let fallbackFromCountry = null;

    let { storelowRes, historyRes } = await fetchLowAndHistory(apiKey, game.id, usedCountry, fetchImpl);

    for (const res of [storelowRes, historyRes]) {
      if (!res.ok && (res.status === 401 || res.status === 403 || res.status === 429)) {
        const mapped = mapUpstreamStatus(res.status);
        return jsonResponse(mapped.body, mapped.status, request, env);
      }
    }

    const bothFailedBadReq =
      !storelowRes.ok && !historyRes.ok && (storelowRes.status === 400 || historyRes.status === 400);
    if (usedCountry !== "US" && (bothFailedBadReq || !hasAnyData(storelowRes, historyRes))) {
      const usAttempt = await fetchLowAndHistory(apiKey, game.id, "US", fetchImpl);
      for (const res of [usAttempt.storelowRes, usAttempt.historyRes]) {
        if (!res.ok && (res.status === 401 || res.status === 403 || res.status === 429)) {
          const mapped = mapUpstreamStatus(res.status);
          return jsonResponse(mapped.body, mapped.status, request, env);
        }
      }
      if (hasAnyData(usAttempt.storelowRes, usAttempt.historyRes)) {
        fallbackFromCountry = usedCountry;
        usedCountry = "US";
        storelowRes = usAttempt.storelowRes;
        historyRes = usAttempt.historyRes;
      }
    }

    if (!storelowRes.ok && !historyRes.ok) {
      const mapped = mapUpstreamStatus(historyRes.status || storelowRes.status);
      return jsonResponse(mapped.body, mapped.status, request, env);
    }

    const storelowData = storelowRes.ok ? storelowRes.json : null;
    const rawHistory = historyRes.ok && Array.isArray(historyRes.json) ? historyRes.json : [];

    const historicalLow = extractHistoricalLow(storelowData, rawHistory, STEAM_SHOP_ID);
    const recentSales = extractRecentSales(rawHistory, 3, STEAM_SHOP_ID);
    const resolvedCurrency =
      (historicalLow && historicalLow.currency) ||
      (recentSales[0] && recentSales[0].currency) ||
      (usedCountry === "US" ? "USD" : detectedCurrency);

    const payload = {
      ok: true,
      appId,
      matchedType: lookup.matchedType,
      game: {
        id: game.id,
        title: game.title || editionTitle || "",
        slug: game.slug || ""
      },
      detectedCurrency,
      resolvedCurrency,
      country: usedCountry,
      fallbackFromCountry,
      historicalLow,
      recentSales,
      fetchedAt: Date.now()
    };

    const response = jsonResponse(payload, 200, request, env, {
      "Cache-Control": `public, max-age=${cacheTtlSeconds}`,
      "X-Cache": "MISS"
    });

    if (cache) {
      const putPromise = cache.put(cacheKeyRequest, response.clone()).catch((err) => {
        console.error(JSON.stringify({
          event: "cache_put_error",
          error: err instanceof Error ? err.message : String(err)
        }));
      });
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(putPromise);
      } else {
        await putPromise;
      }
    }

    console.log(JSON.stringify({
      event: "price_lookup",
      appId,
      country: usedCountry,
      fallbackFromCountry,
      cache: "MISS"
    }));

    return response;
  } catch (err) {
    console.error(JSON.stringify({
      event: "price_lookup_error",
      appId,
      country,
      error: err instanceof Error ? err.message : String(err)
    }));
    return jsonResponse(
      {
        ok: false,
        code: "UPSTREAM_NETWORK_ERROR",
        message: "代理伺服器連線至 IsThereAnyDeal 發生異常。"
      },
      502,
      request,
      env
    );
  }
}

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  }
};
