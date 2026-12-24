/**
 * danggeun-meta-proxy — Cloudflare Worker (무료 플랜)
 * ------------------------------------------------------------------
 * 당근 상품 링크(`https://www.daangn.com/kr/buy-sell/<slug>-<id>/`)의
 * HTML에서 상품명·판매자 지역·가격을 읽어 JSON으로 돌려주는 아주 작은 프록시.
 *
 * - bupumfinder / Vultr 서버와는 완전히 분리된 별도 Cloudflare 환경에서 실행된다.
 * - 정적 GitHub Pages(`https://junghan1121.github.io`)는 당근 페이지를 직접 fetch할 수
 *   없어(CORS·403) 이 Worker가 대신 읽는다.
 *
 * 엔드포인트
 *   GET /?url=<당근 상품 URL>   → { ok:true, title, region, rawRegion, regionParts, price, image, ... }
 *   GET /health                 → { ok:true, service:"danggeun-meta-proxy" }
 *
 * 보안 / 제한
 *   - `?url=` 은 https://www.daangn.com 또는 https://daangn.com 의
 *     /kr/buy-sell/... , /buy-sell/... , /kr/articles/... , /articles/... 경로만 허용 (SSRF 방지).
 *   - CORS 는 https://junghan1121.github.io 에만 허용.
 *   - 실패는 숨기지 않고 { ok:false, error, upstreamStatus? } 로 정직하게 돌려준다.
 */

const ALLOWED_ORIGIN = "https://junghan1121.github.io";
const ALLOWED_HOSTS = ["www.daangn.com", "daangn.com"];
const TARGET_PATH_RE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:buy-sell|articles)\/[^/]+\/?$/i;
const UPSTREAM_TIMEOUT_MS = 10000;
const CACHE_SECONDS = 300;

const UPSTREAM_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "ko-KR,ko;q=0.9,en;q=0.8",
  "cache-control": "no-cache"
};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ ok: false, error: "method_not_allowed" }, 405, cors);
    }

    if (url.pathname === "/health") {
      return jsonResponse(
        { ok: true, service: "danggeun-meta-proxy", time: new Date().toISOString() },
        200,
        { ...cors, "Cache-Control": "no-store" }
      );
    }

    const raw = url.searchParams.get("url");
    if (!raw) {
      return jsonResponse(
        { ok: false, error: "missing_url", message: "?url= 파라미터가 필요해요." },
        400,
        { ...cors, "Cache-Control": "no-store" }
      );
    }

    const checked = validateTarget(raw);
    if (!checked.ok) {
      return jsonResponse(
        { ok: false, error: checked.error, message: checked.message },
        400,
        { ...cors, "Cache-Control": "no-store" }
      );
    }

    let upstream;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
      try {
        upstream = await fetch(checked.url, {
          method: "GET",
          headers: UPSTREAM_HEADERS,
          redirect: "follow",
          signal: controller.signal,
          cf: { cacheEverything: true, cacheTtl: CACHE_SECONDS }
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      const aborted = err && (err.name === "AbortError" || err.name === "TimeoutError");
      return jsonResponse(
        {
          ok: false,
          error: aborted ? "upstream_timeout" : "upstream_fetch_failed",
          message: aborted
            ? "당근 응답이 시간 안에 오지 않았어요."
            : "당근 페이지를 불러오지 못했어요."
        },
        aborted ? 504 : 502,
        { ...cors, "Cache-Control": "no-store" }
      );
    }

    // 리다이렉트가 당근 밖으로 나갔다면 따르지 않고 차단한다.
    let finalHost = "";
    try {
      finalHost = new URL(upstream.url).hostname.toLowerCase();
    } catch (_) {}
    if (finalHost && finalHost !== "daangn.com" && !finalHost.endsWith(".daangn.com")) {
      return jsonResponse(
        { ok: false, error: "upstream_redirect_blocked", message: "당근 밖의 주소로 이동되어 차단했어요." },
        502,
        { ...cors, "Cache-Control": "no-store" }
      );
    }

    const status = upstream.status;
    if (status === 404 || status === 410) {
      return jsonResponse(
        { ok: false, error: "not_found", upstreamStatus: status, message: "삭제되었거나 없는 매물이에요." },
        404,
        { ...cors, "Cache-Control": "no-store" }
      );
    }
    if (status === 403 || status === 429 || status === 503) {
      return jsonResponse(
        {
          ok: false,
          error: "upstream_blocked",
          upstreamStatus: status,
          message: "당근이 이 요청을 차단했어요. (봇 차단/요청 제한)"
        },
        502,
        { ...cors, "Cache-Control": "no-store" }
      );
    }
    if (!upstream.ok) {
      return jsonResponse(
        { ok: false, error: "upstream_http_" + status, upstreamStatus: status, message: "당근 페이지를 불러오지 못했어요." },
        502,
        { ...cors, "Cache-Control": "no-store" }
      );
    }

    let html = "";
    try {
      html = await upstream.text();
    } catch (_) {
      return jsonResponse(
        { ok: false, error: "upstream_read_failed", message: "당근 응답을 읽지 못했어요." },
        502,
        { ...cors, "Cache-Control": "no-store" }
      );
    }

    const data = extractMeta(html);
    if (!data.title && !data.region) {
      return jsonResponse(
        {
          ok: false,
          error: "parse_failed",
          upstreamStatus: status,
          message: "매물 정보를 찾지 못했어요. (차단 페이지이거나 형식이 바뀌었을 수 있어요)"
        },
        502,
        { ...cors, "Cache-Control": "no-store" }
      );
    }

    return jsonResponse(
      { ok: true, ...data, source: checked.url, fetchedAt: new Date().toISOString() },
      200,
      { ...cors, "Cache-Control": `public, max-age=${CACHE_SECONDS}` }
    );
  }
};

