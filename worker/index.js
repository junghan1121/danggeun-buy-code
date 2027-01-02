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
 *   POST /push/send             → 대리인 웹 푸시 발송 (X-Push-Secret + Web Crypto RFC 8291/8292)
 *        본문: { subscriptions:[{ endpoint, keys:{ p256dh, auth } }], payload:{ title, body, url, tag } }
 *        응답: { ok, sent, failed, expiredEndpoints }
 *        필요한 Worker Secret: PUSH_SHARED_SECRET, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
 *        (값은 Git·응답·로그 어디에도 남기지 않는다)
 *   POST /submit                → 구매자 빠른 접수 — { action:"add", item:{...} } 검증 뒤 202 { ok:true, queued:true, id, code, viewToken }
 *        를 즉시 돌려주고, Apps Script /exec 로의 전달(시트 쓰기·알림)은 ctx.waitUntil 안에서 이어 간다.
 *        (선택) Worker 변수 SYNC_ENDPOINT 로 전달 주소 덮어쓰기 — 없거나 형식이 틀리면 아래 DEFAULT_SYNC_ENDPOINT 사용
 *   POST /tg-webhook            → 텔레그램 웹훅 프록시 (v54) — X-Telegram-Bot-Api-Secret-Token 헤더(또는 ?secret=)를
 *        Worker Secret TELEGRAM_WEBHOOK_SECRET 과 상수 시간 비교해 검증하고, 텔레그램에는 즉시 200 OK 를 돌려준 뒤
 *        Apps Script /exec?tg_secret=<같은 값> 으로의 전달은 ctx.waitUntil 안에서 이어 간다.
 *        (Apps Script /exec 는 항상 302 를 돌려줘 텔레그램이 실패로 보고 재시도하던 문제를 여기서 끊는다)
 *        응답 본문·로그에 update 내용·시크릿을 남기지 않는다.
 *
 * 보안 / 제한
 *   - `?url=` 은 https://www.daangn.com 또는 https://daangn.com 의
 *     /kr/buy-sell/... , /buy-sell/... , /kr/articles/... , /articles/... 경로만 허용 (SSRF 방지).
 *   - CORS 는 https://junghan1121.github.io 에만 허용. POST /submit 은 Origin 이 이 출처가 아니면 403.
 *   - 실패는 숨기지 않고 { ok:false, error, upstreamStatus? } 로 정직하게 돌려준다.
 */

const ALLOWED_ORIGIN = "https://junghan1121.github.io";
const ALLOWED_HOSTS = ["www.daangn.com", "daangn.com"];
const TARGET_PATH_RE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:buy-sell|articles)\/[^/]+\/?$/i;
const UPSTREAM_TIMEOUT_MS = 10000;
const CACHE_SECONDS = 300;

/* POST /submit — 구매자 빠른 접수 */
const DEFAULT_SYNC_ENDPOINT =
  "https://script.google.com/macros/s/AKfycbxf-d6zKl625cx7qF9EIk_QzhiKH-dgArkryLzqgVWYhJPiCdXCXwBadMf57n3l5g8o/exec";
const SYNC_ENDPOINT_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
const SUBMIT_MAX_BODY_BYTES = 16 * 1024;
const SUBMIT_FORWARD_TIMEOUT_MS = 10000;
const SUBMIT_FORWARD_RETRY_DELAY_MS = 1500;
const SUBMIT_VIEW_TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;
const SUBMIT_ITEM_ID_RE = /^[A-Za-z0-9_-]{4,48}$/;
const SUBMIT_ITEM_CODE_RE = /^[1-9][0-9]{3}$/;

