/* v45: 구매자 빠른 접수 — Cloudflare Worker `POST /submit` + 구매자 페이지 전환 단위 테스트.
   - worker/index.js: 페이로드 검증 · CORS(허용 출처) · ctx.waitUntil 안에서 Apps Script 전달 · 일시 오류 1회 재시도 · 로그에 토큰 미노출
   - shared.js: Worker 우선 전송 → 202 queued 즉시 성공 → 실패(타임아웃·네트워크·HTTP 4xx/5xx·{ok:false}) 시 직접 Apps Script 폴백
                → queued 후 status_one 확인(not_found 두 번이면 직접 재전송·duplicate_code 재발급) · flushPending 재개
   실행: node --test tests/worker-submit.test.mjs (의존성 없음 · Node 18+) */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/* worker/index.js 는 ESM 이지만 저장소에 package.json 이 없어 .js 로는 모듈로 읽히지 않는다 → 임시 .mjs 로 복사해 불러온다. */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dgr-worker-submit-"));
const workerCopy = path.join(tmpDir, "worker-index.mjs");
fs.writeFileSync(workerCopy, fs.readFileSync(path.join(ROOT, "worker", "index.js"), "utf8"));
const workerMod = await import(pathToFileURL(workerCopy).href);
const worker = workerMod.default;
const submitTest = workerMod.__submitTest;
const tgWebhookTest = workerMod.__tgWebhookTest;

const sharedJs = fs.readFileSync(path.join(ROOT, "shared.js"), "utf8");
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

const ORIGIN = "https://junghan1121.github.io";
const WORKER_BASE = "https://danggeun-meta-proxy.faction-ami.workers.dev";
const WORKER_SUBMIT_URL = WORKER_BASE + "/submit";
const SYNC_ENDPOINT =
  "https://script.google.com/macros/s/AKfycbxf-d6zKl625cx7qF9EIk_QzhiKH-dgArkryLzqgVWYhJPiCdXCXwBadMf57n3l5g8o/exec";
const VIEW_TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const REQ_ID = "req_1798776000000";

function baseItem(over = {}) {
  return {
    id: REQ_ID,
    ts: 1798776000000,
    code: "5153",
    item: "혼다 CG125 19년식 판매합니다",
    price: "5,000원",
    image: "https://img.kr.gcp-karroter.net/origin/article/202612/abc.webp?f=webp&s=320x320",
    url: "https://www.daangn.com/kr/buy-sell/honda-cg125-18%EB%85%84%EC%8B%9D-abcdefgh1234",
    fromRegion: "",
    toRegion: "대구광역시 북구",
    tip: 0,
    status: "waiting",
    createdAt: "1/1 12:00",
    source: "buyer",
    viewToken: VIEW_TOKEN,
    ...over
  };
}

/* ---------- 공통 fetch 스텁 ---------- */
const realFetch = globalThis.fetch;
function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      url: String(url),
      method: (init && init.method) || "GET",
      headers: (init && init.headers) || {},
      body: init && init.body != null ? String(init.body) : "",
      early: null
    };
    calls.push(call);
    return handler(call, calls);
  };
  return calls;
}
function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}
async function withConsoleLog(fn) {
  const orig = console.log;
  const lines = [];
  console.log = (...args) => lines.push(args.map(String).join(" "));
  try {
    const result = await fn();
    return { result, lines };
  } finally {
    console.log = orig;
  }
}

/* ---------- Worker 요청 도우미 ---------- */
function submitRequest(body, opts = {}) {
  const { origin = ORIGIN, method = "POST" } = opts;
  const headers = { "Content-Type": "application/json" };
  if (origin !== null) headers["Origin"] = origin;
  const init = { method, headers };
  if (method !== "GET" && method !== "HEAD") init.body = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(WORKER_SUBMIT_URL, init);
}
function makeCtx() {
  const tasks = [];
  return {
    tasks,
    waitUntil(p) {
      tasks.push(p);
    }
  };
}
function submitBody(itemOver = {}, bodyOver = {}) {
  const item = baseItem(itemOver);
  return {
    action: "add",
    item: {
      id: item.id,
      code: item.code,
      ts: item.ts,
      createdAt: item.createdAt,
      title: item.item,
      price: item.price,
      image: item.image,
      link: item.url,
      toRegion: item.toRegion,
      tip: 0,
      fromRegion: "",
      source: "buyer",
      viewToken: item.viewToken,
      ...bodyOver
    }
  };
}

/* ================================================================== */
/* Worker: POST /submit                                               */
/* ================================================================== */