/* ------------------------------------------------------------------ */
/* 요청 검증 (SSRF 방지)                                                */
/* ------------------------------------------------------------------ */
function validateTarget(raw) {
  const cleaned = String(raw || "").trim().replace(/^javascript:/i, "");
  if (!cleaned) return { ok: false, error: "invalid_url", message: "주소가 비어 있어요." };

  let u;
  try {
    u = new URL(cleaned);
  } catch (_) {
    return { ok: false, error: "invalid_url", message: "올바른 URL이 아니에요." };
  }
  if (u.protocol !== "https:") {
    return { ok: false, error: "invalid_protocol", message: "https 주소만 허용돼요." };
  }
  if (u.username || u.password || u.port) {
    return { ok: false, error: "invalid_url", message: "허용되지 않는 주소 형식이에요." };
  }
  const host = u.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.includes(host)) {
    return { ok: false, error: "invalid_host", message: "당근(daangn.com) 상품 주소만 허용돼요." };
  }
  if (!TARGET_PATH_RE.test(u.pathname)) {
    return { ok: false, error: "invalid_path", message: "당근 상품(/kr/buy-sell/...) 주소만 허용돼요." };
  }
  // 쿼리·해시는 버리고 정규화한 주소로만 요청한다.
  const canonicalPath = u.pathname.replace(/\/{2,}/g, "/");
  return { ok: true, url: `https://www.daangn.com${canonicalPath}` };
}

/* ------------------------------------------------------------------ */
/* 응답 헬퍼                                                            */
/* ------------------------------------------------------------------ */
function corsHeaders(origin) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (!origin || origin === ALLOWED_ORIGIN) {
    headers["Access-Control-Allow-Origin"] = ALLOWED_ORIGIN;
  }
  return headers;
}

function jsonResponse(body, status, extraHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...(extraHeaders || {})
    }
  });
}

/* ------------------------------------------------------------------ */
/* HTML → { title, region, rawRegion, regionParts, price, ... }        */
/* ------------------------------------------------------------------ */
function extractMeta(html) {
  const product = extractRemixProduct(html) || extractProductByRegex(html);

  let title = product && typeof product.title === "string" ? cleanText(product.title) : "";
  let price = product && product.price != null ? formatPrice(product.price) : "";
  let regionInfo = product && product.region ? normalizeRegion(product.region) : null;
  const articleId = product && product.dbId ? String(product.dbId) : extractArticleIdFromUrl(product);
  const category = product && product.category && product.category.name ? cleanText(product.category.name) : "";
  const status = product && product.status ? String(product.status) : "";

  // 폴백 1: og:title / twitter:title  ("제목 | 12,345원 | 당근 중고거래")
  if (!title) {
    const og = metaContent(html, "og:title") || metaContent(html, "twitter:title");
    if (og) {
      const stripped = og
        .replace(/\s*\|\s*[^|]+원\s*\|\s*당근[^|]*$/, "")
        .replace(/\s*\|\s*당근[^|]*$/, "")
        .trim();
      if (stripped) title = cleanText(stripped);
      if (!price) {
        const pm = og.match(/\|\s*([0-9,]+원)\s*\|/);
        if (pm) price = pm[1].trim();
      }
    }
  }
  if (!title) {
    const desc = metaContent(html, "karrot:embed_view_type:description");
    if (desc) title = cleanText(desc);
  }
  if (!price) {
    const t = metaContent(html, "karrot:embed_view_type:title");
    if (t && /원$/.test(t.trim())) price = t.trim();
  }

  // 폴백 2: 본문의 region JSON 정규식
  if (!regionInfo) regionInfo = regionByRegex(html);

  // 결과 조립
  const out = {
    title,
    region: regionInfo ? regionInfo.display : "",
    rawRegion: regionInfo ? regionInfo.raw : "",
    regionParts: regionInfo
      ? { sido: regionInfo.sido, sgg: regionInfo.sgg, emd: regionInfo.emd }
      : { sido: "", sgg: "", emd: "" },
    price,
    image: pickImageUrl(product, html)
  };
  if (articleId) out.articleId = articleId;
  if (category) out.category = category;
  if (status) out.status = status;
  return out;
}