const UPSTREAM_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "ko-KR,ko;q=0.9,en;q=0.8",
  "cache-control": "no-cache"
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      /* /submit 은 JSON POST 라 preflight 가 온다 — POST 를 허용 목록에 넣는다. */
      const allowMethods = url.pathname === "/submit" ? "POST, OPTIONS" : "GET, OPTIONS";
      return new Response(null, { status: 204, headers: corsHeaders(origin, allowMethods) });
    }
    if (url.pathname === "/submit") {
      if (request.method !== "POST") {
        return jsonResponse({ ok: false, error: "method_not_allowed" }, 405, {
          ...corsHeaders(origin, "POST, OPTIONS"),
          "Allow": "POST, OPTIONS",
          "Cache-Control": "no-store"
        });
      }
      return handleSubmit(request, env, ctx, origin);
    }
    if (url.pathname === "/tg-webhook") {
      if (request.method !== "POST") {
        return jsonResponse({ ok: false, error: "method_not_allowed" }, 405, {
          "Allow": "POST",
          "Cache-Control": "no-store"
        });
      }
      return handleTelegramWebhook(request, env, ctx, url);
    }
    const cors = corsHeaders(origin);

    if (url.pathname === "/push/send") {
      if (request.method !== "POST") {
        return jsonResponse({ ok: false, error: "method_not_allowed" }, 405, { "Cache-Control": "no-store" });
      }
      return handlePushSend(request, env);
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
function corsHeaders(origin, allowMethods) {
  const headers = {
    "Access-Control-Allow-Methods": allowMethods || "GET, OPTIONS",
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

/* ------------------------------------------------------------------ */
/* POST /submit — 구매자 빠른 접수                                      */
/*   구매자 페이지가 보내는 { action:"add", item:{...} } 를 가장자리에서   */
/*   검증만 하고 202 { ok:true, queued:true, id, code, viewToken } 를       */
/*   즉시 돌려준다. 실제 Apps Script /exec 전달(시트 쓰기·알림)은          */
/*   ctx.waitUntil 안에서 이어 간다.                                      */
/*   - Apps Script add_ 는 같은 id 재전송을 중복 행 없이 성공(duplicate)    */
/*     으로 돌려주므로 재시도해도 행이 두 개 생기지 않는다.                 */
/*   - 응답 내용(토큰·제목)은 로그에 남기지 않고 결과 코드만 기록한다.      */
/* ------------------------------------------------------------------ */

/* SYNC_ENDPOINT(선택 Worker 변수) → 없거나 형식이 틀리면 기본 전달 주소. */
function resolveSyncEndpoint(env) {
  const configured = env && typeof env.SYNC_ENDPOINT === "string" ? env.SYNC_ENDPOINT.trim() : "";
  if (configured && SYNC_ENDPOINT_RE.test(configured)) return configured;
  if (configured) {
    console.log(JSON.stringify({ event: "submit_config", result: "invalid_sync_endpoint_fallback" }));
  }
  return SYNC_ENDPOINT_RE.test(DEFAULT_SYNC_ENDPOINT) ? DEFAULT_SYNC_ENDPOINT : "";
}

async function handleSubmit(request, env, ctx, origin) {
  const noStore = { ...corsHeaders(origin, "POST, OPTIONS"), "Cache-Control": "no-store" };
  const reject = (body, status) => jsonResponse(body, status, noStore);

  /* 1) 허용 출처(구매자 페이지)만 — Origin 이 없거나 다른 출처면 거절한다. */
  if (!origin || origin !== ALLOWED_ORIGIN) {
    return reject({ ok: false, error: "forbidden_origin" }, 403);
  }

  /* 2) 본문 크기 상한 — Content-Length 와 실제 UTF-8 바이트 둘 다 본다. */
  const declared = Number(request.headers.get("Content-Length"));
  if (isFinite(declared) && declared > SUBMIT_MAX_BODY_BYTES) {
    return reject({ ok: false, error: "payload_too_large" }, 413);
  }
  let raw = "";
  try {
    raw = await request.text();
  } catch (_) {
    return reject({ ok: false, error: "invalid_body" }, 400);
  }
  if (submitByteLength(raw) > SUBMIT_MAX_BODY_BYTES) {
    return reject({ ok: false, error: "payload_too_large" }, 413);
  }

  /* 3) JSON · action · item 검증 */
  let body;
  try {
    body = JSON.parse(raw);
  } catch (_) {
    return reject({ ok: false, error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return reject({ ok: false, error: "invalid_json" }, 400);
  }
  if (body.action !== "add") {
    return reject({ ok: false, error: "invalid_action" }, 400);
  }
  const checked = validateSubmitItem(body.item);
  if (!checked.ok) {
    return reject({ ok: false, error: checked.error }, 400);
  }

  const endpoint = resolveSyncEndpoint(env);
  if (!endpoint) {
    return reject({ ok: false, error: "sync_not_configured" }, 500);
  }

  /* 4) 즉시 202 — Apps Script 전달은 응답을 보낸 뒤 waitUntil 안에서 이어 간다. */
  const task = forwardAddToSync(endpoint, checked.item).catch(() => false);
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task);

  return jsonResponse(
    { ok: true, queued: true, id: checked.item.id, code: checked.item.code, viewToken: checked.item.viewToken },
    202,
    noStore
  );
}

function submitByteLength(s) {
  try {
    return new TextEncoder().encode(String(s)).length;
  } catch (_) {
    return String(s).length;
  }
}

/* Code.gs text_(v, max) 와 같은 정리 규칙 — 제어문자·연속 공백 정리 뒤 길이 제한. */
function submitText(v, max) {
  return String(v == null ? "" : v)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/* https 주소만(계정·포트·공백·따옴표 불가). 아니면 "". */
function submitHttpsUrl(v, max) {
  const s = String(v == null ? "" : v).trim();
  if (!s || s.length > max || /[\s"'<>]/.test(s)) return "";
  let u;
  try {
    u = new URL(s);
  } catch (_) {
    return "";
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return "";
  return u.href;
}

/* 당근(daangn.com·하위 도메인) https 상품 주소만 — shared.js strictDaangnUrl 과 같은 기준. */
function submitDaangnLink(v) {
  const href = submitHttpsUrl(v, 500);
  if (!href) return "";
  const host = new URL(href).hostname.toLowerCase();
  if (host === "daangn.com" || host.endsWith(".daangn.com")) return href;
  return "";
}

/* viewToken 이 없을 때 가장자리에서 만드는 32자 base62 토큰(20~64자 URL-safe). */
function submitNewViewToken() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  while (out.length < 32) {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < 32; i++) {
      if (buf[i] >= 248) continue; /* 62*4=248 — 모듈로 편향 제거 */
      out += chars[buf[i] % 62];
    }
  }
  return out;
}

/* /submit 본문의 item 검증·정규화 — 통과한 필드만 Apps Script add 로 넘긴다. */
function validateSubmitItem(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "invalid_item" };

  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!SUBMIT_ITEM_ID_RE.test(id)) return { ok: false, error: "invalid_id" };

  const code = typeof raw.code === "string" || typeof raw.code === "number" ? String(raw.code).trim() : "";
  if (!SUBMIT_ITEM_CODE_RE.test(code)) return { ok: false, error: "invalid_code" };

  /* viewToken: 있으면 20~64자 URL-safe 만. 없으면 가장자리에서 만들어 넘기고 응답에도 그대로 담는다. */
  let viewToken = "";
  if (raw.viewToken != null && String(raw.viewToken).trim() !== "") {
    const t = String(raw.viewToken).trim();
    if (!SUBMIT_VIEW_TOKEN_RE.test(t)) return { ok: false, error: "invalid_view_token" };
    viewToken = t;
  } else {
    viewToken = submitNewViewToken();
  }

  /* link: 있으면 https 당근 상품 주소만. 형식이 틀리면 거절, 빈 링크는 허용. */
  let link = "";
  if (raw.link != null && String(raw.link).trim() !== "") {
    link = submitDaangnLink(raw.link);
    if (!link) return { ok: false, error: "invalid_link" };
  }

  /* image: https 주소가 아니면 조용히 버린다(Apps Script url_ 도 같은 규칙). */
  const image = submitHttpsUrl(raw.image, 500);

  const tsNum = Number(raw.ts);
  const ts = isFinite(tsNum) && tsNum > 0 ? Math.floor(tsNum) : Date.now();
  const tipNum = Number(raw.tip);
  const tip = isFinite(tipNum) && tipNum >= 0 && tipNum <= 100000 ? Math.floor(tipNum) : 0;

  return {
    ok: true,
    item: {
      id,
      code,
      ts,
      createdAt: submitText(raw.createdAt, 30),
      title: submitText(raw.title, 120) || "당근 상품 바로구매 요청",
      price: submitText(raw.price, 30),
      image,
      link,
      toRegion: submitText(raw.toRegion, 60),
      tip,
      fromRegion: submitText(raw.fromRegion, 60),
      source: submitText(raw.source, 20) || "buyer",
      viewToken
    }
  };
}

/* Apps Script /exec 로 { action:"add", item } 를 보낸다. 네트워크 오류·타임아웃·busy·server_error 는 한 번 더 시도.
   응답 JSON 은 ok/duplicate/error 코드만 꺼내 로그에 남기고(토큰·제목 없음) 본문을 끝까지 읽는다. */
async function forwardAddToSync(endpoint, item, options) {
  const opts = options || {};
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : SUBMIT_FORWARD_TIMEOUT_MS;
  const retryDelayMs = Number(opts.retryDelayMs) >= 0 ? Number(opts.retryDelayMs) : SUBMIT_FORWARD_RETRY_DELAY_MS;
  const body = JSON.stringify({ action: "add", item });
  let lastResult = "";

  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let retryable = false;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body,
        redirect: "follow",
        signal: controller.signal
      });
      let summary = "non_json";
      try {
        const text = await res.text();
        let data = null;
        try {
          data = JSON.parse(text);
        } catch (_) {}
        if (data && data.ok === true) summary = data.duplicate ? "duplicate_ok" : "ok";
        else if (data && data.error) summary = String(data.error).slice(0, 40);
      } catch (_) {
        summary = "read_failed";
      }
      lastResult = summary;
      console.log(JSON.stringify({ event: "submit_forward", attempt, status: res.status, result: summary }));
      if (res.ok && (summary === "ok" || summary === "duplicate_ok")) return true;
      /* 서버가 응답한 거절 중 일시적인 것만 한 번 더 시도한다. duplicate_code·full 등은 재시도해도 같다. */
      retryable = summary === "busy" || summary === "server_error" || res.status >= 500;
    } catch (err) {
      const aborted = err && (err.name === "AbortError" || err.name === "TimeoutError");
      lastResult = aborted ? "timeout" : "fetch_failed";
      console.log(JSON.stringify({ event: "submit_forward", attempt, status: 0, result: lastResult }));
      retryable = true;
    } finally {
      clearTimeout(timer);
    }
    if (!retryable || attempt >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }
  console.log(JSON.stringify({ event: "submit_forward", result: "gave_up", last: String(lastResult).slice(0, 40) }));
  return false;
}

/* ------------------------------------------------------------------ */
/* POST /tg-webhook — 텔레그램 웹훅 프록시 (v54)                         */
/*   텔레그램에는 즉시 200 OK 를 돌려주고, Apps Script /exec 로의 전달은   */
/*   ctx.waitUntil 안에서 이어 간다. Apps Script /exec 는 구조상 302 를    */
/*   돌려주므로 텔레그램이 웹훅 실패로 보고 같은 update 를 재시도하던     */
/*   문제를 이 Worker 가 먼저 200 으로 끊는다(재시도는 Code.gs 의        */
/*   update_id 캐시가 한 번 더 막는다).                                  */
/*   필요한 Worker Secret: TELEGRAM_WEBHOOK_SECRET                        */
/*   (= Apps Script 스크립트 속성 TELEGRAM_WEBHOOK_SECRET 과 같은 값)     */
/* ------------------------------------------------------------------ */

const TG_WEBHOOK_MAX_BODY_BYTES = 64 * 1024;
const TG_WEBHOOK_FORWARD_TIMEOUT_MS = 10000;
const TG_WEBHOOK_FORWARD_RETRY_DELAY_MS = 1500;

async function handleTelegramWebhook(request, env, ctx, url) {
  const noStore = { "Cache-Control": "no-store" };
  const expected = String((env && env.TELEGRAM_WEBHOOK_SECRET) || "").trim();
  if (!expected) {
    return jsonResponse({ ok: false, error: "tg_webhook_not_configured" }, 500, noStore);
  }
  /* 텔레그램은 setWebhook secret_token 을 헤더 X-Telegram-Bot-Api-Secret-Token 으로 보낸다. 수동 점검용으로 ?secret= 도 받는다. */
  const headerSecret = String(request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "").trim();
  const querySecret = String((url && url.searchParams.get("secret")) || "").trim();
  const provided = headerSecret || querySecret;
  if (!provided) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401, noStore);
  }
  if (!constantTimeEqualStr(provided, expected)) {
    return jsonResponse({ ok: false, error: "forbidden" }, 403, noStore);
  }

  const declared = Number(request.headers.get("Content-Length"));
  if (isFinite(declared) && declared > TG_WEBHOOK_MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, error: "payload_too_large" }, 413, noStore);
  }
  let raw = "";
  try {
    raw = await request.text();
  } catch (_) {
    return jsonResponse({ ok: false, error: "invalid_body" }, 400, noStore);
  }
  if (submitByteLength(raw) > TG_WEBHOOK_MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, error: "payload_too_large" }, 413, noStore);
  }
  let update;
  try {
    update = JSON.parse(raw);
  } catch (_) {
    return jsonResponse({ ok: false, error: "invalid_json" }, 400, noStore);
  }
  if (!update || typeof update !== "object" || Array.isArray(update)) {
    return jsonResponse({ ok: false, error: "invalid_update" }, 400, noStore);
  }

  const endpoint = resolveSyncEndpoint(env);
  if (!endpoint) {
    return jsonResponse({ ok: false, error: "sync_not_configured" }, 500, noStore);
  }

  /* 즉시 200 OK — Apps Script 전달은 응답을 보낸 뒤 waitUntil 안에서 이어 간다. */
  const task = forwardTelegramUpdate(endpoint, expected, raw).catch(() => false);
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task);
  return new Response("ok", {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8", ...noStore }
  });
}