test("Worker /submit: 유효한 add → 202 { ok, queued, id, code, viewToken } 즉시 · 전달은 ctx.waitUntil 안에서", async () => {
  let origLog = console.log;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const calls = stubFetch(async () => gate);
  try {
    const req = submitRequest(submitBody());
    const ctx = makeCtx();
    origLog = console.log;
    const lines = [];
    console.log = (...args) => lines.push(args.map(String).join(" "));
    let res;
    try {
      res = await worker.fetch(req, {}, ctx);
    } finally {
      /* 로그 캡처는 아래 waitUntil 작업까지 이어서 본다 */
    }

    /* 업스트림 응답을 아직 주지 않았는데도 202 가 먼저 나와야 한다. */
    assert.equal(res.status, 202);
    const data = await res.json();
    assert.deepEqual(data, { ok: true, queued: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN });
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.equal(res.headers.get("Cache-Control"), "no-store");

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, submitTest.DEFAULT_SYNC_ENDPOINT);
    assert.equal(calls[0].method, "POST");
    const sent = JSON.parse(calls[0].body);
    assert.equal(sent.action, "add");
    assert.equal(sent.item.id, REQ_ID);
    assert.equal(sent.item.code, "5153");
    assert.equal(sent.item.viewToken, VIEW_TOKEN);
    assert.equal(sent.item.link, "https://www.daangn.com/kr/buy-sell/honda-cg125-18%EB%85%84%EC%8B%9D-abcdefgh1234");
    assert.equal(sent.item.title, "혼다 CG125 19년식 판매합니다");

    assert.equal(ctx.tasks.length, 1, "전달 작업은 ctx.waitUntil 에 맡긴다");
    release(jsonResponse({ ok: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN }));
    let forwarded;
    try {
      forwarded = await ctx.tasks[0];
    } finally {
      console.log = origLog;
    }
    assert.equal(forwarded, true);

    /* 로그에 토큰·상품명을 남기지 않는다 */
    const joined = lines.join("\n");
    assert.ok(joined.includes("submit_forward"));
    assert.ok(!joined.includes(VIEW_TOKEN), "viewToken 이 로그에 남으면 안 된다");
    assert.ok(!joined.includes("CG125"), "상품명이 로그에 남으면 안 된다");
  } finally {
    console.log = origLog;
    globalThis.fetch = realFetch;
  }
});

test("Worker /submit: 본문 검증 실패는 400/413 + 오류 코드 · 업스트림 전달 없음", async () => {
  const cases = [
    ["{not json", 400, "invalid_json"],
    [{ action: "list", item: submitBody().item }, 400, "invalid_action"],
    [{ action: "add" }, 400, "invalid_item"],
    [submitBody({ id: "ab" }), 400, "invalid_id"],
    [submitBody({ id: "req 1234/../x" }), 400, "invalid_id"],
    [submitBody({ code: "515" }), 400, "invalid_code"],
    [submitBody({ code: "0515" }), 400, "invalid_code"],
    [submitBody({ code: "abcd" }), 400, "invalid_code"],
    [submitBody({ viewToken: "too-short-token" }), 400, "invalid_view_token"],
    [submitBody({ viewToken: "A".repeat(65) }), 400, "invalid_view_token"],
    [submitBody({ viewToken: "token with spaces 1234567890" }), 400, "invalid_view_token"],
    [submitBody({ url: "http://www.daangn.com/kr/buy-sell/a-12345678" }), 400, "invalid_link"],
    [submitBody({ url: "https://evil.com/kr/buy-sell/a-12345678" }), 400, "invalid_link"],
    [submitBody({ url: "https://www.daangn.com.evil.com/kr/buy-sell/a-12345678" }), 400, "invalid_link"],
    [submitBody({ url: "https://www.daangn.com@evil.com/kr/buy-sell/a-12345678" }), 400, "invalid_link"],
    [submitBody({ url: "javascript:alert(1)" }), 400, "invalid_link"],
    [submitBody({ item: "가".repeat(7000) }), 413, "payload_too_large"]
  ];
  for (const [body, status, error] of cases) {
    const calls = stubFetch(async () => jsonResponse({ ok: true }));
    try {
      const ctx = makeCtx();
      const res = await worker.fetch(submitRequest(body), {}, ctx);
      const data = await res.json();
      assert.equal(res.status, status, `status for ${error}`);
      assert.equal(data.ok, false);
      assert.equal(data.error, error, `error for ${JSON.stringify(body).slice(0, 80)}`);
      assert.equal(calls.length, 0, "검증 실패는 전달하지 않는다");
      assert.equal(ctx.tasks.length, 0, "검증 실패는 waitUntil 도 쓰지 않는다");
      assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
      assert.equal(res.headers.get("Cache-Control"), "no-store");
    } finally {
      globalThis.fetch = realFetch;
    }
  }
});