/** 대표 상품 사진 1장 — product.images[0] → og:image → twitter:image 순. 비었거나 https가 아니면 null. */
function pickImageUrl(product, html) {
  const candidates = [];
  if (product && Array.isArray(product.images)) {
    for (const v of product.images) candidates.push(v);
  }
  candidates.push(metaContent(html, "og:image"), metaContent(html, "twitter:image"));
  for (const c of candidates) {
    const normalized = normalizeImageUrl(c);
    if (normalized) return normalized;
  }
  return null;
}

function normalizeImageUrl(raw) {
  let s = String(raw == null ? "" : raw).trim();
  if (!s) return null;
  if (s.startsWith("//")) s = "https:" + s;
  let u;
  try {
    u = new URL(s);
  } catch (_) {
    return null;
  }
  if (u.protocol !== "https:" || !u.hostname) return null;
  // 당근 이미지 CDN은 `s=1440x1440` 같은 크기 파라미터를 지원한다.
  // 모바일 요약 카드 썸네일(72px)에 맞게 320x320으로 줄여 트래픽을 아낀다.
  const host = u.hostname.toLowerCase();
  if (
    /(?:karroter\.net|krrt\.io|daangn\.com)$/.test(host) &&
    /^\d+x\d+$/.test(u.searchParams.get("s") || "")
  ) {
    u.searchParams.set("s", "320x320");
  }
  return u.href;
}

function extractArticleIdFromUrl(product) {
  const id = product && product.id ? String(product.id) : "";
  const m = id.match(/-([a-z0-9]{8,16})\/?$/i);
  return m ? m[1] : "";
}

/** window.__remixContext = {...}; 안의 loaderData 에서 product 객체를 찾는다. */
function extractRemixProduct(html) {
  const marker = "window.__remixContext = ";
  const i = html.indexOf(marker);
  if (i < 0) return null;
  const start = i + marker.length;
  const end = html.indexOf(";</script>", start);
  if (end < 0) return null;
  let ctx;
  try {
    ctx = JSON.parse(html.slice(start, end));
  } catch (_) {
    return null;
  }
  const loaderData = ctx && ctx.state && ctx.state.loaderData;
  if (!loaderData) return null;
  const stack = [loaderData];
  let guard = 0;
  while (stack.length && guard++ < 5000) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const v of node) stack.push(v);
      continue;
    }
    if (node.product && typeof node.product === "object" && (node.product.region || node.product.title)) {
      return node.product;
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === "object") stack.push(v);
    }
  }
  return null;
}

function extractProductByRegex(html) {
  const tm = html.match(/"product":\{"id":"((?:[^"\\]|\\.)*)","dbId":"((?:[^"\\]|\\.)*)","adultContent":(?:true|false),"title":"((?:[^"\\]|\\.)*)"/);
  if (!tm) return null;
  return {
    id: jsonUnescape(tm[1]),
    dbId: jsonUnescape(tm[2]),
    title: jsonUnescape(tm[3]),
    region: null
  };
}

function regionByRegex(html) {
  const m = html.match(
    /"region":\{"dbId":"(\d+)","name":"((?:[^"\\]|\\.)*)","name1":"((?:[^"\\]|\\.)*)","name2":"((?:[^"\\]|\\.)*)","name3":"((?:[^"\\]|\\.)*)"/
  );
  if (!m) return null;
  return normalizeRegion({
    name: jsonUnescape(m[2]),
    name1: jsonUnescape(m[3]),
    name2: jsonUnescape(m[4]),
    name3: jsonUnescape(m[5])
  });
}

function normalizeRegion(r) {
  if (!r || typeof r !== "object") return null;
  const sido = cleanText(r.name1 || "");
  const sgg = cleanText(r.name2 || "");
  const emd = cleanText(r.name3 || r.name || "");
  const raw = cleanText(r.name || emd || "");
  const parts = [];
  for (const p of [sido, sgg, emd]) {
    if (p && parts[parts.length - 1] !== p) parts.push(p);
  }
  if (!parts.length) return null;
  return { sido, sgg, emd, raw, display: parts.join(" ") };
}

function formatPrice(v) {
  const n = Number(String(v).replace(/[^0-9.]/g, ""));
  if (!isFinite(n)) return "";
  if (n <= 0) return "나눔";
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "원";
}

function metaContent(html, prop) {
  const esc = prop.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `<meta[^>]+(?:property|name)=["']${esc}["'][^>]*content=["']([^"']*)["']`,
    "i"
  );
  const m = html.match(re);
  if (m) return decodeHtmlEntities(m[1]);
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${esc}["']`,
    "i"
  );
  const m2 = html.match(re2);
  return m2 ? decodeHtmlEntities(m2[1]) : "";
}

function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function jsonUnescape(s) {
  try {
    return JSON.parse('"' + String(s) + '"');
  } catch (_) {
    return String(s);
  }
}

function cleanText(s) {
  return decodeHtmlEntities(String(s || ""))
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