/* 검증된 텔레그램 update 원문을 Apps Script /exec?tg_secret=<secret> 로 그대로 전달한다.
   네트워크 오류·타임아웃·busy·server_error·5xx 는 한 번 더 시도한다(Code.gs 의 update_id 캐시가 중복을 막는다).
   로그에는 상태 코드와 결과 요약만 남기고 update 내용·시크릿·chat id 는 남기지 않는다. */
async function forwardTelegramUpdate(endpoint, secret, rawBody, options) {
  const opts = options || {};
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : TG_WEBHOOK_FORWARD_TIMEOUT_MS;
  const retryDelayMs = Number(opts.retryDelayMs) >= 0 ? Number(opts.retryDelayMs) : TG_WEBHOOK_FORWARD_RETRY_DELAY_MS;
  const target = endpoint + (endpoint.indexOf("?") >= 0 ? "&" : "?") + "tg_secret=" + encodeURIComponent(secret);
  let lastResult = "";

  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let retryable = false;
    try {
      const res = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: rawBody,
        redirect: "follow",
        signal: controller.signal
      });
      let summary = "non_json";
      try {
        const text = await res.text();
        let data = null;
        try {
          data = JSON.parse(text);
        } catch (_) {}
        if (data && data.ok === true) summary = data.duplicate ? "duplicate_ok" : "ok";
        else if (data && data.error) summary = String(data.error).slice(0, 40);
      } catch (_) {
        summary = "read_failed";
      }
      lastResult = summary;
      console.log(JSON.stringify({ event: "tg_webhook_forward", attempt, status: res.status, result: summary }));
      if (res.ok && (summary === "ok" || summary === "duplicate_ok")) return true;
      retryable = summary === "busy" || summary === "server_error" || res.status >= 500;
    } catch (err) {
      const aborted = err && (err.name === "AbortError" || err.name === "TimeoutError");
      lastResult = aborted ? "timeout" : "fetch_failed";
      console.log(JSON.stringify({ event: "tg_webhook_forward", attempt, status: 0, result: lastResult }));
      retryable = true;
    } finally {
      clearTimeout(timer);
    }
    if (!retryable || attempt >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }
  console.log(JSON.stringify({ event: "tg_webhook_forward", result: "gave_up", last: String(lastResult).slice(0, 40) }));
  return false;
}