test("Worker /submit: 빈 link·이미지·긴 제목은 정리해서 넘기고, viewToken 이 없으면 가장자리에서 만들어 돌려준다", async () => {
  const calls = stubFetch(async () => jsonResponse({ ok: true, id: REQ_ID, code: "5153" }));
  try {
    const ctx = makeCtx();
    const body = {
      action: "add",
      item: {
        id: REQ_ID,
        code: 5153,
        ts: 1798776000000,
        createdAt: "1/1 12:00",
        title: "  제목\u0000  공백\t정리 " + "가".repeat(200),
        price: "5,000원",
        image: "javascript:alert(1)",
        link: "",
        toRegion: "대구광역시 북구",
        tip: 0,
        fromRegion: "",
        source: "buyer",
        // viewToken 없음
        extra: "버려져야 하는 필드"
      }
    };
    const res = await worker.fetch(submitRequest(body), {}, ctx);
    assert.equal(res.status, 202);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.queued, true);
    assert.equal(data.id, REQ_ID);
    assert.equal(data.code, "5153");
    assert.match(data.viewToken, /^[A-Za-z0-9_-]{20,64}$/);
    assert.equal(data.viewToken.length, 32);

    await ctx.tasks[0];
    const sent = JSON.parse(calls[0].body);
    assert.equal(sent.item.viewToken, data.viewToken, "가장자리에서 만든 토큰을 그대로 넘긴다");
    assert.equal(sent.item.code, "5153");
    assert.equal(sent.item.link, "");
    assert.equal(sent.item.image, "", "https 가 아닌 이미지 주소는 버린다");
    assert.equal(sent.item.title.length, 120);
    assert.ok(!sent.item.title.includes("\u0000"));
    assert.equal(sent.item.extra, undefined, "허용하지 않은 필드는 넘기지 않는다");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker /submit: CORS — 허용 출처만 · preflight 에 POST 허용 · Origin 없거나 다른 출처는 403", async () => {
  const calls = stubFetch(async () => jsonResponse({ ok: true }));
  try {
    /* 허용 출처 preflight */
    const pre = await worker.fetch(
      new Request(WORKER_SUBMIT_URL, { method: "OPTIONS", headers: { Origin: ORIGIN } }),
      {},
      makeCtx()
    );
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.match(pre.headers.get("Access-Control-Allow-Methods"), /POST/);
    assert.match(pre.headers.get("Access-Control-Allow-Headers"), /Content-Type/);
    assert.equal(pre.headers.get("Vary"), "Origin");

    /* 다른 출처 preflight — Access-Control-Allow-Origin 을 붙이지 않는다 */
    const preBad = await worker.fetch(
      new Request(WORKER_SUBMIT_URL, { method: "OPTIONS", headers: { Origin: "https://evil.example" } }),
      {},
      makeCtx()
    );
    assert.equal(preBad.status, 204);
    assert.equal(preBad.headers.get("Access-Control-Allow-Origin"), null);

    /* 기존 GET 프록시 preflight 는 그대로 GET, OPTIONS */
    const preGet = await worker.fetch(
      new Request(WORKER_BASE + "/", { method: "OPTIONS", headers: { Origin: ORIGIN } }),
      {},
      makeCtx()
    );
    assert.equal(preGet.status, 204);
    assert.equal(preGet.headers.get("Access-Control-Allow-Methods"), "GET, OPTIONS");

    /* Origin 없음 / 다른 출처 POST → 403 forbidden_origin, 전달 없음 */
    for (const origin of [null, "https://evil.example", "https://junghan1121.github.io.evil.com"]) {
      const ctx = makeCtx();
      const res = await worker.fetch(submitRequest(submitBody(), { origin }), {}, ctx);
      assert.equal(res.status, 403, `origin ${origin}`);
      const data = await res.json();
      assert.equal(data.error, "forbidden_origin");
      assert.equal(ctx.tasks.length, 0);
      if (origin && origin !== ORIGIN) assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
    }
    assert.equal(calls.length, 0);

    /* GET /submit → 405 */
    const wrongMethod = await worker.fetch(
      new Request(WORKER_SUBMIT_URL, { method: "GET", headers: { Origin: ORIGIN } }),
      {},
      makeCtx()
    );
    assert.equal(wrongMethod.status, 405);
    assert.equal((await wrongMethod.json()).error, "method_not_allowed");
    assert.equal(wrongMethod.headers.get("Allow"), "POST, OPTIONS");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker /submit: SYNC_ENDPOINT 변수 — 형식에 맞을 때만 사용하고 아니면 기본 주소로 폴백", async () => {
  assert.equal(submitTest.resolveSyncEndpoint({}), submitTest.DEFAULT_SYNC_ENDPOINT);
  assert.equal(submitTest.resolveSyncEndpoint({ SYNC_ENDPOINT: "" }), submitTest.DEFAULT_SYNC_ENDPOINT);
  const custom = "https://script.google.com/macros/s/Custom_Endpoint-123/exec";
  assert.equal(submitTest.resolveSyncEndpoint({ SYNC_ENDPOINT: custom }), custom);
  for (const bad of [
    "http://script.google.com/macros/s/abc/exec",
    "https://script.google.com/macros/s/abc/dev",
    "https://script.google.com/macros/s/abc/exec?x=1",
    "https://evil.com/macros/s/abc/exec",
    "https://script.google.com.evil.com/macros/s/abc/exec",
    "https://script.google.com/macros/s/abc def/exec"
  ]) {
    assert.equal(submitTest.resolveSyncEndpoint({ SYNC_ENDPOINT: bad }), submitTest.DEFAULT_SYNC_ENDPOINT, bad);
  }

  const calls = stubFetch(async () => jsonResponse({ ok: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN }));
  try {
    const ctx = makeCtx();
    const res = await worker.fetch(submitRequest(submitBody()), { SYNC_ENDPOINT: custom }, ctx);
    assert.equal(res.status, 202);
    assert.equal(calls[0].url, custom);
    await ctx.tasks[0];
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker 전달: 네트워크 오류·timeout 은 한 번 더 시도 · duplicate_code 는 재시도하지 않는다 · 토큰 미노출", async () => {
  const item = JSON.parse(JSON.stringify(submitBody().item));
  const endpoint = submitTest.DEFAULT_SYNC_ENDPOINT;

  /* 1) 첫 시도 네트워크 오류 → 두 번째 성공 */
  let n = 0;
  const calls = stubFetch(async () => {
    n++;
    if (n === 1) throw new Error("network down");
    return jsonResponse({ ok: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN });
  });
  try {
    const { result, lines } = await withConsoleLog(() =>
      submitTest.forwardAddToSync(endpoint, item, { timeoutMs: 500, retryDelayMs: 1 })
    );
    assert.equal(result, true);
    assert.equal(calls.length, 2);
    assert.ok(lines.join("\n").includes("fetch_failed"));
    assert.ok(!lines.join("\n").includes(VIEW_TOKEN));
  } finally {
    globalThis.fetch = realFetch;
  }

  /* 2) duplicate_code 는 재시도해도 같으므로 한 번만 */
  const dupCalls = stubFetch(async () => jsonResponse({ ok: false, error: "duplicate_code" }));
  try {
    const { result, lines } = await withConsoleLog(() =>
      submitTest.forwardAddToSync(endpoint, item, { timeoutMs: 500, retryDelayMs: 1 })
    );
    assert.equal(result, false);
    assert.equal(dupCalls.length, 1);
    assert.ok(lines.join("\n").includes("duplicate_code"));
  } finally {
    globalThis.fetch = realFetch;
  }

  /* 3) 이미 들어간 요청(duplicate:true, ok:true) 은 성공으로 본다 */
  const okCalls = stubFetch(async () => jsonResponse({ ok: true, duplicate: true, id: REQ_ID, code: "5153" }));
  try {
    const { result, lines } = await withConsoleLog(() =>
      submitTest.forwardAddToSync(endpoint, item, { timeoutMs: 500, retryDelayMs: 1 })
    );
    assert.equal(result, true);
    assert.equal(okCalls.length, 1);
    assert.ok(lines.join("\n").includes("duplicate_ok"));
  } finally {
    globalThis.fetch = realFetch;
  }

  /* 4) busy 는 한 번 더 */
  let m = 0;
  const busyCalls = stubFetch(async () => {
    m++;
    if (m === 1) return jsonResponse({ ok: false, error: "busy" });
    return jsonResponse({ ok: true, id: REQ_ID, code: "5153" });
  });
  try {
    const { result } = await withConsoleLog(() =>
      submitTest.forwardAddToSync(endpoint, item, { timeoutMs: 500, retryDelayMs: 1 })
    );
    assert.equal(result, true);
    assert.equal(busyCalls.length, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker 기존 경로 회귀 없음: /health · ?url= 없음 · /push/send 인증", async () => {
  const calls = stubFetch(async () => jsonResponse({ ok: true }));
  try {
    const health = await worker.fetch(new Request(WORKER_BASE + "/health"), {}, makeCtx());
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    const noUrl = await worker.fetch(new Request(WORKER_BASE + "/", { headers: { Origin: ORIGIN } }), {}, makeCtx());
    assert.equal(noUrl.status, 400);
    assert.equal((await noUrl.json()).error, "missing_url");

    const push = await worker.fetch(new Request(WORKER_BASE + "/push/send", { method: "POST", body: "{}" }), { PUSH_SHARED_SECRET: "test-secret" }, makeCtx());
    assert.equal(push.status, 401);
    assert.equal((await push.json()).error, "unauthorized");

    const pushBad = await worker.fetch(
      new Request(WORKER_BASE + "/push/send", { method: "POST", headers: { "X-Push-Secret": "wrong" }, body: "{}" }),
      { PUSH_SHARED_SECRET: "test-secret" },
      makeCtx()
    );
    assert.equal(pushBad.status, 403);
    assert.equal((await pushBad.json()).error, "forbidden");

    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

/* ================================================================== */
/* shared.js: Worker 우선 → 직접 폴백 → queued 확인                      */
/* ================================================================== */

function makeStorage() {
  const m = new Map();
  return {
    _map: m,
    get length() {
      return m.size;
    },
    key(i) {
      return Array.from(m.keys())[i] ?? null;
    },
    getItem(k) {
      return m.has(k) ? m.get(k) : null;
    },
    setItem(k, v) {
      m.set(k, String(v));
    },
    removeItem(k) {
      m.delete(k);
    }
  };
}

function makeShared() {
  const win = {};
  const storage = makeStorage();
  const env = {
    window: win,
    URL,
    console,
    Math,
    Date,
    JSON,
    String,
    Number,
    Object,
    Array,
    RegExp,
    Set,
    Map,
    Promise,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    localStorage: storage,
    sessionStorage: makeStorage(),
    AbortController,
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    fetch: async () => {
      throw new Error("fetch stub not set");
    }
  };
  env.globalThis = env;
  vm.createContext(env);
  vm.runInContext(sharedJs, env, { filename: "shared.js" });
  const Dgr = win.Dgr;
  /* 테스트에서는 확인 간격을 짧게 */
  Dgr.SYNC_CONFIG.queuedConfirmDelaysMs = [10, 25];
  return { Dgr, storage, env };
}

function storedItem(storage, id) {
  const raw = storage.getItem("dgr_item_" + id);
  return raw ? JSON.parse(raw) : null;
}
async function waitFor(predicate, ms = 1500) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return predicate();
}
function bodyAction(call) {
  try {
    return JSON.parse(call.body).action;
  } catch {
    return "";
  }
}

test("shared.js pushAdd: Worker /submit 202 queued → 즉시 성공 · queuedAt 저장 · status_one 확인되면 직접 재전송 없음", async () => {
  const { Dgr, storage, env } = makeShared();
  const calls = [];
  env.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method, headers: init.headers || {}, body: init.body ? String(init.body) : "" };
    calls.push(call);
    if (call.url === WORKER_SUBMIT_URL) {
      return jsonResponse({ ok: true, queued: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN }, 202);
    }
    if (call.url === SYNC_ENDPOINT && bodyAction(call) === "status_one") {
      return jsonResponse({
        ok: true,
        code: "5153",
        title: "혼다 CG125 19년식 판매합니다",
        toRegion: "대구광역시 북구",
        status: "waiting",
        reason: "",
        createdAt: "1/1 12:00",
        updatedAt: Date.now()
      });
    }
    throw new Error("예상치 못한 호출: " + call.url + " " + call.body.slice(0, 40));
  };

  const entry = baseItem();
  Dgr.saveItem(entry);
  const t0 = Date.now();
  const res = await Dgr.pushAdd(entry, {});
  const elapsed = Date.now() - t0;

  assert.equal(res.ok, true);
  assert.equal(res.queued, true);
  assert.equal(res.code, "5153");
  assert.equal(res.viewToken, VIEW_TOKEN);
  assert.ok(elapsed < 1000, "Worker 응답은 바로 돌아온다");

  /* 첫 호출은 Worker /submit — JSON 본문·Content-Type: application/json */
  assert.equal(calls[0].url, WORKER_SUBMIT_URL);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  const sent = JSON.parse(calls[0].body);
  assert.equal(sent.action, "add");
  assert.equal(sent.item.id, REQ_ID);
  assert.equal(sent.item.viewToken, VIEW_TOKEN);
  assert.equal(sent.item.link, entry.url);
  assert.equal(sent.item.title, entry.item);

  /* 즉시 성공 상태: pendingSync 해제 + queuedAt 기록 */
  const queued = storedItem(storage, REQ_ID);
  assert.equal(queued.pendingSync, false);
  assert.equal(queued.pendingAction, "");
  assert.ok(queued.queuedAt > 0);

  /* 잠시 뒤 status_one 이 확인해 주면 직접 add 재전송은 없다 */
  assert.ok(await waitFor(() => storedItem(storage, REQ_ID).queuedAt === undefined), "확인되면 queuedAt 정리");
  const directAdds = calls.filter((c) => c.url === SYNC_ENDPOINT && bodyAction(c) === "add");
  assert.equal(directAdds.length, 0);
  assert.ok(calls.some((c) => c.url === SYNC_ENDPOINT && bodyAction(c) === "status_one"));
  assert.ok(!("queuedAt" in storedItem(storage, REQ_ID)));
});

test("shared.js pushAdd: Worker 실패(타임아웃·네트워크·HTTP 오류·{ok:false}) → 직접 Apps Script /exec 로 폴백", async () => {
  const failures = [
    ["timeout/abort", async () => {
      const e = new Error("aborted");
      e.name = "AbortError";
      throw e;
    }],
    ["network error", async () => {
      throw new TypeError("Failed to fetch");
    }],
    ["http 500", async () => jsonResponse({ ok: false, error: "server_error" }, 500)],
    ["http 400", async () => jsonResponse({ ok: false, error: "invalid_code" }, 400)],
    ["200 { ok:false }", async () => jsonResponse({ ok: false, error: "busy" }, 200)],
    ["200 { ok:true, queued:false }", async () => jsonResponse({ ok: true, queued: false }, 200)],
    ["200 형식 오류", async () => new Response("<html>nope</html>", { status: 200 })]
  ];

  for (const [label, workerFail] of failures) {
    const { Dgr, storage, env } = makeShared();
    const calls = [];
    env.fetch = async (url, init = {}) => {
      const call = { url: String(url), method: init.method, mode: init.mode, headers: init.headers || {}, body: init.body ? String(init.body) : "" };
      calls.push(call);
      if (call.url === WORKER_SUBMIT_URL) return workerFail();
      if (call.url === SYNC_ENDPOINT) {
        assert.equal(call.headers["Content-Type"], "text/plain;charset=utf-8", "직접 경로는 기존과 같은 text/plain");
        return jsonResponse({ ok: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN });
      }
      throw new Error("예상치 못한 호출: " + call.url);
    };

    const entry = baseItem();
    Dgr.saveItem(entry);
    const res = await Dgr.pushAdd(entry, {});

    assert.equal(res.ok, true, label);
    assert.equal(res.queued, undefined, label);
    assert.equal(calls.length, 2, label + " — Worker 먼저, 실패하면 직접");
    assert.equal(calls[0].url, WORKER_SUBMIT_URL, label);
    assert.equal(calls[1].url, SYNC_ENDPOINT, label);
    const directBody = JSON.parse(calls[1].body);
    assert.equal(directBody.action, "add", label);
    assert.equal(directBody.item.id, REQ_ID, label);

    const saved = storedItem(storage, REQ_ID);
    assert.equal(saved.pendingSync, false, label);
    assert.equal(saved.queuedAt, undefined, label + " — 직접 성공이면 queuedAt 없음");
  }
});

test("shared.js: queued 뒤 status_one 이 not_found 두 번 → 직접 경로로 재전송 · duplicate_code 면 새 코드 재발급", async () => {
  const { Dgr, storage, env } = makeShared();
  const calls = [];
  env.fetch = async (url, init = {}) => {
    const call = { url: String(url), headers: init.headers || {}, body: init.body ? String(init.body) : "" };
    calls.push(call);
    if (call.url === WORKER_SUBMIT_URL) {
      return jsonResponse({ ok: true, queued: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN }, 202);
    }
    const body = JSON.parse(call.body);
    if (body.action === "status_one") return jsonResponse({ ok: false, error: "not_found" });
    if (body.action === "add") {
      const adds = calls.filter((c) => c.url === SYNC_ENDPOINT && bodyAction(c) === "add").length;
      if (adds === 1) return jsonResponse({ ok: false, error: "duplicate_code" });
      return jsonResponse({ ok: true, id: REQ_ID, code: body.item.code, viewToken: VIEW_TOKEN });
    }
    throw new Error("예상치 못한 호출");
  };

  const entry = baseItem();
  Dgr.saveItem(entry);
  const codeChanges = [];
  const res = await Dgr.pushAdd(entry, { onCodeChange: (next, prev) => codeChanges.push([next, prev]) });
  assert.equal(res.ok, true);
  assert.equal(res.queued, true);

  /* 확인 2번(각각 not_found) → 직접 add(duplicate_code) → 새 코드로 재발급 → 재전송 성공 */
  assert.ok(await waitFor(() => codeChanges.length === 1), "새 코드 재발급(onCodeChange)");
  const [newCode, oldCode] = codeChanges[0];
  assert.equal(oldCode, "5153");
  assert.match(newCode, /^[1-9][0-9]{3}$/);
  assert.notEqual(newCode, "5153");

  const statusCalls = calls.filter((c) => bodyAction(c) === "status_one");
  assert.equal(statusCalls.length, 2, "4초·10초 두 번 확인");
  const directAdds = calls.filter((c) => c.url === SYNC_ENDPOINT && bodyAction(c) === "add");
  assert.equal(directAdds.length, 2, "직접 경로로 두 번(원래 코드 → duplicate_code → 새 코드)");
  assert.equal(JSON.parse(directAdds[0].body).item.code, "5153");
  assert.equal(JSON.parse(directAdds[1].body).item.code, newCode);
  assert.ok(directAdds.every((c) => c.headers["Content-Type"] === "text/plain;charset=utf-8"));
  /* Worker /submit 은 처음 한 번만 — 재시도는 직접 경로 */
  assert.equal(calls.filter((c) => c.url === WORKER_SUBMIT_URL).length, 1);

  const saved = storedItem(storage, REQ_ID);
  assert.equal(saved.code, newCode);
  assert.equal(saved.pendingSync, false);
  assert.equal(saved.pendingAction, "");
  assert.equal(saved.queuedAt, undefined);
});

test("shared.js: queued 뒤 status_one 응답을 못 받으면 직접 재전송하지 않고 pendingSync 로 남긴다", async () => {
  const { Dgr, storage, env } = makeShared();
  const calls = [];
  env.fetch = async (url, init = {}) => {
    const call = { url: String(url), body: init.body ? String(init.body) : "" };
    calls.push(call);
    if (call.url === WORKER_SUBMIT_URL) {
      return jsonResponse({ ok: true, queued: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN }, 202);
    }
    throw new TypeError("offline");
  };

  const entry = baseItem();
  Dgr.saveItem(entry);
  const res = await Dgr.pushAdd(entry, {});
  assert.equal(res.ok, true);
  assert.equal(res.queued, true);

  assert.ok(await waitFor(() => storedItem(storage, REQ_ID).pendingSync === true), "pendingSync 로 남김");
  const saved = storedItem(storage, REQ_ID);
  assert.equal(saved.pendingAction, "add");
  assert.ok(saved.queuedAt > 0, "queuedAt 은 남아 다음 flushPending 이 다시 확인한다");
  const directAdds = calls.filter((c) => c.url === SYNC_ENDPOINT && bodyAction(c) === "add");
  assert.equal(directAdds.length, 0);
});

test("shared.js flushPending: 다시 열었을 때 미확인 queued 항목 — 오래됐고 시트에 없으면 직접 재전송 · 최근이면 건너뛴다", async () => {
  /* 오래된 항목(접수 30초 전) → status_one not_found → 직접 add 재전송 */
  {
    const { Dgr, storage, env } = makeShared();
    const calls = [];
    env.fetch = async (url, init = {}) => {
      const call = { url: String(url), body: init.body ? String(init.body) : "" };
      calls.push(call);
      if (bodyAction(call) === "status_one") return jsonResponse({ ok: false, error: "not_found" });
      if (bodyAction(call) === "add") return jsonResponse({ ok: true, id: REQ_ID, code: "5153", viewToken: VIEW_TOKEN });
      throw new Error("예상치 못한 호출");
    };
    const old = baseItem();
    old.queuedAt = Date.now() - 30000;
    old.pendingSync = false;
    Dgr.saveItem(old);

    const done = await Dgr.flushPending();
    assert.equal(done, 1);
    assert.equal(calls.filter((c) => bodyAction(c) === "add").length, 1, "직접 add 재전송");
    assert.equal(calls[0].url, SYNC_ENDPOINT, "flushPending 재전송은 직접 경로");
    const saved = storedItem(storage, REQ_ID);
    assert.equal(saved.pendingSync, false);
    assert.equal(saved.queuedAt, undefined);
  }

  /* 최근 항목(접수 1초 전) → 아직 유예 시간이라 아무것도 보내지 않는다 */
  {
    const { Dgr, env } = makeShared();
    const calls = [];
    env.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), body: init.body ? String(init.body) : "" });
      throw new Error("호출되면 안 된다");
    };
    const recent = baseItem();
    recent.queuedAt = Date.now() - 1000;
    recent.pendingSync = false;
    Dgr.saveItem(recent);
    const done = await Dgr.flushPending();
    assert.equal(done, 0);
    assert.equal(calls.length, 0);
  }

  /* 이미 시트에 있으면 queuedAt 만 정리 */
  {
    const { Dgr, storage, env } = makeShared();
    env.fetch = async () =>
      jsonResponse({ ok: true, code: "5153", title: "t", toRegion: "대구광역시 북구", status: "waiting", reason: "", createdAt: "", updatedAt: 1 });
    const old = baseItem();
    old.queuedAt = Date.now() - 30000;
    old.pendingSync = false;
    Dgr.saveItem(old);
    const done = await Dgr.flushPending();
    assert.equal(done, 0);
    assert.equal(storedItem(storage, REQ_ID).queuedAt, undefined);
  }
});

