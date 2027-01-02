/* v56: 대리인 보드(helper.html) 브라우저 웹 푸시 알림 단위·통합 테스트.
   - helper.html 정적 검사(브라우저 알림 버튼 문구·상태·iOS 안내·전용 구독 액션·토큰 비저장·문법)
   - Apps Script Code.gs(모의 시트·Worker·텔레그램):
       helper_push_subscribe / helper_push_unsubscribe — helperToken(?k=)·Google ID 토큰 인증,
       활성 role=helper 행만(관리자·대기·비활성 토큰 거부), 상수 시간 비교 경로, 대리인별 구독 격리,
       `푸시구독` 탭 저장(토큰 미저장), 응답·로그에 비밀값 미노출
       add 완료 시 반경 8km·담당 지역 매칭(notifyPush_)으로 대리인·관리자 구독에만 발송하고
       텔레그램과 각자 독립적으로 동작(한 채널 실패가 다른 채널·add 응답을 막지 않음), 만료(404/410) 구독 정리
   - Cloudflare Worker POST /push/send — 무인증 401/403, 410 만료 endpoint 수집, 외부 URL 차단
   실행: node --test tests/helper-webpush.test.mjs (의존성 없음 · Node 18+) */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codeGs = fs.readFileSync(path.join(ROOT, "sync", "Code.gs"), "utf8");
const helperHtml = fs.readFileSync(path.join(ROOT, "helper.html"), "utf8");
const sharedJs = fs.readFileSync(path.join(ROOT, "shared.js"), "utf8");
const swJs = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");

/* ---------- Apps Script Code.gs 를 VM 에 올린다(순수 함수 + 모의 서비스) ---------- */
const gasLogs = [];
const gasConsole = {
  log: (...a) => gasLogs.push(a.map(String).join(" ")),
  warn: (...a) => gasLogs.push(a.map(String).join(" ")),
  error: (...a) => gasLogs.push(a.map(String).join(" "))
};
const gasCtx = {
  console: gasConsole, URL, JSON, Math, Date, Number, String, Object, Array, RegExp,
  encodeURIComponent, decodeURIComponent, isFinite, parseInt, parseFloat
};
gasCtx.globalThis = gasCtx;
vm.createContext(gasCtx);
vm.runInContext(codeGs, gasCtx, { filename: "Code.gs" });

const HELPER_URL = "https://junghan1121.github.io/danggeun-buy-code/helper.html";
const CLIENT_ID = "client-id-test.apps.googleusercontent.com";
const MINIAPP_KEY = "M".repeat(32);
const PUSH_SECRET = "push-shared-secret-for-test-only";
const BOT_TOKEN = "123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ";
const GROUP_CHAT = "7471144928";
const TOKEN_1 = "H".repeat(40); /* helper1 · 대구 북구 · 활성 */
const TOKEN_2 = "K".repeat(40); /* helper2 · 부산 해운대구 · 활성 */
const TOKEN_3 = "P".repeat(40); /* helper3 · 서울 강남구 · 활성 */
const TOKEN_PENDING = "Q".repeat(40);
const TOKEN_INACTIVE = "N".repeat(40);
const TOKEN_ADMIN = "A".repeat(40);
const EP1 = "https://fcm.googleapis.com/fcm/send/helper1-device-a";
const EP1B = "https://fcm.googleapis.com/fcm/send/helper1-device-b";
const EP2 = "https://fcm.googleapis.com/fcm/send/helper2-device";
const EP3 = "https://fcm.googleapis.com/fcm/send/helper3-device";
const EPA = "https://fcm.googleapis.com/fcm/send/admin-device";
const P256DH = "B".repeat(87);
const AUTH = "a".repeat(22);

const gasState = {
  props: {}, calls: [], sheets: {}, order: [], lockBusy: false, uuidSeq: 0, msgSeq: 200,
  tokeninfoEmail: "", pushResponse: { code: 200, body: { ok: true, sent: 0, failed: 0, expiredEndpoints: [] } },
  pushThrow: false, telegramThrow: false
};

function makeSheet(name, data) {
  const sh = {
    name,
    data: data.map((r) => r.slice()),
    getName() { return name; },
    getLastRow() { return sh.data.length; },
    getLastColumn() { return sh.data.reduce((m, r) => Math.max(m, r.length), 0); },
    getMaxColumns() { return Math.max(17, sh.getLastColumn()); },
    insertColumnsAfter() {},
    setFrozenRows() {},
    getRange(row, col, numRows = 1, numCols = 1) {
      const ensure = (r, c) => {
        while (sh.data.length < r) sh.data.push([]);
        const line = sh.data[r - 1];
        while (line.length < c) line.push("");
        return line;
      };
      return {
        getValue() { return (sh.data[row - 1] || [])[col - 1]; },
        getValues() {
          const out = [];
          for (let r = row; r < row + numRows; r++) {
            const line = [];
            for (let c = col; c < col + numCols; c++) line.push((sh.data[r - 1] || [])[c - 1]);
            out.push(line);
          }
          return out;
        },
        setValue(v) { ensure(row, col)[col - 1] = v; return this; },
        setNumberFormat() { return this; },
        setValues(vals) {
          for (let i = 0; i < vals.length; i++) {
            for (let j = 0; j < vals[i].length; j++) ensure(row + i, col + j)[col + j - 1] = vals[i][j];
          }
          return this;
        }
      };
    },
    appendRow(r) { sh.data.push(r.slice()); },
    deleteRow(r) { sh.data.splice(r - 1, 1); }
  };
  return sh;
}