/* ------------------------------------------------------------------ */
/* POST /push/send — 대리인 웹 푸시                                      */
/*   RFC 8291 (aes128gcm) 암호화 + RFC 8292 (VAPID ES256) 서명을        */
/*   Web Crypto API만으로 구현한다(외부 패키지 없음).                    */
/*   필요한 Worker Secret: PUSH_SHARED_SECRET, VAPID_PUBLIC_KEY,        */
/*   VAPID_PRIVATE_KEY, VAPID_SUBJECT                                   */
/* ------------------------------------------------------------------ */

const PUSH_EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "wns.windows.com"
]);
const PUSH_SUFFIX_HOSTS = [".push.apple.com", ".notify.windows.com"];
const PUSH_MAX_SUBSCRIPTIONS = 200;
const PUSH_MAX_ENDPOINT_LEN = 1000;
const PUSH_DEFAULT_URL = "https://junghan1121.github.io/danggeun-buy-code/helper.html";
const PUSH_ALLOWED_URL_PREFIX = "https://junghan1121.github.io/danggeun-buy-code/";
const PUSH_TTL_SECONDS = 86400;
const PUSH_FETCH_TIMEOUT_MS = 10000;
const utf8Encoder = new TextEncoder();

function isAllowedPushEndpoint(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s || s.length > PUSH_MAX_ENDPOINT_LEN) return null;
  let u;
  try {
    u = new URL(s);
  } catch (_) {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (PUSH_EXACT_HOSTS.has(host)) return u;
  for (const suffix of PUSH_SUFFIX_HOSTS) {
    if (host.length > suffix.length && host.endsWith(suffix)) return u;
  }
  return null;
}