test("index.html: 방금 queued 접수된 ?t= 조회의 일시적 not_found 는 삭제 안내 대신 '확인 중' + 곧 재확인", () => {
  assert.ok(indexHtml.includes("shared.js?v=20270101-45"));
  assert.ok(indexHtml.includes("QUEUED_LOOKUP_GRACE_MS"));
  assert.ok(indexHtml.includes("lookupRecentlyQueued()"));
  assert.ok(indexHtml.includes("scheduleLookupGraceRetry()"));
  assert.ok(indexHtml.includes('renderLookupMissing(LOOKUP_MSG_RETRY, "확인 중")'));
  /* 기존 삭제 안내 문구는 그대로 */
  assert.ok(indexHtml.includes("요청을 찾을 수 없어요. 삭제됐거나 주소가 잘못됐을 수 있어요."));
});

/* ================================================================== */
/* v54: Worker POST /tg-webhook — 텔레그램 웹훅 프록시(즉시 200 OK)     */
/* ================================================================== */

const TG_WEBHOOK_URL = WORKER_BASE + "/tg-webhook";
const TG_SECRET = "tg-webhook-secret-for-test-0123456789";
const TG_ENV = { TELEGRAM_WEBHOOK_SECRET: TG_SECRET };

function tgUpdate(over = {}) {
  return {
    update_id: 900001,
    callback_query: {
      id: "74382910",
      from: { id: 7471144928, is_bot: false, first_name: "관리자" },
      message: { message_id: 42, chat: { id: 7471144928, type: "private" }, text: "원본 알림" },
      data: "st:open:req_1798105600000"
    },
    ...over
  };
}
function tgRequest(body, opts = {}) {
  const { method = "POST", secret = TG_SECRET, secretHeader = true, query = "" } = opts;
  const headers = { "Content-Type": "application/json" };
  if (secret !== null && secretHeader) headers["X-Telegram-Bot-Api-Secret-Token"] = secret;
  const init = { method, headers };
  if (method !== "GET" && method !== "HEAD") init.body = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(TG_WEBHOOK_URL + query, init);
}