gasCtx.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (Object.prototype.hasOwnProperty.call(gasState.props, k) ? gasState.props[k] : null),
    setProperty: (k, v) => { gasState.props[k] = String(v); },
    deleteProperty: (k) => { delete gasState.props[k]; }
  })
};
gasCtx.LockService = {
  getScriptLock: () => ({ tryLock: () => !gasState.lockBusy, releaseLock: () => {} })
};
gasCtx.Utilities = {
  formatDate: () => "",
  getUuid: () => {
    gasState.uuidSeq++;
    return "abcdef" + gasState.uuidSeq.toString(16).padStart(2, "0") + "-2222-4333-8444-555555555555";
  },
  computeHmacSha256Signature: () => []
};
gasCtx.ContentService = {
  MimeType: { JSON: "application/json", JAVASCRIPT: "application/javascript" },
  createTextOutput: (s) => ({ _s: s, setMimeType() { return this; }, getContent() { return this._s; } })
};
gasCtx.SpreadsheetApp = {
  openById: () => ({
    getSheets: () => gasState.order.map((n) => gasState.sheets[n]),
    getSheetByName: (n) => gasState.sheets[n] || null,
    insertSheet: (n) => {
      const sh = makeSheet(n, []);
      gasState.sheets[n] = sh;
      gasState.order.push(n);
      return sh;
    }
  })
};
gasCtx.UrlFetchApp = {
  fetch: (url, opts) => {
    const u = String(url);
    const rec = { url: u, method: (opts && opts.method) || "get", headers: (opts && opts.headers) || {} };
    try { rec.payload = opts && opts.payload ? JSON.parse(opts.payload) : null; } catch (e) { rec.payload = opts ? opts.payload : null; }
    gasState.calls.push(rec);
    if (u.indexOf("oauth2.googleapis.com/tokeninfo") >= 0) {
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          aud: CLIENT_ID,
          iss: "accounts.google.com",
          email: gasState.tokeninfoEmail,
          email_verified: "true",
          exp: Math.floor(Date.now() / 1000) + 3600
        })
      };
    }
    if (/\/sendMessage$/.test(u)) {
      if (gasState.telegramThrow) throw new Error("telegram_down");
      const mid = ++gasState.msgSeq;
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true, result: { message_id: mid, chat: { id: Number(GROUP_CHAT) } } }) };
    }
    if (u === gasCtx.PUSH_WORKER_URL) {
      if (gasState.pushThrow) throw new Error("worker_down");
      return { getResponseCode: () => gasState.pushResponse.code, getContentText: () => JSON.stringify(gasState.pushResponse.body) };
    }
    return { getResponseCode: () => 200, getContentText: () => "{}" };
  }
};

/* ---------- 테스트 도우미 ---------- */
function permRow(email, role, name, regions, active, token) {
  return [email, role, name, regions, active, "", "8", token];
}
function subRow(email, endpoint, now = Date.now()) {
  return [email, endpoint, P256DH, AUTH, now];
}
function subscription(endpoint) {
  return { endpoint, keys: { p256dh: P256DH, auth: AUTH } };
}
function resetEnv(opts = {}) {
  gasState.props = Object.assign({
    GOOGLE_CLIENT_ID: CLIENT_ID,
    MINIAPP_ADMIN_KEY: MINIAPP_KEY,
    PUSH_SHARED_SECRET: PUSH_SECRET,
    VAPID_PUBLIC_KEY: "test-public-key"
  }, opts.props || {});
  if (opts.telegram) {
    gasState.props.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
    gasState.props.TELEGRAM_CHAT_ID = GROUP_CHAT;
  }
  gasState.calls = [];
  gasLogs.length = 0;
  gasState.lockBusy = false;
  gasState.uuidSeq = 0;
  gasState.msgSeq = 200;
  gasState.tokeninfoEmail = "";
  gasState.pushThrow = false;
  gasState.telegramThrow = false;
  gasState.pushResponse = { code: 200, body: { ok: true, sent: 0, failed: 0, expiredEndpoints: [] } };
  gasState.sheets = {
    "시트1": makeSheet("시트1", [gasCtx.HEADERS.slice()]),
    "권한": makeSheet("권한", [
      ["email", "role", "name", "regions", "active", "updatedAt", "radiusKm", "helperToken"],
      permRow("helper1@example.com", "helper", "홍대구", "대구 북구", "1", TOKEN_1),
      permRow("helper2@example.com", "helper", "김해운", "부산 해운대구", "1", TOKEN_2),
      permRow("helper3@example.com", "helper", "박강남", "서울 강남구", "1", TOKEN_3),
      permRow("pending@example.com", "pending", "대기자", "대구 중구", "FALSE", TOKEN_PENDING),
      permRow("inactive@example.com", "helper", "꺼짐", "대구 달서구", "0", TOKEN_INACTIVE),
      permRow("admin@example.com", "admin", "관리자", "*", "1", TOKEN_ADMIN)
    ])
  };
  gasState.order = ["시트1", "권한"];
}
function addPushSheet(rows) {
  gasState.sheets["푸시구독"] = makeSheet("푸시구독", [gasCtx.PUSH_HEADERS.slice(), ...rows]);
  gasState.order.push("푸시구독");
}
function outJson(out) { return JSON.parse(out.getContent()); }
function postAction(body) { return outJson(gasCtx.doPost({ parameter: {}, postData: { contents: JSON.stringify(body) } })); }
function pushRows() { const sh = gasState.sheets["푸시구독"]; return sh ? sh.data.slice(1) : []; }
function pushWorkerCalls() { return gasState.calls.filter((c) => c.url === gasCtx.PUSH_WORKER_URL); }
function telegramCalls() { return gasState.calls.filter((c) => /\/sendMessage$/.test(c.url)); }