function constantTimeEqualStr(a, b) {
  const sa = String(a == null ? "" : a);
  const sb = String(b == null ? "" : b);
  let diff = sa.length ^ sb.length;
  const len = Math.max(sa.length, sb.length);
  for (let i = 0; i < len; i++) {
    const ca = i < sa.length ? sa.charCodeAt(i) : 0;
    const cb = i < sb.length ? sb.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function b64urlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecode(str) {
  const s = String(str == null ? "" : str).trim();
  if (!s || !/^[A-Za-z0-9_-]+={0,2}$/.test(s)) return null;
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch (_) {
    return null;
  }
}

function concatBytes(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, dataBytes));
}

/* RFC 5869 HKDF(SHA-256) — Web Crypto에 HKDF가 없는 환경에서도 동작하도록 HMAC으로 직접 구현 */
async function hkdfSha256(ikm, salt, info, length) {
  const saltBytes = salt && salt.length ? salt : new Uint8Array(32);
  const prk = await hmacSha256(saltBytes, ikm);
  const infoBytes = typeof info === "string" ? utf8Encoder.encode(info) : info;
  const out = new Uint8Array(length);
  let t = new Uint8Array(0);
  let pos = 0;
  let counter = 1;
  while (pos < length && counter <= 255) {
    const input = new Uint8Array(t.length + infoBytes.length + 1);
    input.set(t, 0);
    input.set(infoBytes, t.length);
    input[input.length - 1] = counter;
    t = await hmacSha256(prk, input);
    const take = Math.min(t.length, length - pos);
    out.set(t.subarray(0, take), pos);
    pos += take;
    counter++;
  }
  return out;
}