test("Worker /tg-webhook: 시크릿 헤더 없음 401 · 틀림 403 · Secret 미설정 500 — Apps Script 전달 없음", async () => {
  const calls = stubFetch(async () => jsonResponse({ ok: true }));
  try {
    const noSecret = await worker.fetch(tgRequest(tgUpdate(), { secret: null }), TG_ENV, makeCtx());
    assert.equal(noSecret.status, 401);
    const wrong = await worker.fetch(tgRequest(tgUpdate(), { secret: "wrong-secret-wrong-secret-000000" }), TG_ENV, makeCtx());
    assert.equal(wrong.status, 403);
    const notConfigured = await worker.fetch(tgRequest(tgUpdate()), {}, makeCtx());
    assert.equal(notConfigured.status, 500);
    assert.equal((await notConfigured.json()).error, "tg_webhook_not_configured");
    /* 쿼리 시크릿(?secret=)은 헤더가 없을 때만 허용 · 틀린 쿼리 시크릿은 403 */
    const wrongQuery = await worker.fetch(tgRequest(tgUpdate(), { secret: null, query: "?secret=wrong-secret-000000000000000" }), TG_ENV, makeCtx());
    assert.equal(wrongQuery.status, 403);
    assert.equal(calls.length, 0, "인증 실패는 Apps Script 로 전달하지 않는다");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker /tg-webhook: 시크릿 통과 → 즉시 200 OK · Apps Script /exec?tg_secret= 로 ctx.waitUntil 원문 그대로 전달 · 로그에 시크릿·내용 미노출", async () => {
  let origLog = console.log;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const calls = stubFetch(async () => gate);
  const lines = [];
  origLog = console.log;
  console.log = (...args) => lines.push(args.map(String).join(" "));
  try {
    const body = tgUpdate();
    const ctx = makeCtx();
    const res = await worker.fetch(tgRequest(body), TG_ENV, ctx);

    /* 업스트림 응답을 아직 주지 않았는데도 200 OK 가 먼저 나와야 한다(302 재시도 차단). */
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "ok");
    assert.equal(res.headers.get("Cache-Control"), "no-store");

    assert.equal(ctx.tasks.length, 1, "전달 작업은 ctx.waitUntil 에 맡긴다");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, submitTest.DEFAULT_SYNC_ENDPOINT + "?tg_secret=" + encodeURIComponent(TG_SECRET));
    assert.equal(calls[0].method, "POST");
    assert.equal(JSON.parse(calls[0].body).update_id, 900001, "update 원문을 그대로 전달한다");
    assert.equal(JSON.parse(calls[0].body).callback_query.data, "st:open:req_1798105600000");

    release(jsonResponse({ ok: true, id: "req_1798105600000", status: "opened", duplicate: false }));
    const forwarded = await ctx.tasks[0];
    assert.equal(forwarded, true);

    /* 로그에는 시크릿·update 내용·chat id 를 남기지 않는다 */
    const joined = lines.join("\n");
    assert.ok(joined.includes("tg_webhook_forward"));
    assert.ok(!joined.includes(TG_SECRET));
    assert.ok(!joined.includes("7471144928"));
    assert.ok(!joined.includes("req_1798105600000"));
  } finally {
    console.log = origLog;
    globalThis.fetch = realFetch;
  }
});