/* =====================================================================
   0. 문법 검사
   ===================================================================== */
test("vm.Script 문법 검사: Code.gs · shared.js · sw.js · helper.html inline script", () => {
  assert.doesNotThrow(() => new vm.Script(codeGs, { filename: "Code.gs" }));
  assert.doesNotThrow(() => new vm.Script(sharedJs, { filename: "shared.js" }));
  assert.doesNotThrow(() => new vm.Script(swJs, { filename: "sw.js" }));
  const scripts = [...helperHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1, "helper.html inline script must exist");
  scripts.forEach((src, i) => {
    assert.doesNotThrow(() => new vm.Script(src, { filename: "helper.html#script" + i }));
  });
});

/* =====================================================================
   1. helper.html 정적 검사 — 버튼·상태·안내·보안
   ===================================================================== */
test("helper.html: 알림 두 버튼(텔레그램 알림 켜기·브라우저 알림)이 목록 아래 한 줄에 나란히 서고 권한 거부 안내는 누를 때만 보여 준다 (v60)", () => {
  /* v60: 텔레그램 알림 켜기(#btn-tg-link)를 상단 신원 줄에서 요청 목록 아래 .push-row 로 옮겨 브라우저 알림 옆에 나란히 둔다. */
  const identityStart = helperHtml.indexOf('<div class="identity-row" id="identity-row">');
  const identityEnd = helperHtml.indexOf("</div>", identityStart);
  const identityRow = helperHtml.slice(identityStart, identityEnd);
  assert.ok(identityStart > 0 && !identityRow.includes('id="btn-tg-link"'), "btn-tg-link must not sit in the identity row any more");
  const listIdx = helperHtml.indexOf('id="request-list"');
  const rowIdx = helperHtml.indexOf('<div class="push-row" id="push-row">');
  const rowEnd = helperHtml.indexOf("</div>", rowIdx);
  const pushRow = helperHtml.slice(rowIdx, rowEnd);
  const tgIdx = helperHtml.indexOf('id="btn-tg-link"');
  const pushIdx = helperHtml.indexOf('id="btn-push"');
  assert.ok(rowIdx > listIdx && tgIdx > rowIdx && pushIdx > tgIdx, "btn-tg-link and btn-push must sit side by side inside .push-row below the request list");
  assert.ok(pushRow.includes('id="btn-tg-link"') && pushRow.includes('id="btn-push"') && pushRow.includes('id="push-hint"'), "both alert controls and the hint belong to .push-row");
  assert.ok(helperHtml.includes('<a class="tg-link-btn hidden" id="btn-tg-link" target="_blank" rel="noopener noreferrer">텔레그램 알림 켜기</a>'));
  assert.ok(!helperHtml.includes('>텔레그램 알림 연결</a>'), "the old label must be renamed to 텔레그램 알림 켜기");
  assert.ok(helperHtml.includes('id="btn-push" aria-pressed="false" data-state="off">브라우저 알림 켜기</button>'));
  /* v60: 한 줄 나란히 배치(flex-wrap · gap 8px) + 텔레그램 pill 은 30px · 11.5px/600 틸 강조 테두리 */
  assert.ok(helperHtml.includes(".push-row {\n    display: flex;\n    flex-wrap: wrap;\n    gap: 8px;\n    align-items: center;"));
  const tgCssStart = helperHtml.indexOf(".tg-link-btn {");
  const tgCss = helperHtml.slice(tgCssStart, helperHtml.indexOf("}", tgCssStart));
  for (const needle of ["border: 1px solid var(--teal-border);", "font-size: 11.5px;", "font-weight: 600;", "min-height: 30px;"]) {
    assert.ok(tgCss.includes(needle), ".tg-link-btn missing: " + needle);
  }
  for (const needle of [
    "브라우저 알림 켜짐", "브라우저 알림 꺼짐",
    "브라우저 설정에서 알림을 허용해 주세요. (텔레그램 알림을 쓰셔도 돼요)",
    "이 브라우저에서는 브라우저 알림을 지원하지 않아요.",
    "아이폰은 공유 → 홈 화면에 추가 후 켜실 수 있어요.",
    'data-state', 'aria-pressed'
  ]) {
    assert.ok(helperHtml.includes(needle), "helper.html missing: " + needle);
  }
  /* v59: 초기 로드에서는 권한 거부 안내를 띄우지 않는다 — 거부 상태를 판정한 뒤 setPushHint("")만 호출. */
  assert.ok(!helperHtml.includes("알림 권한이 거부돼 있어요"), "denied warning must not stay in the page copy");
  const refreshStart = helperHtml.indexOf("async function refreshPushUi");
  const deniedBranch = helperHtml.slice(helperHtml.indexOf('if (Notification.permission === "denied") {', refreshStart), helperHtml.indexOf("try {", refreshStart));
  assert.ok(deniedBranch.includes('setPushHint("")'), "denied state must render quietly on load");
  assert.ok(helperHtml.includes("function showPushGuide()"));
  assert.ok(helperHtml.includes('if (pushState === "denied" || pushState === "ios" || pushState === "unsupported")'));
});