/* RFC 8291 §3.4 + RFC 8188 aes128gcm 단일 레코드 암호화 */
async function encryptWebPush(plaintextBytes, uaPublicBytes, authSecretBytes, options) {
  const opts = options || {};
  const senderKeyPair = opts.senderKeyPair || (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", senderKeyPair.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublicBytes, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, senderKeyPair.privateKey, 256));
  const keyInfo = concatBytes(utf8Encoder.encode("WebPush: info\u0000"), uaPublicBytes, asPublic);
  const ikm = await hkdfSha256(ecdhSecret, authSecretBytes, keyInfo, 32);
  const salt = opts.salt ? new Uint8Array(opts.salt) : crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfSha256(ikm, salt, utf8Encoder.encode("Content-Encoding: aes128gcm\u0000"), 16);
  const nonce = await hkdfSha256(ikm, salt, utf8Encoder.encode("Content-Encoding: nonce\u0000"), 12);
  const padded = new Uint8Array(plaintextBytes.length + 1);
  padded.set(plaintextBytes, 0);
  padded[plaintextBytes.length] = 0x02; // 단일 레코드의 마지막 구분자
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, padded));
  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = 65;
  header.set(asPublic, 21);
  return { body: concatBytes(header, ciphertext), senderPublicKey: asPublic, salt };
}