test("Worker /tg-webhook: ?secret= 쿼리 시크릿 허용 · GET 405 · 잘못된 JSON 400 · 64KB 초과 413", async () => {
  const calls = stubFetch(async () => jsonResponse({ ok: true }));
  try {
    const ctx = makeCtx();
    const queryOk = await worker.fetch(tgRequest(tgUpdate(), { secret: null, query: "?secret=" + encodeURIComponent(TG_SECRET) }), TG_ENV, ctx);
    assert.equal(queryOk.status, 200);
    assert.equal(ctx.tasks.length, 1);
    await ctx.tasks[0];

    const getRes = await worker.fetch(new Request(TG_WEBHOOK_URL, { method: "GET" }), TG_ENV, makeCtx());
    assert.equal(getRes.status, 405);

    const badJson = await worker.fetch(tgRequest("{not json"), TG_ENV, makeCtx());
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).error, "invalid_json");

    const arr = await worker.fetch(tgRequest("[1,2,3]"), TG_ENV, makeCtx());
    assert.equal(arr.status, 400);

    const big = await worker.fetch(tgRequest(JSON.stringify({ update_id: 1, pad: "x".repeat(70 * 1024) })), TG_ENV, makeCtx());
    assert.equal(big.status, 413);
    assert.equal(calls.length, 1, "검증 실패 요청은 전달하지 않는다");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker forwardTelegramUpdate: busy·5xx·네트워크 오류는 한 번 더 시도 · unauthorized·duplicate 응답 처리", async () => {
  const seen = [];
  let mode = "busy_then_ok";
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), body: String(init.body || "") });
    if (mode === "busy_then_ok") {
      return seen.length === 1 ? jsonResponse({ ok: false, error: "busy" }) : jsonResponse({ ok: true, duplicate: true });
    }
    if (mode === "unauthorized") return jsonResponse({ ok: false, error: "unauthorized" });
    if (mode === "network") throw new TypeError("network down");
    if (mode === "500_then_ok") return seen.length === 1 ? new Response("oops", { status: 503 }) : jsonResponse({ ok: true });
    return jsonResponse({ ok: true });
  };
  try {
    const opts = { timeoutMs: 500, retryDelayMs: 0 };
    const secret = "s3cr3t-forward-value-1234567890";
    /* busy → 한 번 더 시도 → duplicate_ok 도 성공으로 본다 */
    seen.length = 0;
    mode = "busy_then_ok";
    assert.equal(await tgWebhookTest.forwardTelegramUpdate("https://script.google.com/macros/s/AKfycbTEST/exec", secret, JSON.stringify(tgUpdate()), opts), true);
    assert.equal(seen.length, 2);
    assert.equal(seen[0].url, "https://script.google.com/macros/s/AKfycbTEST/exec?tg_secret=" + encodeURIComponent(secret));
    /* unauthorized 같은 거절은 재시도하지 않는다 */
    seen.length = 0;
    mode = "unauthorized";
    assert.equal(await tgWebhookTest.forwardTelegramUpdate("https://script.google.com/macros/s/AKfycbTEST/exec", secret, JSON.stringify(tgUpdate()), opts), false);
    assert.equal(seen.length, 1);
    /* 네트워크 오류는 두 번 시도 뒤 포기 */
    seen.length = 0;
    mode = "network";
    assert.equal(await tgWebhookTest.forwardTelegramUpdate("https://script.google.com/macros/s/AKfycbTEST/exec", secret, JSON.stringify(tgUpdate()), opts), false);
    assert.equal(seen.length, 2);
    /* 5xx → 한 번 더 시도 */
    seen.length = 0;
    mode = "500_then_ok";
    assert.equal(await tgWebhookTest.forwardTelegramUpdate("https://script.google.com/macros/s/AKfycbTEST/exec", secret, JSON.stringify(tgUpdate()), opts), true);
    assert.equal(seen.length, 2);
    /* 이미 ? 쿼리가 있는 SYNC_ENDPOINT 에는 & 로 붙인다 */
    seen.length = 0;
    mode = "ok";
    await tgWebhookTest.forwardTelegramUpdate("https://script.google.com/macros/s/AKfycbTEST/exec?x=1", secret, JSON.stringify(tgUpdate()), opts);
    assert.ok(seen[0].url.includes("?x=1&tg_secret="));
  } finally {
    globalThis.fetch = realFetch;
  }
});