test("helper.html: 대리인 전용 구독 액션(helper_push_*)을 쓰고 helperToken 을 저장소·클릭 주소로 남기지 않는다", () => {
  assert.ok(helperHtml.includes('action: "helper_push_subscribe"'));
  assert.ok(helperHtml.includes('action: "helper_push_unsubscribe"'));
  assert.ok(helperHtml.includes('res.error === "unknown_action"'), "구 배포 Script 폴백이 있어야 한다");
  assert.ok(helperHtml.includes('"push_subscribe"'));
  const start = helperHtml.indexOf("v17: 대리인 웹 푸시 알림");
  const end = helperHtml.indexOf("wiring: filter chips");
  assert.ok(start > 0 && end > start);
  const section = helperHtml.slice(start, end);
  assert.ok(!/localStorage|sessionStorage/.test(section), "푸시 코드는 토큰을 저장소에 남기지 않는다");
  assert.ok(!/\.innerHTML\s*=/.test(section), "푸시 상태 문구는 textContent 로만 그린다");
  assert.ok(section.includes("Dgr.getHelperToken()"), "?k= 모드는 메모리의 helperToken 으로 서버 인증한다");
  /* 알림 클릭 주소는 서버(notifyPush_)가 HELPER_URL 로만 만든다 — helperToken 을 URL 에 넣지 않는다. */
  assert.ok(!/helper\.html\?k=/.test(codeGs.split("function notifyPush_")[1].split("function notifyBuyerPush_")[0]),
    "대리인 푸시 payload URL 에 helperToken 을 넣지 않는다");
});

/* =====================================================================
   2. helper_push_subscribe — 서버 인증·저장
   ===================================================================== */
test("helper_push_subscribe: 인증 없음 · 잘못된 토큰 · 관리자/대기/비활성 행 토큰은 모두 거부(저장 0)", () => {
  resetEnv();
  for (const body of [
    { action: "helper_push_subscribe", subscription: subscription(EP1) },
    { action: "helper_push_subscribe", helperToken: "X".repeat(40), subscription: subscription(EP1) },
    { action: "helper_push_subscribe", helperToken: "short", subscription: subscription(EP1) },
    { action: "helper_push_subscribe", helperToken: TOKEN_ADMIN, subscription: subscription(EP1) },
    { action: "helper_push_subscribe", helperToken: TOKEN_PENDING, subscription: subscription(EP1) },
    { action: "helper_push_subscribe", helperToken: TOKEN_INACTIVE, subscription: subscription(EP1) },
    { action: "helper_push_subscribe", adminKey: MINIAPP_KEY, subscription: subscription(EP1) }
  ]) {
    const res = postAction(body);
    assert.equal(res.ok, false, "must reject: " + JSON.stringify(body).slice(0, 90));
    assert.equal(res.error, "unauthorized");
  }
  assert.equal(gasState.sheets["푸시구독"], undefined, "인증 실패 시 시트를 만들거나 쓰지 않는다");
  assert.equal(pushRows().length, 0);
});

test("helper_push_subscribe: ?k= helperToken(활성 role=helper)으로 구독 저장 · upsert · 응답에 토큰·키 미노출", () => {
  resetEnv();
  const res = postAction({ action: "helper_push_subscribe", helperToken: TOKEN_1, subscription: subscription(EP1) });
  assert.equal(res.ok, true);
  assert.equal(res.subscribed, true);
  const raw = JSON.stringify(res);
  assert.ok(!raw.includes(TOKEN_1), "응답에 helperToken 이 새면 안 된다");
  assert.ok(!raw.includes(EP1) && !raw.includes(P256DH) && !raw.includes(AUTH), "응답에 endpoint·키를 돌려주지 않는다");

  const rows = pushRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], "helper1@example.com", "구독은 토큰이 아니라 대리인 이메일로 묶는다");
  assert.equal(rows[0][1], EP1);
  assert.ok(!JSON.stringify(gasState.sheets["푸시구독"].data).includes(TOKEN_1), "시트에 helperToken 을 저장하지 않는다");

  /* 같은 email+endpoint 재구독은 행을 늘리지 않고 키·시각만 갱신(upsert) */
  const before = rows.length;
  const again = postAction({
    action: "helper_push_subscribe", helperToken: TOKEN_1,
    subscription: { endpoint: EP1, keys: { p256dh: "C".repeat(87), auth: "b".repeat(22) } }
  });
  assert.equal(again.ok, true);
  assert.equal(pushRows().length, before);
  assert.equal(pushRows()[0][2], "C".repeat(87));

  /* 잘못된 구독(비허용 호스트·짧은 키)은 저장하지 않는다 */
  const badHost = postAction({ action: "helper_push_subscribe", helperToken: TOKEN_1, subscription: subscription("https://evil.example/fcm/send/x") });
  assert.equal(badHost.ok, false);
  assert.equal(badHost.error, "invalid_subscription");
  const badKey = postAction({ action: "helper_push_subscribe", helperToken: TOKEN_1, subscription: { endpoint: EP1B, keys: { p256dh: "short", auth: "x" } } });
  assert.equal(badKey.ok, false);
  assert.equal(badKey.error, "invalid_subscription");
});