async function importVapidSigningKey(env) {
  const pub = b64urlDecode(env && env.VAPID_PUBLIC_KEY);
  const priv = b64urlDecode(env && env.VAPID_PRIVATE_KEY);
  if (!pub || pub.length !== 65 || pub[0] !== 0x04 || !priv || priv.length !== 32) {
    throw new Error("vapid_key_invalid");
  }
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: b64urlEncode(pub.subarray(1, 33)),
    y: b64urlEncode(pub.subarray(33, 65)),
    d: b64urlEncode(priv),
    ext: true
  };
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

/* RFC 8292 VAPID: Authorization: vapid t=<ES256 JWT>, k=<public key> */
async function createVapidAuthorization(endpointUrl, env, signingKeyPromise, nowSec) {
  const now = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  const header = b64urlEncode(utf8Encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64urlEncode(
    utf8Encoder.encode(
      JSON.stringify({
        aud: endpointUrl.origin,
        exp: now + 12 * 3600,
        iat: now - 60,
        sub: String((env && env.VAPID_SUBJECT) || "mailto:faction.ami@gmail.com")
      })
    )
  );
  const signingInput = `${header}.${claims}`;
  const key = await signingKeyPromise;
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8Encoder.encode(signingInput))
  );
  return `vapid t=${signingInput}.${b64urlEncode(signature)}, k=${env.VAPID_PUBLIC_KEY}`;
}

function clampText(v, max) {
  return String(v == null ? "" : v)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function sanitizePushPayload(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const title = clampText(p.title, 120) || "당근 대리인 보드";
  const body = String(p.body == null ? "" : p.body)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, 400);
  let url = String(p.url == null ? "" : p.url).trim();
  if (!url.startsWith(PUSH_ALLOWED_URL_PREFIX) || /[\s"'<>]/.test(url)) url = PUSH_DEFAULT_URL;
  const tag = String(p.tag == null ? "" : p.tag).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "dgr-new-request";
  return { title, body, url, tag };
}

function parsePushSubscription(sub) {
  if (!sub || typeof sub !== "object") return null;
  const u = isAllowedPushEndpoint(sub.endpoint);
  if (!u) return null;
  const keys = sub.keys && typeof sub.keys === "object" ? sub.keys : sub;
  const p256dh = b64urlDecode(keys.p256dh);
  const auth = b64urlDecode(keys.auth);
  if (!p256dh || p256dh.length !== 65 || p256dh[0] !== 0x04) return null;
  if (!auth || auth.length < 16) return null;
  return { endpoint: String(sub.endpoint).trim(), url: u, p256dh, auth };
}

async function sendPushToSubscription(parsed, plaintextBytes, env, signingKeyPromise) {
  try {
    const encrypted = await encryptWebPush(plaintextBytes, parsed.p256dh, parsed.auth);
    const authorization = await createVapidAuthorization(parsed.url, env, signingKeyPromise);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PUSH_FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(parsed.endpoint, {
        method: "POST",
        headers: {
          Authorization: authorization,
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(PUSH_TTL_SECONDS),
          Urgency: "high"
        },
        body: encrypted.body,
        redirect: "manual",
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 200 || res.status === 201 || res.status === 202) {
      return { outcome: "sent", endpoint: parsed.endpoint };
    }
    if (res.status === 404 || res.status === 410) {
      return { outcome: "expired", endpoint: parsed.endpoint };
    }
    return { outcome: "failed", endpoint: parsed.endpoint };
  } catch (_) {
    return { outcome: "failed", endpoint: parsed.endpoint };
  }
}

async function handlePushSend(request, env) {
  const noStore = { "Cache-Control": "no-store" };
  const expectedSecret = String((env && env.PUSH_SHARED_SECRET) || "");
  const providedSecret = request.headers.get("X-Push-Secret") || "";
  if (!expectedSecret) {
    return jsonResponse({ ok: false, error: "push_not_configured" }, 500, noStore);
  }
  if (!providedSecret) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401, noStore);
  }
  if (!constantTimeEqualStr(providedSecret, expectedSecret)) {
    return jsonResponse({ ok: false, error: "forbidden" }, 403, noStore);
  }
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return jsonResponse({ ok: false, error: "invalid_json" }, 400, noStore);
  }
  const rawSubs = body && Array.isArray(body.subscriptions) ? body.subscriptions.slice(0, PUSH_MAX_SUBSCRIPTIONS) : [];
  const payload = sanitizePushPayload(body && body.payload);
  if (!rawSubs.length) {
    return jsonResponse({ ok: true, sent: 0, failed: 0, expiredEndpoints: [] }, 200, noStore);
  }
  if (!(env && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY)) {
    return jsonResponse({ ok: false, error: "push_not_configured" }, 500, noStore);
  }
  let signingKeyPromise;
  try {
    signingKeyPromise = importVapidSigningKey(env);
    await signingKeyPromise;
  } catch (_) {
    return jsonResponse({ ok: false, error: "push_not_configured" }, 500, noStore);
  }
  const plaintextBytes = utf8Encoder.encode(JSON.stringify(payload));
  if (plaintextBytes.length > 3800) {
    return jsonResponse({ ok: false, error: "payload_too_large" }, 400, noStore);
  }
  const results = await Promise.all(
    rawSubs.map((sub) => {
      const parsed = parsePushSubscription(sub);
      if (!parsed) return Promise.resolve({ outcome: "blocked", endpoint: "" });
      return sendPushToSubscription(parsed, plaintextBytes, env, signingKeyPromise);
    })
  );
  let sent = 0;
  let failed = 0;
  let blocked = 0;
  const expired = new Set();
  for (const r of results) {
    if (r.outcome === "sent") {
      sent++;
    } else {
      failed++;
      if (r.outcome === "expired") expired.add(r.endpoint);
      else if (r.outcome === "blocked") blocked++;
    }
  }
  const out = { ok: true, sent, failed, expiredEndpoints: Array.from(expired) };
  if (blocked) out.blocked = blocked;
  return jsonResponse(out, 200, noStore);
}

/* 로컬 단위 테스트용 내부 함수 노출(Worker 핸들러 동작에는 영향 없음) */
export const __submitTest = {
  validateSubmitItem,
  resolveSyncEndpoint,
  submitNewViewToken,
  forwardAddToSync,
  DEFAULT_SYNC_ENDPOINT
};

export const __tgWebhookTest = {
  forwardTelegramUpdate,
  TG_WEBHOOK_MAX_BODY_BYTES,
  TG_WEBHOOK_FORWARD_TIMEOUT_MS,
  TG_WEBHOOK_FORWARD_RETRY_DELAY_MS
};

export const __pushTest = {
  encryptWebPush,
  createVapidAuthorization,
  importVapidSigningKey,
  hkdfSha256,
  b64urlEncode,
  b64urlDecode,
  isAllowedPushEndpoint,
  sanitizePushPayload
};