test("helper_push_subscribe: Google ID 토큰(로그인 모드)도 활성 대리인만 허용 · 다른 사람 구독은 해제되지 않는다", () => {
  resetEnv();
  /* helper2(활성) — id_token 경로 */
  gasState.tokeninfoEmail = "helper2@example.com";
  const googleSub = postAction({ action: "helper_push_subscribe", id_token: "fake-google-id-token", subscription: subscription(EP2) });
  assert.equal(googleSub.ok, true, JSON.stringify(googleSub));
  /* helper1 — helperToken 경로 */
  const tokSub = postAction({ action: "helper_push_subscribe", helperToken: TOKEN_1, subscription: subscription(EP1) });
  assert.equal(tokSub.ok, true);
  assert.deepEqual(pushRows().map((r) => r[0]).sort(), ["helper1@example.com", "helper2@example.com"]);

  /* helper1 이 helper2 의 endpoint 를 해제하려 해도 helper2 행은 그대로 */
  const cross = postAction({ action: "helper_push_unsubscribe", helperToken: TOKEN_1, endpoint: EP2 });
  assert.equal(cross.ok, true);
  assert.ok(pushRows().some((r) => r[0] === "helper2@example.com" && r[1] === EP2), "다른 대리인의 구독은 지워지지 않는다");

  /* 자기 endpoint 는 지워진다 */
  const own = postAction({ action: "helper_push_unsubscribe", helperToken: TOKEN_1, endpoint: EP1 });
  assert.equal(own.ok, true);
  assert.ok(!pushRows().some((r) => r[0] === "helper1@example.com"));
  assert.ok(pushRows().some((r) => r[0] === "helper2@example.com" && r[1] === EP2));

  /* 허용되지 않은 이메일은 forbidden_email, 잘못된 토큰은 unauthorized */
  gasState.tokeninfoEmail = "stranger@example.com";
  const forbidden = postAction({ action: "helper_push_subscribe", id_token: "fake-google-id-token", subscription: subscription(EP3) });
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.error, "forbidden_email");
  /* helperToken 이 함께 오면 그것만 검증한다(무효면 유효한 id_token 이 있어도 unauthorized) */
  gasState.tokeninfoEmail = "helper2@example.com";
  const mixed = postAction({ action: "helper_push_subscribe", id_token: "fake-google-id-token", helperToken: "Z".repeat(40), subscription: subscription(EP3) });
  assert.equal(mixed.ok, false);
  assert.equal(mixed.error, "unauthorized");
});

/* =====================================================================
   3. 새 요청 알림 발송 — 8km 매칭 · 텔레그램 공존 · 만료 정리
   ===================================================================== */
function baseItem(over = {}) {
  return Object.assign({
    id: "req_1798800000001",
    code: "5147",
    ts: Date.now(),
    createdAt: "1/1 12:00",
    title: "혼다 CG125 19년식",
    price: "5,000원",
    link: "https://www.daangn.com/kr/buy-sell/honda-cg125-1234",
    toRegion: "대구광역시 북구 산격동",
    source: "buyer"
  }, over);
}

test("add 완료: 담당(반경 8km) 활성 대리인·관리자 구독에만 웹 푸시 + 텔레그램 동시 발송, 만료 endpoint 정리", () => {
  resetEnv({ telegram: true });
  addPushSheet([
    subRow("helper1@example.com", EP1),
    subRow("helper1@example.com", EP1B),
    subRow("helper2@example.com", EP2),   /* 부산 해운대구 — 대구 북구 요청과 8km 밖 */
    subRow("helper3@example.com", EP3),   /* 서울 강남구 — 담당 아님 */
    subRow("admin@example.com", EPA)      /* 관리자 — 항상 대상 */
  ]);
  gasState.pushResponse = { code: 200, body: { ok: true, sent: 2, failed: 1, expiredEndpoints: [EP1] } };

  const res = postAction({ action: "add", item: baseItem() });
  assert.equal(res.ok, true);
  assert.equal(res.code, "5147");

  /* 웹 푸시 1회 — helper1 두 기기 + 관리자 1대 = 3개 구독만(helper2·helper3 제외) */
  const pushes = pushWorkerCalls();
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].headers["X-Push-Secret"], PUSH_SECRET);
  const sentEndpoints = pushes[0].payload.subscriptions.map((s) => s.endpoint).sort();
  assert.deepEqual(sentEndpoints, [EPA, EP1, EP1B].sort());
  const payload = pushes[0].payload.payload;
  assert.ok(payload.title.includes("5147"), "제목에 4자리 구매코드");
  assert.ok(payload.body.includes("혼다 CG125 19년식"), "본문에 상품명");
  assert.ok(payload.body.includes("5,000원"), "본문에 가격");
  assert.ok(payload.body.includes("대구광역시 북구"), "본문에 판매 지역");
  assert.equal(payload.url, HELPER_URL, "클릭하면 helper.html — helperToken 을 URL 에 넣지 않는다");
  assert.ok(!JSON.stringify(pushes[0]).includes(TOKEN_1) && !JSON.stringify(pushes[0]).includes(TOKEN_ADMIN), "요청에 helperToken 미노출");

  /* 텔레그램도 같은 날 별도로 발송(공용 방에는 helperToken 금지) */
  const tg = telegramCalls();
  assert.equal(tg.length, 1);
  assert.equal(tg[0].payload.chat_id, GROUP_CHAT);
  assert.ok(!JSON.stringify(tg[0]).includes(TOKEN_1) && !JSON.stringify(tg[0]).includes(TOKEN_ADMIN));

  /* 410/404 만료 endpoint(EP1) 행만 정리 — 다른 기기·다른 대리인 구독은 유지 */
  const left = pushRows().map((r) => r[1]).sort();
  assert.deepEqual(left, [EPA, EP1B, EP2, EP3].sort());
});

test("알림 채널 독립성: 웹 푸시가 실패해도 텔레그램·add 는 성공하고, 텔레그램이 실패해도 웹 푸시·add 는 성공한다", () => {
  /* (1) Worker 장애 */
  resetEnv({ telegram: true });
  addPushSheet([subRow("helper1@example.com", EP1)]);
  gasState.pushThrow = true;
  const r1 = postAction({ action: "add", item: baseItem({ id: "req_1798800000002", code: "5201" }) });
  assert.equal(r1.ok, true, "웹 푸시 실패가 add 응답을 막지 않는다");
  assert.equal(telegramCalls().length, 1, "웹 푸시가 실패해도 텔레그램은 발송된다");

  /* (2) 텔레그램 장애 */
  resetEnv({ telegram: true });
  addPushSheet([subRow("helper1@example.com", EP1)]);
  gasState.telegramThrow = true;
  const r2 = postAction({ action: "add", item: baseItem({ id: "req_1798800000003", code: "5202" }) });
  assert.equal(r2.ok, true, "텔레그램 실패가 add 응답을 막지 않는다");
  assert.equal(pushWorkerCalls().length, 1, "텔레그램이 실패해도 웹 푸시는 발송된다");

  /* (3) Worker 500 + 텔레그램 정상 → add 성공 */
  resetEnv({ telegram: true });
  addPushSheet([subRow("helper1@example.com", EP1)]);
  gasState.pushResponse = { code: 500, body: { ok: false, error: "push_not_configured" } };
  const r3 = postAction({ action: "add", item: baseItem({ id: "req_1798800000004", code: "5203" }) });
  assert.equal(r3.ok, true);
  assert.equal(telegramCalls().length, 1);
  assert.ok(pushRows().length === 1, "실패 응답에서는 구독을 지우지 않는다");
});

test("발송 로그에 helperToken·PUSH_SHARED_SECRET 원문이 남지 않는다", () => {
  resetEnv({ telegram: true });
  addPushSheet([subRow("helper1@example.com", EP1)]);
  gasState.pushThrow = true;
  gasState.telegramThrow = true;
  const res = postAction({ action: "add", item: baseItem({ id: "req_1798800000005", code: "5204" }) });
  assert.equal(res.ok, true);
  const logs = gasLogs.join("\n");
  assert.ok(!logs.includes(TOKEN_1) && !logs.includes(TOKEN_ADMIN) && !logs.includes(PUSH_SECRET) && !logs.includes(BOT_TOKEN),
    "실행 로그에 비밀값·토큰이 남으면 안 된다");
});

/* =====================================================================
   v54: 알림 미연결 대리인 배정 — 관리자 폴백 경고
   ===================================================================== */
function alertCalls() {
  return telegramCalls().filter((c) => c.payload && String(c.payload.text || "").includes("[알림 미연결 대리인 배정]"));
}

test("v54 알림 미연결 폴백: 담당 대리인에게 텔레그램·푸시 채널이 모두 없으면 관리자에게 [알림 미연결 대리인 배정] 경고(활동명·구매코드)", () => {
  resetEnv({ telegram: true }); /* 푸시구독 탭 없음 · helper1 대구 북구 행은 telegramChatId 없음 */
  const res = postAction({ action: "add", item: baseItem({ id: "req_1798800000010", code: "5321" }) });
  assert.equal(res.ok, true, "경고 발송과 무관하게 add 는 성공");
  assert.equal(res.code, "5321");

  /* 일반 새 요청 알림 1통 + 경고 1통 */
  const alerts = alertCalls();
  assert.equal(alerts.length, 1);
  const p = alerts[0].payload;
  assert.equal(p.chat_id, GROUP_CHAT);
  assert.equal(p.parse_mode, "HTML");
  assert.ok(p.text.includes("<b>[알림 미연결 대리인 배정]</b>"));
  assert.ok(p.text.includes("혼다 CG125 19년식"));
  assert.ok(p.text.includes("구매코드 5321"));
  assert.ok(p.text.includes("지역: 대구광역시 북구"));
  assert.ok(p.text.includes("대리인: 홍대구"), "활동명을 담는다");
  assert.ok(p.text.includes("안내문 복사"));
  assert.ok(p.text.includes("연결되지 않아") || p.text.includes("알림을 받지 못해요"));
  /* 이메일·토큰·chat id 는 담지 않는다 */
  assert.ok(!p.text.includes("helper1@example.com"));
  assert.ok(!p.text.includes(TOKEN_1));
  assert.ok(!JSON.stringify(alerts[0]).includes(TOKEN_1));

  /* 같은 요청에 일반 새 요청 알림도 그대로 1통 간다 */
  const plain = telegramCalls().filter((c) => String(c.payload.text || "").includes("[새 바로구매 요청]"));
  assert.equal(plain.length, 1);
  assert.ok(plain[0].payload.text.includes("구매코드: 5321"));
});

test("v54 알림 미연결 폴백: 푸시 구독이 있거나 텔레그램 chat id 가 있으면 경고하지 않는다", () => {
  /* (1) 웹 푸시 구독이 있는 담당 대리인 */
  resetEnv({ telegram: true });
  addPushSheet([subRow("helper1@example.com", EP1)]);
  const r1 = postAction({ action: "add", item: baseItem({ id: "req_1798800000011", code: "5322" }) });
  assert.equal(r1.ok, true);
  assert.equal(alertCalls().length, 0, "웹 푸시로 받을 수 있으면 경고하지 않는다");

  /* (2) telegramChatId 로 이미 연결된 담당 대리인 — 일반 알림은 공용 방 + 1:1 DM 2통, 경고 0 */
  resetEnv({ telegram: true });
  gasState.sheets["권한"] = makeSheet("권한", [
    ["email", "role", "name", "regions", "active", "updatedAt", "radiusKm", "helperToken", "telegramChatId"],
    ["helper1@example.com", "helper", "홍대구", "대구 북구", "1", "", "8", TOKEN_1, "8800112233"]
  ]);
  const r2 = postAction({ action: "add", item: baseItem({ id: "req_1798800000012", code: "5323" }) });
  assert.equal(r2.ok, true);
  assert.equal(alertCalls().length, 0, "텔레그램으로 받을 수 있으면 경고하지 않는다");
  assert.equal(telegramCalls().length, 2, "공용 방 + 대리인 1:1 DM");
});

test("v54 알림 미연결 폴백: 담당 대리인이 없거나 관리자·비활성 행만 있으면 경고하지 않는다 · 여러 미연결 대리인은 한 통에 나열", () => {
  /* (1) 대구 북구 요청 — 담당 활성 대리인은 부산에만 있으면 경고 없음 */
  resetEnv({ telegram: true });
  gasState.sheets["권한"] = makeSheet("권한", [
    ["email", "role", "name", "regions", "active", "updatedAt", "radiusKm", "helperToken"],
    permRow("helper2@example.com", "helper", "김해운", "부산 해운대구", "1", TOKEN_2)
  ]);
  const r1 = postAction({ action: "add", item: baseItem({ id: "req_1798800000013", code: "5324" }) });
  assert.equal(r1.ok, true);
  assert.equal(alertCalls().length, 0);

  /* (2) 관리자(admin)·비활성·대기 행은 경고 대상이 아니다 */
  resetEnv({ telegram: true });
  gasState.sheets["권한"] = makeSheet("권한", [
    ["email", "role", "name", "regions", "active", "updatedAt", "radiusKm", "helperToken"],
    ["admin@example.com", "admin", "관리자", "대구 북구", "1", "", "8", ""],
    permRow("inactive@example.com", "helper", "꺼짐", "대구 북구", "0", TOKEN_INACTIVE),
    permRow("pending@example.com", "pending", "대기자", "대구 북구", "FALSE", TOKEN_PENDING)
  ]);
  const r2 = postAction({ action: "add", item: baseItem({ id: "req_1798800000014", code: "5325" }) });
  assert.equal(r2.ok, true);
  assert.equal(alertCalls().length, 0);

  /* (3) 미연결 활성 대리인 두 명이면 한 통에 활동명을 나열한다 */
  resetEnv({ telegram: true });
  gasState.sheets["권한"] = makeSheet("권한", [
    ["email", "role", "name", "regions", "active", "updatedAt", "radiusKm", "helperToken"],
    permRow("helper1@example.com", "helper", "홍대구", "대구 북구", "1", TOKEN_1),
    permRow("helper2@example.com", "helper", "김중구", "대구 중구", "1", TOKEN_2),
    permRow("helper3@example.com", "helper", "박강남", "서울 강남구", "1", TOKEN_3)
  ]);
  const r3 = postAction({ action: "add", item: baseItem({ id: "req_1798800000015", code: "5326" }) });
  assert.equal(r3.ok, true);
  const alerts = alertCalls();
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].payload.text.includes("대리인: 홍대구, 김중구"), alerts[0].payload.text);
  assert.ok(!alerts[0].payload.text.includes("박강남"), "반경 밖 대리인은 담지 않는다");
});

test("v54 알림 미연결 폴백: 봇 토큰이 없으면 경고를 보내지 않고, 텔레그램 장애에도 add 는 성공한다 · 경고 문구는 HTML 이스케이프", () => {
  /* 봇 미설정 */
  resetEnv(); /* telegram:false → TELEGRAM_BOT_TOKEN 없음 */
  const r1 = postAction({ action: "add", item: baseItem({ id: "req_1798800000016", code: "5327" }) });
  assert.equal(r1.ok, true);
  assert.equal(telegramCalls().length, 0);

  /* 텔레그램 장애 */
  resetEnv({ telegram: true });
  gasState.telegramThrow = true;
  const r2 = postAction({ action: "add", item: baseItem({ id: "req_1798800000017", code: "5328" }) });
  assert.equal(r2.ok, true, "경고 발송 실패가 add 응답을 막지 않는다");

  /* (순수) 경고 문구 — 제목·지역·활동명의 HTML 메타문자를 이스케이프한다 */
  const msg = gasCtx.buildUnconnectedHelperAlert_(
    { id: "req_1", code: "5329", title: "<script>alert(1)</script> & 상품", toRegion: "<b>대구</b>" },
    [{ name: "<i>토끼</i>" }]
  );
  assert.ok(msg.text.includes("&lt;script&gt;alert(1)&lt;/script&gt; &amp; 상품"));
  assert.ok(msg.text.includes("&lt;i&gt;토끼&lt;/i&gt;"));
  assert.ok(!msg.text.includes("<script>"));
  assert.equal(gasCtx.buildUnconnectedHelperAlert_({ code: "1" }, []), null);
});

/* =====================================================================
   4. Cloudflare Worker POST /push/send — 만료 endpoint(410) 수집 · URL 안전
   ===================================================================== */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dgr-helper-push-"));
const workerCopy = path.join(tmpDir, "worker-index.mjs");
fs.writeFileSync(workerCopy, fs.readFileSync(path.join(ROOT, "worker", "index.js"), "utf8"));
const workerMod = await import(pathToFileURL(workerCopy).href);
const worker = workerMod.default;
const pushTest = workerMod.__pushTest;
const realFetch = globalThis.fetch;

function b64url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return Buffer.from(bin, "binary").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function makeVapidEnv() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const dec = (s) => new Uint8Array(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
  const x = dec(jwk.x), y = dec(jwk.y), d = dec(jwk.d);
  const pub = new Uint8Array(65);
  pub[0] = 4; pub.set(x, 1); pub.set(y, 33);
  return { PUSH_SHARED_SECRET: PUSH_SECRET, VAPID_PUBLIC_KEY: b64url(pub), VAPID_PRIVATE_KEY: b64url(d), VAPID_SUBJECT: "mailto:test@example.com" };
}
async function makeUaKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const x = new Uint8Array(Buffer.from(jwk.x.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
  const y = new Uint8Array(Buffer.from(jwk.y.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
  const pub = new Uint8Array(65); pub[0] = 4; pub.set(x, 1); pub.set(y, 33);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { p256dh: b64url(pub), auth: b64url(auth) };
}

test("Worker /push/send: 인증 실패 401/403 · 410 만료 endpoint 를 expiredEndpoints 로 돌려주고 나머지는 발송", async () => {
  const env = await makeVapidEnv();
  const ua = await makeUaKeys();
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {} });
    if (String(url).endsWith("/expired-device")) return new Response("gone", { status: 410 });
    return new Response("", { status: 201 });
  };
  try {
    const noAuth = await worker.fetch(new Request("https://danggeun-meta-proxy.faction-ami.workers.dev/push/send", { method: "POST", body: "{}" }), env);
    assert.equal(noAuth.status, 401);
    const badSecret = await worker.fetch(new Request("https://danggeun-meta-proxy.faction-ami.workers.dev/push/send", {
      method: "POST", headers: { "X-Push-Secret": "wrong" }, body: "{}"
    }), env);
    assert.equal(badSecret.status, 403);

    const body = {
      subscriptions: [
        { endpoint: "https://fcm.googleapis.com/fcm/send/ok-device", keys: ua },
        { endpoint: "https://fcm.googleapis.com/fcm/send/expired-device", keys: ua }
      ],
      payload: { title: "새 당근 요청 · 5147", body: "혼다 CG125 19년식 · 5,000원\n대구광역시 북구", url: HELPER_URL, tag: "dgr-req_1" }
    };
    const res = await worker.fetch(new Request("https://danggeun-meta-proxy.faction-ami.workers.dev/push/send", {
      method: "POST",
      headers: { "X-Push-Secret": PUSH_SECRET, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.sent, 1);
    assert.equal(data.failed, 1);
    assert.deepEqual(data.expiredEndpoints, ["https://fcm.googleapis.com/fcm/send/expired-device"]);
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.headers["Content-Encoding"], "aes128gcm");
      assert.ok(String(c.headers.Authorization || "").startsWith("vapid t="), "VAPID 서명 헤더");
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker sanitizePushPayload: 앱 밖 URL 은 helper.html 로 대체하고 제목·본문 길이를 제한한다", () => {
  const bad = pushTest.sanitizePushPayload({ title: "t".repeat(200), body: "b".repeat(500), url: "https://evil.example/phish", tag: "bad tag!!/../" });
  assert.equal(bad.url, "https://junghan1121.github.io/danggeun-buy-code/helper.html");
  assert.ok(bad.title.length <= 120 && bad.body.length <= 400);
  assert.ok(/^[A-Za-z0-9_-]+$/.test(bad.tag));
  const good = pushTest.sanitizePushPayload({ title: "새 당근 요청 · 5147", body: "혼다 CG125", url: HELPER_URL, tag: "dgr-req_1" });
  assert.equal(good.url, HELPER_URL);
});
