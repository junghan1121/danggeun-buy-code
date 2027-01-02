/* v44: 텔레그램 새 요청 알림 — '멘트 복사 · 상품 열기' 브리지 버튼 단위 테스트.
   v45: 본문의 '멘트 (탭해서 복사):' + <pre> 블록은 없다는 단언으로 바뀜.
   v46: 2행 상태변경 버튼(문의 중 / 바로구매 열림 · callback_data 64바이트 이하) + doPost callback_query 처리
        (웹훅 시크릿·관리자 chat_id 검증, 시트 상태 쓰기, 구매자 푸시 재사용, 중복 클릭·삭제 요청) 테스트 추가.
   v47: 관리자(admin) 담당 배정 테스트 5개. 텔레그램 버튼은 1행 네이티브 copy_text·당근 열기 분리를 되돌려
        v44·v46의 2줄 구조('멘트 복사 · 상품 열기' | '대리인 보드 열기' / '문의 중' | '바로구매 열림')를 유지한다.
   v48: open.html '멘트 복사 · 상품 열기' 클릭 시 문의 중 자동 전환 — open.html URL 의 id·HMAC 서명 검증(정상/위조/누락),
        waiting → asking 전환 + 알림 메시지 갱신, 이미 asking/opened/closed 면 무시(덮어쓰지 않음), URL 에 tg_secret 미노출 테스트 추가.
   실행: node --test tests/telegram-button.test.mjs (의존성 없음 · Node 18+) */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codeGs = fs.readFileSync(path.join(ROOT, "sync", "Code.gs"), "utf8");
const sharedJs = fs.readFileSync(path.join(ROOT, "shared.js"), "utf8");
const openHtml = fs.readFileSync(path.join(ROOT, "open.html"), "utf8");

/* ---------- load Apps Script Code.gs in a VM (pure functions only need JS builtins) ---------- */
const gasCtx = {
  console, URL, JSON, Math, Date, Number, String, Object, Array, RegExp,
  encodeURIComponent, decodeURIComponent, isFinite, parseInt, parseFloat
};
gasCtx.globalThis = gasCtx;
vm.createContext(gasCtx);
vm.runInContext(codeGs, gasCtx, { filename: "Code.gs" });

/* ---------- load shared.js in a VM with a window object ---------- */
const win = {};
const sharedCtx = {
  window: win, URL, console, Math, Date, JSON, String, Number, Object, Array, RegExp,
  Set, Map, Promise, encodeURIComponent, decodeURIComponent, setTimeout, clearTimeout
};
vm.createContext(sharedCtx);
vm.runInContext(sharedJs, sharedCtx, { filename: "shared.js" });
const Dgr = win.Dgr;

const EXPECTED_MENT = [
  "안녕하세요!",
  "[혼다 CG125 19년식 판매합니다 (튜닝 하실분들 추천)]",
  "바로구매(택배) 구매를 원하는 타지역 구매자분이 계셔서 연락드려요.",
  "구매자분이 바로 결제하실 예정이라, 제목 앞에 [예약중-5153] 적어주시고 바로구매 열어 주실 수 있을까요?"
].join("\n");

const LISTING = "https://www.daangn.com/kr/buy-sell/honda-cg125-18%EB%85%84%EC%8B%9D-abcdefgh1234";
const TITLE = "혼다 CG125 19년식 판매합니다 (튜닝 하실분들 추천)";
const HELPER = "https://junghan1121.github.io/danggeun-buy-code/helper.html";

const REQ_ID = "req_1798105600000";
function baseItem(over = {}) {
  return {
    id: REQ_ID, code: "5153", title: TITLE, price: "5,000원", toRegion: "대구광역시 북구",
    link: LISTING, ...over
  };
}

test("shared.js buildMent: 표준 멘트 [예약중-{code}] 형식", () => {
  assert.equal(Dgr.buildMent({ item: TITLE, code: "5153" }), EXPECTED_MENT);
  const noCode = Dgr.buildMent({ item: TITLE, code: "" });
  assert.ok(noCode.includes("잠시 예약중 처리 후 바로구매 열어 주실 수 있을까요?"));
  assert.ok(!noCode.includes("[예약중-"));
});

test("Code.gs buildMentText_: shared.js buildMent 와 문구가 같다", () => {
  for (const [title, code] of [
    [TITLE, "5153"], [TITLE, ""], ["", "4827"], ["  제목   공백 & <태그>  ", " 9999 "]
  ]) {
    assert.equal(gasCtx.buildMentText_(title, code), Dgr.buildMent({ item: title, code }));
  }
  assert.equal(gasCtx.buildMentText_(TITLE, "5153"), EXPECTED_MENT);
});

test("shared.js strictDaangnUrl: https daangn.com 호스트만 허용 (오픈 리다이렉트 차단)", () => {
  assert.equal(Dgr.strictDaangnUrl(LISTING), LISTING);
  assert.equal(Dgr.strictDaangnUrl("https://www.daangn.com/articles/123456789"), "https://www.daangn.com/articles/123456789");
  assert.equal(Dgr.strictDaangnUrl("https://daangn.com/kr/buy-sell/x-123"), "https://daangn.com/kr/buy-sell/x-123");
  for (const bad of [
    "", "http://www.daangn.com/kr/buy-sell/x-1",
    "javascript:alert(1)", "data:text/html,<script>alert(1)</script>",
    "https://evil.com/?u=https://www.daangn.com/kr/buy-sell/x",
    "https://www.daangn.com.evil.com/kr/buy-sell/x",
    "https://www.daangn.com@evil.com/x",
    "https://evil.com/www.daangn.com/x",
    "https://daangn.co.kr/kr/buy-sell/x", "https://www.karrotmarket.com/x",
    "https://www.daangn.com:8443/x", "//www.daangn.com/x",
    "https://www.daangn.com/kr/buy-sell/x y", "https://www.daangn.com/" + "a".repeat(500)
  ]) {
    assert.equal(Dgr.strictDaangnUrl(bad), "", "must reject: " + bad);
  }
});

test("Code.gs safeDaangnProductUrl_: shared.js strictDaangnUrl 과 같은 화이트리스트", () => {
  const cases = [
    LISTING, "https://daangn.com/articles/123456789",
    "http://www.daangn.com/kr/buy-sell/x", "javascript:alert(1)",
    "https://evil.com/?u=https://www.daangn.com/x",
    "https://www.daangn.com.evil.com/x", "https://www.daangn.com@evil.com/x",
    "https://daangn.co.kr/kr/buy-sell/x", "https://www.daangn.com/" + "a".repeat(500)
  ];
  for (const c of cases) {
    assert.equal(gasCtx.safeDaangnProductUrl_(c) !== "", Dgr.strictDaangnUrl(c) !== "", "mismatch: " + c);
  }
  assert.equal(gasCtx.safeDaangnProductUrl_(LISTING), LISTING);
});

test("Code.gs buildOpenPageUrl_: open.html?u=&code=&title= 로 인코딩한다", () => {
  const bridge = gasCtx.buildOpenPageUrl_(LISTING, TITLE, "5153");
  assert.ok(bridge.startsWith("https://junghan1121.github.io/danggeun-buy-code/open.html?"));
  const u = new URL(bridge);
  assert.equal(u.searchParams.get("u"), LISTING);
  assert.equal(u.searchParams.get("code"), "5153");
  assert.equal(u.searchParams.get("title"), TITLE);
  assert.ok(bridge.length <= 1000);
});

test("buildTelegramMessage_: 유효한 당근 URL → 5줄 본문 + 1행 2버튼 + 2행 상태변경 버튼", () => {
  const msg = gasCtx.buildTelegramMessage_(baseItem(), { name: "홍길동", distanceKm: 1.2 }, HELPER);
  assert.equal(msg.text, [
    "<b>[새 바로구매 요청] 대구광역시 북구</b>",
    "상품: " + TITLE,
    "가격: 5,000원",
    "구매코드: 5153",
    "담당: 홍길동 · 1.2km"
  ].join("\n"));
  /* v45: 본문에 멘트 복사 <pre> 블록이 없다(같은 멘트는 '멘트 복사 · 상품 열기' 버튼이 대신한다). */
  assert.ok(!msg.text.includes("<pre>"));
  assert.ok(!msg.text.includes("멘트 (탭해서 복사)"));
  assert.ok(!msg.text.includes("안녕하세요!"));
  assert.ok(!msg.text.includes("[예약중-5153]"));

  const kb = msg.reply_markup.inline_keyboard;
  assert.equal(kb.length, 2);
  assert.equal(kb[0].length, 2);
  assert.equal(kb[0][0].text, "멘트 복사 · 상품 열기");
  assert.equal(kb[0][1].text, "대리인 보드 열기");
  assert.equal(kb[0][1].url, HELPER);
  const bridge = new URL(kb[0][0].url);
  assert.equal(bridge.origin + bridge.pathname, "https://junghan1121.github.io/danggeun-buy-code/open.html");
  assert.equal(bridge.searchParams.get("u"), LISTING);
  assert.equal(bridge.searchParams.get("code"), "5153");
  assert.equal(bridge.searchParams.get("title"), TITLE);
  /* v46: 2행 — 💬 문의 중 | ✅ 바로구매 열림 (callback_data) */
  assert.equal(kb[1].length, 2);
  assert.equal(kb[1][0].text, "💬 문의 중");
  assert.equal(kb[1][0].callback_data, "st:ask:" + REQ_ID);
  assert.equal(kb[1][1].text, "✅ 바로구매 열림");
  assert.equal(kb[1][1].callback_data, "st:open:" + REQ_ID);
  assert.ok(!("url" in kb[1][0]) && !("url" in kb[1][1]), "상태 버튼은 callback_data 만 가진다");
});

test("buildTelegramMessage_: 본문의 HTML 메타문자를 모두 이스케이프한다", () => {
  const evil = `<script>alert("x")</script> & <b>제목</b>`;
  const msg = gasCtx.buildTelegramMessage_(
    baseItem({ title: evil, toRegion: `<i>대구</i> & 경북`, price: `1<2 & 3>2` }),
    { name: `<u>담당</u> & co`, distanceKm: 0.4 }, HELPER
  );
  assert.ok(!msg.text.includes("<script>"));
  assert.ok(!msg.text.includes("<i>"));
  assert.ok(!msg.text.includes("<u>"));
  assert.ok(!msg.text.includes("<pre>"));
  assert.ok(msg.text.includes("&lt;script&gt;alert("));
  assert.ok(msg.text.includes("&lt;i&gt;대구&lt;/i&gt; &amp; 경북"));
  assert.ok(msg.text.includes("1&lt;2 &amp; 3&gt;2"));
  /* v45: 본문에 남는 허용 텔레그램 HTML 태그는 <b> · </b> 뿐이다. */
  const tags = msg.text.match(/<\/?[^>]+>/g) || [];
  for (const tag of tags) {
    assert.ok(["<b>", "</b>"].includes(tag), "unexpected raw tag: " + tag);
  }
});

test("buildTelegramMessage_: URL 이 없거나 당근 URL 이 아니면 1행은 '대리인 보드 열기' 1버튼 · 2행 상태 버튼은 유지", () => {
  for (const link of ["", null, undefined, "http://www.daangn.com/kr/buy-sell/x-1",
    "javascript:alert(1)", "https://evil.com/kr/buy-sell/x-1", "https://www.daangn.com.evil.com/x"]) {
    const msg = gasCtx.buildTelegramMessage_(baseItem({ link }), null, "");
    const kb = msg.reply_markup.inline_keyboard;
    assert.equal(kb.length, 2, "two rows for link=" + link);
    assert.equal(kb[0].length, 1, "one button for link=" + link);
    assert.equal(kb[0][0].text, "대리인 보드 열기");
    assert.equal(kb[0][0].url, gasCtx.HELPER_URL);
    assert.equal(kb[1][0].callback_data, "st:ask:" + REQ_ID);
    assert.equal(kb[1][1].callback_data, "st:open:" + REQ_ID);
    /* v45: URL 유무와 상관없이 본문에 멘트 <pre> 블록은 없다. */
    assert.ok(!msg.text.includes("<pre>"));
    assert.ok(!msg.text.includes("멘트 (탭해서 복사)"));
    assert.ok(!msg.text.includes("[예약중-5153]"));
    assert.ok(msg.text.includes("구매코드: 5153"));
  }
});

test("buildTelegramMessage_: 개인 전용 helperUrl(?k=)은 대리인 보드 버튼에만 쓰인다", () => {
  const helperUrl = HELPER + "?k=abcdefghijklmnopqrstuvwxyz123456";
  const msg = gasCtx.buildTelegramMessage_(baseItem(), null, helperUrl);
  const row = msg.reply_markup.inline_keyboard[0];
  assert.equal(row.length, 2);
  assert.equal(row[1].url, helperUrl);
  assert.ok(!row[0].url.includes("?k="));
});

test("buildTelegramMessage_: 브리지 URL 이 1000자를 넘으면 당근 상품 직접 링크 버튼으로 폴백", () => {
  const longLink = "https://www.daangn.com/kr/buy-sell/" + "%EA%B0%80".repeat(20) + "-12345678";
  assert.ok(longLink.length <= 500);
  const msg = gasCtx.buildTelegramMessage_(
    baseItem({ link: longLink, title: "가".repeat(80) }), null, HELPER);
  const row = msg.reply_markup.inline_keyboard[0];
  assert.equal(row.length, 2);
  assert.equal(row[0].text, "당근 상품 바로가기");
  assert.equal(row[0].url, longLink);
  assert.equal(row[1].text, "대리인 보드 열기");
});

test("open.html: shared.js 재사용 · strictDaangnUrl 검증 · 버튼 문구", () => {
  assert.ok(openHtml.includes('src="shared.js?v=20270101-45"'));
  assert.ok(openHtml.includes("Dgr.strictDaangnUrl"));
  assert.ok(openHtml.includes("Dgr.buildMent"));
  assert.ok(openHtml.includes("멘트 복사 · 당근 상품 열기"));
  assert.ok(openHtml.includes('rel="noindex"') || openHtml.includes('content="noindex"'));
  assert.ok(!/mentEl\.innerHTML\s*=/.test(openHtml), "멘트는 textContent 로만 그려야 한다");
});

/* =====================================================================
   v46: 텔레그램 상태변경 콜백 버튼 — 2행 버튼 · 64바이트 · doPost callback_query
   ===================================================================== */

test("buildTelegramMessage_: callback_data 는 UTF-8 64바이트 이하 · id 가 유효하지 않으면 상태 버튼 없음", () => {
  const maxId = "a".repeat(48);
  const msg = gasCtx.buildTelegramMessage_(baseItem({ id: maxId }), null, HELPER);
  const kb = msg.reply_markup.inline_keyboard;
  assert.equal(kb.length, 2);
  for (const b of kb[1]) {
    assert.ok(Buffer.byteLength(b.callback_data, "utf8") <= 64, "callback_data > 64 bytes: " + b.callback_data);
  }
  assert.equal(kb[1][0].callback_data, "st:ask:" + maxId);
  assert.equal(kb[1][1].callback_data, "st:open:" + maxId);

  for (const bad of ["", null, undefined, "ab", "../evil", "한글id1234"]) {
    const m = gasCtx.buildTelegramMessage_(baseItem({ id: bad }), null, HELPER);
    assert.equal(m.reply_markup.inline_keyboard.length, 1, "no status row for id=" + bad);
  }
  /* 한글 상태명을 그대로 넣었다면 64바이트를 넘었을 id 도 ASCII 코드(st:ask/open)라 여유가 있다. */
  assert.ok(Buffer.byteLength("st:open:" + maxId, "utf8") === 56);
  assert.equal(gasCtx.utf8ByteLength_("st:문의 중:" + maxId), Buffer.byteLength("st:문의 중:" + maxId, "utf8"));
  assert.equal(gasCtx.parseTelegramCallback_("st:open:" + maxId).status, "opened");
  assert.equal(gasCtx.parseTelegramCallback_("st:open:" + maxId).id, maxId);
  assert.equal(gasCtx.parseTelegramCallback_("st:ask:" + REQ_ID).status, "asking");
  assert.equal(gasCtx.parseTelegramCallback_("st:ask:" + REQ_ID).id, REQ_ID);
  for (const bad of ["", null, "st:close:" + REQ_ID, "st:open:abc", "st:open:../evil", "x".repeat(65), "st:open:" + "a".repeat(49)]) {
    assert.equal(gasCtx.parseTelegramCallback_(bad), null, "must reject: " + bad);
  }
});

test("buildTelegramMessage_: currentStatus 를 주면 상태 줄과 현재 상태 버튼 ✓ 표시", () => {
  const ask = gasCtx.buildTelegramMessage_(baseItem(), null, HELPER, "asking");
  assert.ok(ask.text.endsWith("상태: 💬 문의 중"));
  assert.equal(ask.reply_markup.inline_keyboard[1][0].text, "✓ 문의 중");
  assert.equal(ask.reply_markup.inline_keyboard[1][1].text, "✅ 바로구매 열림");
  const open = gasCtx.buildTelegramMessage_(baseItem(), null, HELPER, "opened");
  assert.ok(open.text.endsWith("상태: ✅ 바로구매 열림"));
  assert.equal(open.reply_markup.inline_keyboard[1][0].text, "💬 문의 중");
  assert.equal(open.reply_markup.inline_keyboard[1][1].text, "✓ 바로구매 열림");
  const plain = gasCtx.buildTelegramMessage_(baseItem(), null, HELPER);
  assert.ok(!plain.text.includes("상태:"));
  assert.ok(!ask.text.includes("<pre>") && !open.text.includes("<pre>"));
});

/* ---------- GAS 서비스 목 (doPost · 시트 · 텔레그램 API · 푸시 Worker) ---------- */
const ADMIN_CHAT = "7471144928";
const BOT_TOKEN = "123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ";
const WEBHOOK_SECRET = "s3cr3tWebhookValue1234567890";
const VIEW_TOKEN = "abcdefghijklmnopqrstuvwx12345678";
const gasState = { props: {}, calls: [], sheets: {}, order: [], lockBusy: false, cache: {}, cacheTtl: {}, updateSeq: 0 };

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
/* v54: CacheService 모의 — update_id 중복 차단(600초) · helper_resend_tg 쿨다운(30초) */
gasCtx.CacheService = {
  getScriptCache: () => ({
    get: (k) => (Object.prototype.hasOwnProperty.call(gasState.cache, k) ? gasState.cache[k] : null),
    put: (k, v, sec) => { gasState.cache[k] = String(v); gasState.cacheTtl[k] = sec; },
    remove: (k) => { delete gasState.cache[k]; }
  })
};
gasCtx.Utilities = {
  formatDate: () => "",
  getUuid: () => "11111111-2222-4333-8444-555555555555",
  /* v48: Apps Script 와 같은 서명 있는 Byte[](-128..127) HMAC-SHA256(value, key) */
  computeHmacSha256Signature: (value, key) => {
    const buf = crypto.createHmac("sha256", String(key)).update(String(value), "utf8").digest();
    return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
  }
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
    const rec = { url, method: (opts && opts.method) || "get", headers: (opts && opts.headers) || {} };
    try { rec.payload = opts && opts.payload ? JSON.parse(opts.payload) : null; } catch (e) { rec.payload = opts ? opts.payload : null; }
    gasState.calls.push(rec);
    /* v48: sendMessage 응답에 result.message_id 를 담아 준다(다른 메서드는 기존처럼 ok:true). */
    const isSend = /\/sendMessage$/.test(url);
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify(isSend ? { ok: true, result: { message_id: 501, chat: { id: 7471144928 } } } : { ok: true, result: true })
    };
  }
};

function resetEnv(opts = {}) {
  gasState.props = Object.assign({
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_CHAT_ID: ADMIN_CHAT,
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    PUSH_SHARED_SECRET: "push-shared-secret-for-test"
  }, opts.props || {});
  gasState.calls = [];
  gasState.lockBusy = false;
  gasState.cache = {};
  gasState.cacheTtl = {};
  gasState.updateSeq = 0;
  const requestRow = [
    REQ_ID, "5153", "12/31 16:20", 1798105600000, opts.status || "waiting", TITLE, "5,000원", "",
    LISTING, "대구광역시 북구", 0, "", "buyer", 1798105600000, opts.deleted || "", "", VIEW_TOKEN
  ];
  gasState.sheets = {
    "시트1": makeSheet("시트1", [gasCtx.HEADERS.slice(), requestRow]),
    "구매자푸시": makeSheet("구매자푸시", [
      ["viewToken", "endpoint", "p256dh", "auth", "updatedAt"],
      [VIEW_TOKEN, "https://fcm.googleapis.com/fcm/send/abc123", "B".repeat(87), "C".repeat(22), 1798105600000]
    ]),
    "권한": makeSheet("권한", [
      ["email", "role", "name", "regions", "active", "updatedAt", "radiusKm", "kakaoLink", "helperToken"],
      ["helper@example.com", "helper", "홍길동", "대구 북구", "1", "", "8", "", "H".repeat(40)]
    ])
  };
  gasState.order = ["시트1", "구매자푸시", "권한"];
}

function cbUpdate(over = {}) {
  const cq = Object.assign({
    id: "74382910",
    from: { id: Number(ADMIN_CHAT), is_bot: false, first_name: "관리자" },
    message: {
      message_id: 42,
      chat: { id: Number(ADMIN_CHAT), type: "private" },
      text: "원본 알림"
    },
    data: "st:open:" + REQ_ID
  }, over);
  return { update_id: 1000 + (++gasState.updateSeq), callback_query: cq };
}

function postUpdate(body, query = { tg_secret: WEBHOOK_SECRET }) {
  return gasCtx.doPost({ parameter: query, postData: { contents: JSON.stringify(body) } });
}
function outJson(out) { return JSON.parse(out.getContent()); }
function apiCalls(method) { return gasState.calls.filter((c) => c.url.endsWith("/" + method)); }
function sheetRow() { return gasState.sheets["시트1"].data[1]; }

test("doPost callback_query: 관리자 바로구매 열림 → 시트 opened · 구매자 푸시 · 토스트 · editMessageText", () => {
  resetEnv();
  const res = outJson(postUpdate(cbUpdate()));
  assert.equal(res.ok, true);
  assert.equal(res.status, "opened");
  assert.equal(res.duplicate, false);
  /* 시트: E status = opened · P reason 비움 · N updatedAt 갱신 */
  assert.equal(sheetRow()[4], "opened");
  assert.equal(sheetRow()[15], "");
  assert.ok(Number(sheetRow()[13]) > 1798105600000);
  /* 기존 notifyBuyerPush_ 재사용 — Worker POST /push/send 1회 */
  const push = gasState.calls.filter((c) => c.url === gasCtx.PUSH_WORKER_URL);
  assert.equal(push.length, 1);
  assert.equal(push[0].headers["X-Push-Secret"], "push-shared-secret-for-test");
  assert.equal(push[0].payload.payload.title, "당근 바로구매 열림 (코드 5153)");
  assert.ok(push[0].payload.payload.body.includes(TITLE));
  assert.equal(push[0].payload.payload.url, "https://junghan1121.github.io/danggeun-buy-code/?t=" + VIEW_TOKEN);
  assert.equal(push[0].payload.subscriptions.length, 1);
  /* answerCallbackQuery 토스트 */
  const ans = apiCalls("answerCallbackQuery");
  assert.equal(ans.length, 1);
  assert.equal(ans[0].payload.callback_query_id, "74382910");
  assert.equal(ans[0].payload.text, "✅ 바로구매 열림 처리 완료");
  /* editMessageText — 현재 상태 줄 + ✓ 바로구매 열림 */
  const edits = apiCalls("editMessageText");
  assert.equal(edits.length, 1);
  const ep = edits[0].payload;
  assert.equal(ep.chat_id, ADMIN_CHAT);
  assert.equal(ep.message_id, 42);
  assert.equal(ep.parse_mode, "HTML");
  assert.ok(ep.text.includes("<b>[새 바로구매 요청] 대구광역시 북구</b>"));
  assert.ok(ep.text.includes("구매코드: 5153"));
  assert.ok(ep.text.endsWith("상태: ✅ 바로구매 열림"));
  const kb = ep.reply_markup.inline_keyboard;
  assert.equal(kb.length, 2);
  assert.equal(kb[0][0].text, "멘트 복사 · 상품 열기");
  assert.equal(kb[1][0].text, "💬 문의 중");
  assert.equal(kb[1][1].text, "✓ 바로구매 열림");
  assert.equal(kb[1][1].callback_data, "st:open:" + REQ_ID);
});

test("doPost callback_query: 문의 중 → 시트 asking · 구매자 푸시 없음 · 상태 줄/✓ 문의 중", () => {
  resetEnv();
  const res = outJson(postUpdate(cbUpdate({ data: "st:ask:" + REQ_ID })));
  assert.equal(res.ok, true);
  assert.equal(res.status, "asking");
  assert.equal(sheetRow()[4], "asking");
  assert.equal(sheetRow()[15], "");
  assert.equal(gasState.calls.filter((c) => c.url === gasCtx.PUSH_WORKER_URL).length, 0);
  assert.equal(apiCalls("answerCallbackQuery")[0].payload.text, "💬 문의 중 처리 완료");
  const ep = apiCalls("editMessageText")[0].payload;
  assert.ok(ep.text.endsWith("상태: 💬 문의 중"));
  assert.equal(ep.reply_markup.inline_keyboard[1][0].text, "✓ 문의 중");
  assert.equal(ep.reply_markup.inline_keyboard[1][1].text, "✅ 바로구매 열림");
});

test("doPost callback_query: 웹훅 시크릿이 없거나 틀리면 unauthorized — 시트·텔레그램·푸시 무변경", () => {
  for (const query of [{}, { tg_secret: "wrong-secret-wrong-secret" }, { tg_secret: WEBHOOK_SECRET.slice(0, 10) }]) {
    resetEnv();
    const res = outJson(postUpdate(cbUpdate(), query));
    assert.equal(res.ok, false);
    assert.equal(res.error, "unauthorized");
    assert.equal(gasState.calls.length, 0, "no outbound calls for query=" + JSON.stringify(query));
    assert.equal(sheetRow()[4], "waiting");
  }
  /* TELEGRAM_WEBHOOK_SECRET 속성이 비어 있으면 같은 값이어도 전부 거절(잠금 실패 = 안전) */
  resetEnv({ props: { TELEGRAM_WEBHOOK_SECRET: "" } });
  const res = outJson(postUpdate(cbUpdate(), { tg_secret: WEBHOOK_SECRET }));
  assert.equal(res.error, "unauthorized");
  assert.equal(gasState.calls.length, 0);
  assert.equal(sheetRow()[4], "waiting");
});

test("doPost callback_query: 관리자 chat_id 가 아니면(타인·공용방) forbidden_chat — 무변경·무응답", () => {
  for (const badId of [999999999, -1001234567890]) {
    resetEnv();
    const update = cbUpdate({ from: { id: badId, is_bot: false, first_name: "타인" } });
    update.callback_query.message.chat = { id: badId, type: badId < 0 ? "supergroup" : "private" };
    const res = outJson(postUpdate(update));
    assert.equal(res.ok, false);
    assert.equal(res.error, "forbidden_chat");
    assert.equal(gasState.calls.length, 0);
    assert.equal(sheetRow()[4], "waiting");
  }
  /* from 은 관리자인데 chat 이 공용방이어도 거부 */
  resetEnv();
  const u2 = cbUpdate();
  u2.callback_query.message.chat = { id: -1001234567890, type: "supergroup" };
  assert.equal(outJson(postUpdate(u2)).error, "forbidden_chat");
  assert.equal(gasState.calls.length, 0);
  /* TELEGRAM_ADMIN_CHAT_ID 가 따로 있으면 그 값만 허용, 비면 TELEGRAM_CHAT_ID 폴백 */
  resetEnv({ props: { TELEGRAM_ADMIN_CHAT_ID: "5555555555" } });
  assert.equal(outJson(postUpdate(cbUpdate())).error, "forbidden_chat");
  assert.equal(gasState.calls.length, 0);
  resetEnv({ props: { TELEGRAM_ADMIN_CHAT_ID: "" } });
  assert.equal(outJson(postUpdate(cbUpdate({ data: "st:ask:" + REQ_ID }))).ok, true);
});

test("doPost callback_query: 중복 클릭(이미 같은 상태)은 시트를 쓰지 않고 '이미 … 상태예요' 토스트", () => {
  resetEnv({ status: "asking" });
  const res = outJson(postUpdate(cbUpdate({ data: "st:ask:" + REQ_ID })));
  assert.equal(res.ok, true);
  assert.equal(res.duplicate, true);
  assert.equal(sheetRow()[13], 1798105600000, "updatedAt unchanged on duplicate");
  assert.equal(gasState.calls.filter((c) => c.url === gasCtx.PUSH_WORKER_URL).length, 0);
  assert.equal(apiCalls("answerCallbackQuery")[0].payload.text, "이미 문의 중 상태예요");
  assert.equal(apiCalls("editMessageText").length, 1);
  /* 이미 opened 인데 opened 를 다시 눌러도 푸시·시트 쓰기 없음 */
  resetEnv({ status: "opened" });
  const r2 = outJson(postUpdate(cbUpdate({ data: "st:open:" + REQ_ID })));
  assert.equal(r2.duplicate, true);
  assert.equal(gasState.calls.filter((c) => c.url === gasCtx.PUSH_WORKER_URL).length, 0);
  assert.equal(apiCalls("answerCallbackQuery")[0].payload.text, "이미 바로구매 열림 상태예요");
});

test("doPost callback_query: 삭제된 요청·없는 id·잘못된 callback_data 는 안전하게 거절", () => {
  resetEnv({ deleted: "1" });
  const rDel = outJson(postUpdate(cbUpdate()));
  assert.equal(rDel.ok, false);
  assert.equal(rDel.error, "not_found");
  assert.equal(sheetRow()[4], "waiting");
  assert.equal(apiCalls("editMessageText").length, 0);
  assert.ok(apiCalls("answerCallbackQuery")[0].payload.text.includes("요청을 찾을 수 없어요"));

  resetEnv();
  const rMissing = outJson(postUpdate(cbUpdate({ data: "st:open:req_9999999999999" })));
  assert.equal(rMissing.error, "not_found");
  assert.equal(sheetRow()[4], "waiting");

  resetEnv();
  const rBad = outJson(postUpdate(cbUpdate({ data: "st:delete:" + REQ_ID })));
  assert.equal(rBad.error, "invalid_callback");
  assert.equal(apiCalls("answerCallbackQuery")[0].payload.text, "알 수 없는 버튼이에요");
  assert.equal(apiCalls("editMessageText").length, 0);
  assert.equal(sheetRow()[4], "waiting");
});

test("doPost: callback_query 가 없는 기존 /exec API 요청은 그대로 동작한다", () => {
  resetEnv();
  const out = outJson(gasCtx.doPost({ parameter: {}, postData: { contents: JSON.stringify({ action: "status_one", token: VIEW_TOKEN }) } }));
  assert.equal(out.ok, true);
  assert.equal(out.code, "5153");
  assert.equal(out.status, "waiting");
  const unknown = outJson(gasCtx.doPost({ parameter: {}, postData: { contents: JSON.stringify({ action: "nope" }) } }));
  assert.equal(unknown.error, "unknown_action");
});

test("setTelegramWebhook_: 시크릿 자동 생성 → setWebhook(url?tg_secret · callback_query + message)", () => {
  resetEnv({ props: { TELEGRAM_WEBHOOK_SECRET: "" } });
  const out = gasCtx.setTelegramWebhook_("https://script.google.com/macros/s/AKfycbTESTDEPLOY01/exec");
  assert.equal(out, "telegram_webhook_set");
  const secret = gasState.props.TELEGRAM_WEBHOOK_SECRET;
  assert.ok(secret.length >= 16, "secret generated");
  const hooks = apiCalls("setWebhook");
  assert.equal(hooks.length, 1);
  const p = hooks[0].payload;
  assert.equal(p.url, "https://script.google.com/macros/s/AKfycbTESTDEPLOY01/exec?tg_secret=" + encodeURIComponent(secret));
  /* v49: /start 딥링크 메시지도 받도록 message 를 함께 구독한다. */
  assert.deepEqual(p.allowed_updates, ["callback_query", "message"]);
  assert.equal(p.drop_pending_updates, true);
  assert.ok(!out.includes(secret), "secret must not be returned");
  /* 생성된 시크릿으로 콜백이 통과한다 */
  resetEnv({ props: { TELEGRAM_WEBHOOK_SECRET: secret } });
  assert.equal(outJson(postUpdate(cbUpdate({ data: "st:ask:" + REQ_ID }), { tg_secret: secret })).ok, true);
  /* 배포 URL 이 /exec 가 아니면 거부 */
  resetEnv({ props: { TELEGRAM_WEBHOOK_SECRET: "" } });
  assert.equal(gasCtx.setTelegramWebhook_("https://example.com/exec"), "webapp_not_deployed");
  assert.equal(apiCalls("setWebhook").length, 0);
});

/* ---------- v47: 관리자(admin)도 담당 대리인 후보에 포함 ---------- */
const PERM_HEAD = ["email", "role", "name", "regions", "active", "updatedAt", "radiusKm", "telegramChatId", "helperToken"];
function setPermRows(rows) {
  resetEnv();
  gasState.sheets["권한"] = makeSheet("권한", [PERM_HEAD.slice()].concat(rows));
  gasState.order = ["시트1", "구매자푸시", "권한"];
}
const ADMIN_EMAIL = "admin@example.com";
const TEST_REGION = "대구광역시 중구 태평로2가";
function adminRow(over = {}) {
  const r = Object.assign(
    [ADMIN_EMAIL, "admin", "송정한", "대구 북구", "1", "", "8", "", ""],
    {}
  );
  const cols = { email: 0, role: 1, name: 2, regions: 3, active: 4, radiusKm: 6 };
  for (const k of Object.keys(over)) r[cols[k]] = over[k];
  return r;
}
function helperRow(over = {}) {
  const r = ["helper@example.com", "helper", "홍길동", "대구 북구", "1", "", "8", "", "H".repeat(40)];
  const cols = { email: 0, role: 1, name: 2, regions: 3, active: 4, radiusKm: 6 };
  for (const k of Object.keys(over)) r[cols[k]] = over[k];
  return r;
}

test("v47 matchesRegions_: '대구광역시 중구 태평로2가' 는 '대구 북구' 와 반경 8km 로 일치한다 (REGION_COORDS_ 기준)", () => {
  const a = gasCtx.findRegionCoord_("대구광역시 중구 태평로2가");
  const b = gasCtx.findRegionCoord_("대구 북구");
  assert.ok(a && b, "REGION_COORDS_ 에 대구 중구·대구 북구 좌표가 있어야 한다");
  const km = gasCtx.haversineKm_(a, b);
  assert.ok(km > 0 && km <= 8, "거리 " + km + "km 는 8km 이내여야 한다");
  assert.equal(gasCtx.matchesRegions_(TEST_REGION, "대구 북구", 8), true);
  assert.equal(gasCtx.matchesRegions_(TEST_REGION, "대구 북구", 1), false);
  assert.equal(gasCtx.matchesRegions_(TEST_REGION, "부산 해운대구", 8), false);
});

test("v47 findAssignedHelper_: admin 행 regions='대구 북구' → 담당으로 송정한 반환 (이름 · 거리)", () => {
  setPermRows([adminRow()]);
  const got = gasCtx.findAssignedHelper_(TEST_REGION);
  assert.ok(got, "admin 행이 담당으로 배정되어야 한다");
  assert.equal(got.name, "송정한");
  assert.equal(got.email, ADMIN_EMAIL);
  const expectKm = gasCtx.haversineKm_(
    gasCtx.findRegionCoord_(TEST_REGION), gasCtx.findRegionCoord_("대구 북구"));
  assert.ok(Math.abs(got.distanceKm - expectKm) < 1e-9, "거리는 기존 규칙(가장 가까운 담당 지역 좌표) 그대로");
  assert.ok(got.distanceKm > 0 && got.distanceKm <= 8);
  const msg = gasCtx.buildTelegramMessage_(baseItem({ toRegion: TEST_REGION }), got, HELPER);
  assert.ok(msg.text.includes("담당: 송정한 · " + expectKm.toFixed(1) + "km"), msg.text);
  assert.ok(!msg.text.includes("미배정"));
});

test("v47 findAssignedHelper_: admin regions='*' · 빈 값 · 비활성 · 반경 밖이면 후보에서 뺀다", () => {
  setPermRows([adminRow({ regions: "*" })]);
  assert.equal(gasCtx.findAssignedHelper_(TEST_REGION), null);
  setPermRows([adminRow({ regions: "" })]);
  assert.equal(gasCtx.findAssignedHelper_(TEST_REGION), null);
  setPermRows([adminRow({ active: "0" })]);
  assert.equal(gasCtx.findAssignedHelper_(TEST_REGION), null);
  setPermRows([adminRow({ regions: "부산 해운대구", radiusKm: "8" })]);
  assert.equal(gasCtx.findAssignedHelper_(TEST_REGION), null);
  setPermRows([adminRow({ regions: "*" })]);
  assert.equal(gasCtx.findAssignedHelper_("대구광역시 북구"), null, "'*' 관리자는 어느 지역에도 자동 배정하지 않는다");
});

test("v47 findAssignedHelper_: 대리인 행 동작은 그대로 · 대리인과 관리자 중 가까운 사람", () => {
  setPermRows([helperRow()]);
  let got = gasCtx.findAssignedHelper_(TEST_REGION);
  assert.equal(got.name, "홍길동");
  assert.equal(got.email, "helper@example.com");

  /* 대리인(대구 달서구)보다 관리자(대구 중구)가 가까우면 관리자 */
  setPermRows([adminRow({ regions: "대구 중구" }), helperRow({ regions: "대구 북구" })]);
  got = gasCtx.findAssignedHelper_(TEST_REGION);
  assert.equal(got.name, "송정한");
  assert.equal(got.distanceKm, 0);

  /* 반대로 대리인이 더 가까우면 대리인 */
  setPermRows([adminRow({ regions: "대구 북구" }), helperRow({ regions: "대구 중구" })]);
  got = gasCtx.findAssignedHelper_(TEST_REGION);
  assert.equal(got.name, "홍길동");
});

test("v47 admin 권한 자체는 그대로: 권한 문맥 regions=['*'] · canSeeItem_ 전체 허용 · 대리인 목록에는 안 나옴", () => {
  const row = adminRow();
  const auth = gasCtx.permissionRowToAuth_(ADMIN_EMAIL, row);
  assert.equal(auth.role, "admin");
  assert.deepEqual(Array.from(auth.regions), ["*"]);
  assert.equal(gasCtx.canSeeItem_(auth, { toRegion: "서울 강남구" }), true);
  assert.equal(gasCtx.canStatusItem_(auth, { toRegion: "부산 해운대구" }), true);
  assert.equal(gasCtx.canDeleteItem_(auth), true);

  setPermRows([adminRow(), helperRow()]);
  const agents = gasCtx.listAgentsForAdmin_();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].name, "홍길동");
  assert.equal(agents[0].role, "helper");
});

/* =====================================================================
   v48: open.html '멘트 복사 · 상품 열기' 클릭 시 문의 중 자동 전환 (mark_asking)
   ===================================================================== */

function signFor(id) {
  return gasCtx.markAskingSignature_(id, gasCtx.telegramOpenSignSecret_(true));
}
function markAskingBody(id, sig) {
  const body = { action: "mark_asking", id };
  if (sig !== undefined) body.sig = sig;
  return body;
}
function postAction(body) {
  return gasCtx.doPost({ parameter: {}, postData: { contents: JSON.stringify(body) } });
}

test("v48 bytesToHex_/markAskingSignature_: 부호 있는 Byte[] → hex · HMAC-SHA256('mark_asking:<id>') 앞 16바이트", () => {
  assert.equal(gasCtx.bytesToHex_([-1, 0, 127, -128]), "ff007f80");
  resetEnv();
  const sig = gasCtx.markAskingSignature_(REQ_ID, gasCtx.telegramOpenSignSecret_(true));
  assert.match(sig, /^[0-9a-f]{32}$/);
  const secret = gasState.props.TELEGRAM_OPEN_SIGN_SECRET;
  assert.ok(secret && secret.length >= 32, "서명 키는 첫 사용 때 스크립트 속성에 자동 생성된다");
  const expected = crypto.createHmac("sha256", secret).update("mark_asking:" + REQ_ID, "utf8").digest("hex").slice(0, 32);
  assert.equal(sig, expected);
  /* id 마다 서명이 다르다 — 다른 요청에 재사용 불가 */
  assert.notEqual(sig, gasCtx.markAskingSignature_("req_1798105600001", secret));
  /* 잘못된 id·빈 키는 서명 없음 */
  assert.equal(gasCtx.markAskingSignature_("../evil", secret), "");
  assert.equal(gasCtx.markAskingSignature_(REQ_ID, ""), "");
});

test("v48 buildOpenPageUrl_/buildTelegramMessage_: 버튼 URL 에 id·sig 를 붙이고 tg_secret·관리자 토큰은 넣지 않는다", () => {
  resetEnv();
  const msg = gasCtx.buildTelegramMessage_(baseItem(), { name: "홍길동", distanceKm: 1.2 }, HELPER);
  const bridge = new URL(msg.reply_markup.inline_keyboard[0][0].url);
  assert.equal(bridge.origin + bridge.pathname, "https://junghan1121.github.io/danggeun-buy-code/open.html");
  assert.equal(bridge.searchParams.get("u"), LISTING);
  assert.equal(bridge.searchParams.get("code"), "5153");
  assert.equal(bridge.searchParams.get("title"), TITLE);
  /* v48: 그 요청 id 전용 서명 — hex 32자 */
  assert.equal(bridge.searchParams.get("id"), REQ_ID);
  const sig = bridge.searchParams.get("sig");
  assert.match(sig, /^[0-9a-f]{32}$/);
  assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, sig), true);
  assert.equal(sig, signFor(REQ_ID));
  /* open.html URL 안전 상한(1000자) 이내 */
  assert.ok(msg.reply_markup.inline_keyboard[0][0].url.length <= 1000);
  /* URL 에 비밀 값(tg_secret·봇 토큰·관리자 chat id·웹훅 시크릿)이 절대 없다 */
  const url = msg.reply_markup.inline_keyboard[0][0].url;
  assert.ok(!url.includes("tg_secret"));
  assert.ok(!url.includes(WEBHOOK_SECRET));
  assert.ok(!url.includes(BOT_TOKEN));
  assert.ok(!url.includes("adminKey"));
  assert.ok(!url.includes("TELEGRAM_WEBHOOK_SECRET"));
});

test("v48 validMarkAskingSig_: 정상만 통과 — 위조·다른 id·누락·형식 오류·키 없음은 모두 거절", () => {
  resetEnv();
  const sig = signFor(REQ_ID);
  assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, sig), true);
  assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, sig.toUpperCase()), true, "hex 대문자는 소문자로 정규화");
  /* 한 글자만 바꿔도 거절 */
  const flipped = (sig[0] === "a" ? "b" : "a") + sig.slice(1);
  assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, flipped), false);
  assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, "0".repeat(32)), false);
  /* 다른 요청 id 의 서명은 쓸 수 없다 */
  assert.equal(gasCtx.validMarkAskingSig_("req_1798105600001", sig), false);
  /* 누락·형식 오류 */
  for (const bad of [undefined, null, "", "abc", sig.slice(0, 31), sig + "0", sig + "zz", "g".repeat(32)]) {
    assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, bad), false, "must reject: " + bad);
  }
  /* 서명 키가 없으면(autoCreate=false) 같은 값이어도 전부 거절 — 잠금 실패 = 안전 */
  resetEnv();
  assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, sig), false);
  /* 전용 키가 없고 웹훅 시크릿도 비어 있으면 같은 값이어도 거절 */
  resetEnv({ props: { TELEGRAM_WEBHOOK_SECRET: "" } });
  assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, sig), false);
  /* 전용 키를 저장할 수 없으면 TELEGRAM_WEBHOOK_SECRET 으로 폴백해 서명·검증이 같은 키를 쓴다 */
  resetEnv({ props: { TELEGRAM_WEBHOOK_SECRET: "fallbackWebhookSecret123456" } });
  const fallbackSig = crypto.createHmac("sha256", "fallbackWebhookSecret123456").update("mark_asking:" + REQ_ID, "utf8").digest("hex").slice(0, 32);
  assert.equal(gasCtx.validMarkAskingSig_(REQ_ID, fallbackSig), true);
});

test("v48 doPost mark_asking: waiting → asking 전환 + 저장해 둔 알림 메시지를 ✓ 문의 중으로 갱신 · 구매자 푸시 없음", () => {
  resetEnv();
  const sig = signFor(REQ_ID);
  gasCtx.rememberTelegramNotice_(REQ_ID, ADMIN_CHAT, 501, "");
  const res = outJson(postAction(markAskingBody(REQ_ID, sig)));
  assert.deepEqual(res, { ok: true, id: REQ_ID, status: "asking", changed: true });
  /* 시트: E status = asking · P reason 비움 · N updatedAt 갱신 */
  assert.equal(sheetRow()[4], "asking");
  assert.equal(sheetRow()[15], "");
  assert.ok(Number(sheetRow()[13]) > 1798105600000);
  /* 구매자 푸시 없음(opened 만 발송) · 콜백 토스트(answerCallbackQuery) 없음 */
  assert.equal(gasState.calls.filter((c) => c.url === gasCtx.PUSH_WORKER_URL).length, 0);
  assert.equal(apiCalls("answerCallbackQuery").length, 0);
  /* 저장된 chat_id·message_id 로 editMessageText — 상태 줄 + ✓ 문의 중 버튼 */
  const edits = apiCalls("editMessageText");
  assert.equal(edits.length, 1);
  const ep = edits[0].payload;
  assert.equal(ep.chat_id, ADMIN_CHAT);
  assert.equal(ep.message_id, 501);
  assert.equal(ep.parse_mode, "HTML");
  assert.ok(ep.text.endsWith("상태: 💬 문의 중"));
  const kb = ep.reply_markup.inline_keyboard;
  assert.equal(kb.length, 2);
  assert.equal(kb[0][0].text, "멘트 복사 · 상품 열기");
  assert.equal(kb[1][0].text, "✓ 문의 중");
  assert.equal(kb[1][1].text, "✅ 바로구매 열림");
  /* 같은 요청을 다시 보내도(중복 비콘) 덮어쓰지 않고 skipped · 추가 edit 없음 */
  const again = outJson(postAction(markAskingBody(REQ_ID, sig)));
  assert.equal(again.ok, true);
  assert.equal(again.skipped, true);
  assert.equal(again.status, "asking");
  assert.equal(apiCalls("editMessageText").length, 1);
});

test("v48 doGet mark_asking: GET 쿼리(id·sig)로도 같은 waiting → asking 전환", () => {
  resetEnv();
  const sig = signFor(REQ_ID);
  const out = outJson(gasCtx.doGet({ parameter: { action: "mark_asking", id: REQ_ID, sig } }));
  assert.equal(out.ok, true);
  assert.equal(out.status, "asking");
  assert.equal(sheetRow()[4], "asking");
  assert.equal(apiCalls("editMessageText").length, 0, "저장된 알림 메시지가 없으면 상태만 바꾼다");
});

test("v48 mark_asking: 이미 asking/opened/closed 인 요청은 덮어쓰지 않고 조용히 무시한다", () => {
  for (const status of ["asking", "opened", "closed"]) {
    resetEnv({ status });
    const sig = signFor(REQ_ID);
    gasCtx.rememberTelegramNotice_(REQ_ID, ADMIN_CHAT, 501, "");
    const res = outJson(postAction(markAskingBody(REQ_ID, sig)));
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);
    assert.equal(res.status, status);
    assert.equal(sheetRow()[4], status, "status must not change for " + status);
    assert.equal(sheetRow()[13], 1798105600000, "updatedAt unchanged for " + status);
    assert.equal(apiCalls("editMessageText").length, 0);
    assert.equal(gasState.calls.length, 0, "no outbound calls for " + status);
    assert.equal(gasState.calls.filter((c) => c.url === gasCtx.PUSH_WORKER_URL).length, 0);
  }
});

test("v48 mark_asking: 서명 누락·위조·다른 id 서명은 거절(시트 무변경) · 없는 요청은 not_found", () => {
  resetEnv();
  const sig = signFor(REQ_ID);
  const cases = [
    [markAskingBody(REQ_ID), "invalid_request"],
    [markAskingBody(REQ_ID, ""), "invalid_request"],
    [markAskingBody(REQ_ID, "zzzz"), "invalid_request"],
    [markAskingBody(REQ_ID, "0".repeat(32)), "forbidden_sig"],
    [markAskingBody(REQ_ID, (sig[0] === "a" ? "b" : "a") + sig.slice(1)), "forbidden_sig"]
  ];
  for (const [body, error] of cases) {
    const res = outJson(postAction(body));
    assert.equal(res.ok, false);
    assert.equal(res.error, error, JSON.stringify(body));
    assert.equal(sheetRow()[4], "waiting");
    assert.equal(gasState.calls.length, 0, "no outbound calls for " + JSON.stringify(body));
  }
  /* 다른 id 로 서명한 값을 이 요청에 쓰면 거절 */
  resetEnv();
  const otherSig = signFor("req_1798105600001");
  assert.equal(outJson(postAction(markAskingBody(REQ_ID, otherSig))).error, "forbidden_sig");
  assert.equal(sheetRow()[4], "waiting");
  /* 서명이 맞아도 없는/삭제된 요청이면 not_found */
  const missingId = "req_9999999999999";
  assert.equal(outJson(postAction(markAskingBody(missingId, signFor(missingId)))).error, "not_found");
  resetEnv({ deleted: "1" });
  assert.equal(outJson(postAction(markAskingBody(REQ_ID, signFor(REQ_ID)))).error, "not_found");
  assert.equal(sheetRow()[4], "waiting");
  assert.equal(apiCalls("editMessageText").length, 0);
});

test("v48 notifyTelegram_ → open.html URL → mark_asking: 발송 응답의 message_id 를 저장해 그 메시지를 갱신한다", () => {
  resetEnv();
  gasCtx.notifyTelegram_(baseItem());
  const sends = apiCalls("sendMessage");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].payload.chat_id, ADMIN_CHAT);
  /* 발송 성공 → TG_NOTICE_<id> 에 chat_id·message_id 저장 */
  const stored = JSON.parse(gasState.props["TG_NOTICE_" + REQ_ID]);
  assert.deepEqual(stored, [{ c: ADMIN_CHAT, m: 501 }]);
  /* 알림 버튼의 open.html URL 에서 id·sig 를 꺼내 그대로 mark_asking 에 보낸다 */
  const url = new URL(sends[0].payload.reply_markup.inline_keyboard[0][0].url);
  assert.ok(!url.search.includes(WEBHOOK_SECRET) && !url.search.includes("tg_secret"));
  const res = outJson(postAction(markAskingBody(url.searchParams.get("id"), url.searchParams.get("sig"))));
  assert.equal(res.ok, true);
  assert.equal(res.status, "asking");
  assert.equal(sheetRow()[4], "asking");
  const edits = apiCalls("editMessageText");
  assert.equal(edits.length, 1);
  assert.equal(edits[0].payload.chat_id, ADMIN_CHAT);
  assert.equal(edits[0].payload.message_id, 501);
  assert.ok(edits[0].payload.text.endsWith("상태: 💬 문의 중"));
  assert.equal(edits[0].payload.reply_markup.inline_keyboard[1][0].text, "✓ 문의 중");
});

test("v48 open.html: 로드 즉시 mark_asking 을 sendBeacon/keepalive 로 논블로킹 발사 · 허용된 /exec 만 호출 · tg_secret 없음", () => {
  assert.ok(openHtml.includes("action: \"mark_asking\""));
  assert.ok(openHtml.includes("navigator.sendBeacon"));
  assert.ok(openHtml.includes("keepalive: true"));
  assert.ok(openHtml.includes("params.get(\"id\")"));
  assert.ok(openHtml.includes("params.get(\"sig\")"));
  /* 허용 도메인 화이트리스트: script.google.com/macros/s/.../exec */
  assert.ok(openHtml.includes("^https:\\/\\/script\\.google\\.com\\/macros\\/s\\/[A-Za-z0-9_-]+\\/exec$"));
  /* 비동기 대기·차단 없음: fireMarkAsking 은 await 없이 호출되고 응답을 기다리지 않는다 */
  assert.ok(openHtml.includes("fireMarkAsking();"));
  assert.ok(!/await\s+fireMarkAsking/.test(openHtml));
  assert.ok(!/await\s+fetch\(endpoint/.test(openHtml));
  /* open.html 에 tg_secret·관리자 토큰이 없다 */
  assert.ok(!openHtml.includes("tg_secret"));
  assert.ok(!openHtml.includes("adminKey"));
  /* 문의 중 전환은 복사·이동보다 먼저(같은 시점에) 불린다 */
  const fireAt = openHtml.indexOf("fireMarkAsking();");
  const copyAt = openHtml.indexOf("navigator.clipboard.writeText(ment)");
  assert.ok(fireAt > 0 && copyAt > 0 && fireAt < copyAt, "fireMarkAsking must fire together with auto copy");
});

/* =====================================================================
   v49: open.html Android 당근 앱 직행(intent://) — 실제 인라인 스크립트를 VM 에서 실행해 확인
   v54: helper.html 20초 자동 갱신 — 정적 계약 확인(런타임 타이머·가시성·스크롤 보존은 Playwright 로 별도 확인)
   ===================================================================== */
const helperHtml = fs.readFileSync(path.join(ROOT, "helper.html"), "utf8");
const OPEN_IOS_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const OPEN_ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const OPEN_DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function openPageScript() {
  const blocks = [...openHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const main = blocks.find((s) => s.includes("navigateToListing") && s.includes("fireMarkAsking"));
  assert.ok(main, "open.html inline main script not found");
  return main;
}

async function runOpenPage(opts) {
  const o = opts || {};
  const navigations = [];
  const beacons = [];
  const timers = [];
  const elements = {};
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c)
    };
  };
  const makeEl = (id) => ({
    id,
    textContent: "",
    attrs: {},
    classList: makeClassList(),
    style: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener() {},
    focus() {},
    select() {},
    setSelectionRange() {},
    appendChild() {},
    removeChild() {}
  });
  for (const id of ["main-card", "error-card", "ment", "status", "go-btn"]) elements[id] = makeEl(id);
  const document = {
    title: "",
    getElementById: (id) => elements[id] || null,
    createElement: () => makeEl("created"),
    body: { appendChild() {}, removeChild() {} },
    execCommand: () => true,
    addEventListener() {}
  };
  const location = {
    search: o.search || "",
    href: "",
    replace(target) { navigations.push(String(target)); }
  };
  const navigator = {
    userAgent: o.userAgent || OPEN_ANDROID_UA,
    clipboard: {
      writeText(text) { navigator.copied = String(text); return Promise.resolve(); }
    },
    sendBeacon(url, blob) {
      beacons.push({ url: String(url), body: (blob && blob.parts) ? blob.parts.join("") : String((blob && blob.body) || "") });
      return true;
    }
  };
  function Blob(parts) { this.parts = (parts || []).map(String); }
  const ctx = {
    document, navigator, location, Blob, URLSearchParams, URL, encodeURIComponent,
    Promise, console,
    fetch: () => Promise.resolve({}),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {}
  };
  ctx.window = ctx;
  ctx.Dgr = Dgr;
  vm.createContext(ctx);
  vm.runInContext(openPageScript(), ctx, { filename: "open.html" });
  /* autoCopy 의 clipboard.writeText().then(...) 마이크로태스크를 흘려보낸 뒤 예약된 타이머(0.3초 이동)를 실행한다. */
  await Promise.resolve();
  await Promise.resolve();
  for (const t of timers.slice()) t.fn();
  return { navigations, beacons, elements, document, ctx, copied: navigator.copied || "" };
}

function openSearch(u, extra) {
  const p = new URLSearchParams(Object.assign({ u, code: "5153", title: TITLE }, extra || {}));
  return "?" + p.toString();
}

test("v49 open.html: Android UA → 검증된 당근 URL 을 com.towneers.www intent:// + 인코딩된 browser_fallback_url 로 연다", async () => {
  const listingWithQuery = LISTING + "?utm_source=test#frag";
  const res = await runOpenPage({ userAgent: OPEN_ANDROID_UA, search: openSearch(listingWithQuery) });
  const expected = "intent://www.daangn.com/kr/buy-sell/honda-cg125-18%EB%85%84%EC%8B%9D-abcdefgh1234?utm_source=test" +
    "#Intent;scheme=https;package=com.towneers.www;S.browser_fallback_url=" + encodeURIComponent(listingWithQuery) + ";end";
  assert.equal(res.navigations.length, 1);
  assert.equal(res.navigations[0], expected);
  assert.ok(res.navigations[0].includes("package=com.towneers.www"));
  assert.ok(res.navigations[0].includes("scheme=https"));
  assert.ok(!res.navigations[0].includes("#frag#Intent"), "fragment must not leak into intent path");
  assert.ok(res.copied.includes("[혼다 CG125 19년식 판매합니다 (튜닝 하실분들 추천)]"));
  assert.equal(res.elements["main-card"].classList.contains("hidden"), false);
  assert.equal(res.document.title, "");
});

test("v49 open.html: iOS·PC(비Android) UA 는 기존처럼 검증된 productUrl 로 바로 이동한다", async () => {
  const ios = await runOpenPage({ userAgent: OPEN_IOS_UA, search: openSearch(LISTING) });
  assert.deepEqual(ios.navigations, [LISTING]);
  const pc = await runOpenPage({ userAgent: OPEN_DESKTOP_UA, search: openSearch(LISTING) });
  assert.deepEqual(pc.navigations, [LISTING]);
  assert.ok(!pc.navigations[0].startsWith("intent://"));
});

test("v49 open.html: non-daangn.com URL 은 Android 에서도 거부한다(오픈 리다이렉트 차단 · intent 미생성)", async () => {
  for (const bad of [
    "https://evil.example/kr/buy-sell/x",
    "http://www.daangn.com/kr/buy-sell/x",
    "https://www.daangn.com.evil.example/kr/buy-sell/x",
    "https://user:pw@www.daangn.com/kr/buy-sell/x",
    "javascript:alert(1)"
  ]) {
    const res = await runOpenPage({ userAgent: OPEN_ANDROID_UA, search: openSearch(bad) });
    assert.equal(res.navigations.length, 0, "must not navigate: " + bad);
    assert.equal(res.elements["error-card"].classList.contains("hidden"), false, "error card must show: " + bad);
    assert.equal(res.elements["main-card"].classList.contains("hidden"), true, "main card must hide: " + bad);
  }
});

test("v49 open.html: Android 에서도 mark_asking 비콘은 그대로 논블로킹으로 나가고 이동도 막지 않는다", async () => {
  const sig = "a".repeat(32);
  const res = await runOpenPage({
    userAgent: OPEN_ANDROID_UA,
    search: openSearch(LISTING, { id: REQ_ID, sig })
  });
  assert.equal(res.beacons.length, 1);
  assert.deepEqual(JSON.parse(res.beacons[0].body), { action: "mark_asking", id: REQ_ID, sig });
  assert.equal(res.navigations.length, 1);
  assert.ok(res.navigations[0].startsWith("intent://www.daangn.com/"));
  const plain = await runOpenPage({ userAgent: OPEN_ANDROID_UA, search: openSearch(LISTING) });
  assert.equal(plain.beacons.length, 0);
});

test("v54 helper.html: 20초 자동 갱신 상수·가시성 가드·syncBusy 잠금·숨김 시 일시정지가 들어 있다", () => {
  assert.ok(helperHtml.includes("const AUTO_REFRESH_MS = 20000;"));
  assert.ok(helperHtml.includes("if (!unlocked || document.visibilityState !== \"visible\") return;"));
  assert.ok(helperHtml.includes("if (syncBusy || authBusy) { scheduleAutoRefresh(); return; }"));
  assert.ok(helperHtml.includes("if (document.hidden || document.visibilityState !== \"visible\") {"));
  assert.ok(helperHtml.includes("clearAutoRefreshTimer(); /* v54: 탭이 숨겨지면 20초 자동 갱신 일시정지 */"));
  /* 기존 수동 새로고침·포커스/가시성 10초 스로틀 유지 + 20초 예약은 마지막 동기화 뒤에만 */
  assert.ok(helperHtml.includes("syncBtn.addEventListener(\"click\", () => runSync(true))"));
  assert.ok(helperHtml.includes("if (unlocked && Date.now() - lastPullAt > 10000) runSync(false, { silent: true });"));
  assert.ok(helperHtml.includes("scheduleAutoRefresh(); /* v54: 마지막 동기화(수동·포커스 포함) 뒤 20초부터 다음 자동 갱신 */"));
});

test("v54 helper.html: 백그라운드 갱신은 조용히 돌고, 바뀐 게 있을 때만 상태를 보존해 다시 그린다", () => {
  /* 조용한 갱신: 로딩 문구·버튼 비활성화는 silent 가 아닐 때만 */
  assert.ok(helperHtml.includes("if (btn && !silent) btn.disabled = true;"));
  assert.ok(helperHtml.includes("if (!silent) setSyncStatus(\"불러오는 중…\");"));
  assert.ok(helperHtml.includes("const beforeKey = silent ? boardRenderKey() : \"\";"));
  assert.ok(helperHtml.includes("if (boardRenderKey() !== beforeKey) renderBoard({ preserve: true });"));
  /* 상태 보존: 스크롤·펼친 details·카드 안 포커스 복원 */
  assert.ok(helperHtml.includes("window.scrollTo(0, prevScrollY);"));
  assert.ok(helperHtml.includes("prevDetailsOpen.set(cardEl.dataset.id, d.open);"));
  assert.ok(helperHtml.includes("const detailsOpen = (preserve && prevDetailsOpen && prevDetailsOpen.has(item.id)) ? prevDetailsOpen.get(item.id) : mentOpenByDefault;"));
  assert.ok(helperHtml.includes("el.focus({ preventScroll: true });"));
});

test("v60 helper.html: 동기화 상태 문구는 정상 로드·성공 때 숨기고 오류일 때만 보여 준다", () => {
  /* 기본 마크업은 빈 span + hidden — '마지막 동기화 HH:MM · 시트 N건' 문구는 없다 */
  assert.ok(helperHtml.includes('<span class="sync-status hidden" id="sync-status" role="status"></span>'));
  assert.ok(!helperHtml.includes('role="status">요청 불러오는 중…</span>'));
  assert.ok(!helperHtml.includes("마지막 동기화 ${timeLabel()}"));
  assert.ok(!helperHtml.includes("function timeLabel()"));
  /* setSyncStatus: 빈 문구를 주면 hidden, 문구가 있으면 표시 */
  assert.ok(helperHtml.includes('el.classList.toggle("hidden", !msg);'));
  /* 정상 로드(finishUnlock)·성공(runSync)은 비우고, 실패 분기·catch 는 기존 오류 문구를 보여 준다 */
  assert.ok(helperHtml.includes('setSyncStatus(""); /* v60: 잠금 시 상태 문구를 비운다 */'));
  assert.ok(helperHtml.includes('/* v60: 정상 로드에서는 \'마지막 동기화 · 시트 N건\'을 띄우지 않고 상태 줄을 비워 둔다(오류 때만 표시). */\n    setSyncStatus("");'));
  assert.ok(helperHtml.includes('/* v60: 정상 동기화(첫 로드·수동·20초 자동)에서는 상태 문구를 비워 둔다 — 오류 때만 보여 준다. */\n        setSyncStatus("");'));
  assert.ok((helperHtml.match(/setSyncStatus\("시트에 연결하지 못했어요 · 이 기기 저장만 보여요"\);/g) || []).length >= 2, "status error branch + catch keep the existing failure text");
  /* 20초 자동 갱신·syncBusy 잠금 로직은 그대로 */
  assert.ok(helperHtml.includes("const AUTO_REFRESH_MS = 20000;"));
});

/* =====================================================================
   v49: 텔레그램 /start <helperToken> 딥링크 자동 연결 — 대리인 개인 chat_id 를 `권한` telegramChatId 열에 기록
   v55: helper.html ?k= 전용 링크 모드의 `텔레그램 알림 연결` 버튼(t.me/daangnbaro_bot?start=<토큰>)
   ===================================================================== */
const TG_HELPER_TOKEN = "H".repeat(40);
const TG_HELPER_CHAT = "8800112233";
const TG_FAIL_TEXT = "연결 코드를 확인하지 못했어요. 관리자에게 받은 전용 링크로 다시 시도해 주세요.";

function msgUpdate(text, over = {}) {
  const msg = Object.assign({
    message_id: 77,
    from: { id: Number(TG_HELPER_CHAT), is_bot: false, first_name: "홍길동" },
    chat: { id: Number(TG_HELPER_CHAT), type: "private" },
    date: 1798105600,
    text
  }, over);
  return { update_id: 2000 + (++gasState.updateSeq), message: msg };
}
function permSnapshot() { return JSON.stringify(gasState.sheets["권한"].data); }

test("v49 parseTelegramStartCommand_: /start 명령에서만 페이로드를 꺼낸다 (형식 오류는 빈 문자열 · 그 밖은 null)", () => {
  const tok = TG_HELPER_TOKEN;
  assert.equal(gasCtx.parseTelegramStartCommand_("/start " + tok), tok);
  assert.equal(gasCtx.parseTelegramStartCommand_("/start@daangnbaro_bot " + tok), tok);
  assert.equal(gasCtx.parseTelegramStartCommand_("  /start   " + tok + "  "), tok);
  assert.equal(gasCtx.parseTelegramStartCommand_("/start abcd_1234-EFGH_5678ijkl_9012"), "abcd_1234-EFGH_5678ijkl_9012");
  /* /start 명령이지만 페이로드가 없거나 형식(24~64자 영문·숫자·-·_)이 아니면 '' → 일반 실패 안내 */
  for (const bad of ["/start", "/start@daangnbaro_bot", "/start abc", "/start " + "H".repeat(23),
    "/start " + "H".repeat(65), "/start " + tok + " extra", "/start 한글토큰".repeat(3), "/start " + "H".repeat(30) + "!"]) {
    assert.equal(gasCtx.parseTelegramStartCommand_(bad), "", "must be empty for: " + bad);
  }
  /* /start 가 아닌 일반 대화·다른 명령은 null → 조용히 무시 (봇이 대답하지 않는다) */
  for (const other of ["", "안녕하세요", "/help", "start " + tok, "/startx " + tok, " /start".slice(1) + "!"]) {
    assert.equal(gasCtx.parseTelegramStartCommand_(other), null, "must be null for: " + other);
  }
});

test("v49 buildTelegramStartConfirmText_: 이름·담당 권역을 HTML 이스케이프해 확인 문구를 만든다", () => {
  assert.equal(gasCtx.buildTelegramStartConfirmText_("홍길동", ["대구 북구"]),
    "✅ 홍길동님, 당근 바로구매 알림이 연결됐어요!\n담당 권역(대구 북구) 요청이 오면 여기로 바로 보내 드릴게요.");
  assert.equal(gasCtx.buildTelegramStartConfirmText_("홍길동", ["대구 서구", "경북 경주시"]),
    "✅ 홍길동님, 당근 바로구매 알림이 연결됐어요!\n담당 권역(대구 서구, 경북 경주시) 요청이 오면 여기로 바로 보내 드릴게요.");
  assert.ok(gasCtx.buildTelegramStartConfirmText_("홍길동", ["*"]).includes("담당 권역(전체 지역)"));
  assert.ok(gasCtx.buildTelegramStartConfirmText_("홍길동", []).includes("담당 권역(미설정)"));
  const evil = gasCtx.buildTelegramStartConfirmText_("<b>홍</b> & 길동", ["<i>대구</i>"]);
  assert.ok(evil.startsWith("✅ &lt;b&gt;홍&lt;/b&gt; &amp; 길동님,"));
  assert.ok(evil.includes("담당 권역(&lt;i&gt;대구&lt;/i&gt;)"));
  assert.ok(!evil.includes("<b>") && !evil.includes("<i>"));
});

test("v49 doPost message: 웹훅 시크릿이 없거나 틀리면 unauthorized — 무응답 · 시트 무변경", () => {
  for (const query of [{}, { tg_secret: "wrong-secret-wrong-secret" }, { tg_secret: WEBHOOK_SECRET.slice(0, 12) }]) {
    resetEnv();
    const before = permSnapshot();
    const res = outJson(postUpdate(msgUpdate("/start " + TG_HELPER_TOKEN), query));
    assert.equal(res.ok, false);
    assert.equal(res.error, "unauthorized");
    assert.equal(gasState.calls.length, 0, "no outbound calls for query=" + JSON.stringify(query));
    assert.equal(permSnapshot(), before);
  }
  /* TELEGRAM_WEBHOOK_SECRET 속성이 비어 있으면 같은 값이어도 전부 거절(잠금 실패 = 안전) */
  resetEnv({ props: { TELEGRAM_WEBHOOK_SECRET: "" } });
  const before = permSnapshot();
  const res = outJson(postUpdate(msgUpdate("/start " + TG_HELPER_TOKEN), { tg_secret: WEBHOOK_SECRET }));
  assert.equal(res.error, "unauthorized");
  assert.equal(gasState.calls.length, 0);
  assert.equal(permSnapshot(), before);
});

test("v49 doPost message: 그룹 채팅 · /start 가 아닌 텍스트는 조용히 무시한다 (무응답 · 시트 무변경)", () => {
  const cases = [
    msgUpdate("/start " + TG_HELPER_TOKEN, { chat: { id: -1001234567890, type: "supergroup" }, from: { id: 8800112233, is_bot: false } }),
    msgUpdate("/start " + TG_HELPER_TOKEN, { chat: { id: -1001234567890, type: "group" } }),
    msgUpdate("/start " + TG_HELPER_TOKEN, { chat: { id: 8800112233, type: "channel" } }),
    msgUpdate("안녕하세요"),
    msgUpdate("/help"),
    msgUpdate("start " + TG_HELPER_TOKEN),
    msgUpdate("")
  ];
  for (const upd of cases) {
    resetEnv();
    const before = permSnapshot();
    const res = outJson(postUpdate(upd));
    assert.deepEqual(res, { ok: true, ignored: true }, "ignored: " + JSON.stringify(upd.message));
    assert.equal(gasState.calls.length, 0, "no outbound calls for: " + JSON.stringify(upd.message));
    assert.equal(permSnapshot(), before);
  }
});

test("v49 doPost message: 올바른 /start <helperToken> → 활성 helper 행 telegramChatId 열에 chat_id 기록 + 확인 메시지", () => {
  resetEnv();
  const res = outJson(postUpdate(msgUpdate("/start " + TG_HELPER_TOKEN)));
  assert.equal(res.ok, true);
  assert.equal(res.linked, true);
  /* 권한 시트: 머리글이 없던 telegramChatId(J열)를 자동 생성하고 그 행에만 chat.id 를 쓴다 */
  const perm = gasState.sheets["권한"].data;
  assert.equal(perm[0][9], "telegramChatId");
  assert.equal(String(perm[1][9]), TG_HELPER_CHAT);
  assert.equal(perm[1][8], TG_HELPER_TOKEN, "기존 helperToken 은 그대로");
  assert.equal(perm[1][0], "helper@example.com");
  assert.equal(perm[1][4], "1");
  /* 확인 메시지 1통 — 이름·담당 권역 포함, 토큰·chat id 비노출 */
  const sends = apiCalls("sendMessage");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].payload.chat_id, TG_HELPER_CHAT);
  assert.equal(sends[0].payload.parse_mode, "HTML");
  assert.equal(sends[0].payload.text,
    "✅ 홍길동님, 당근 바로구매 알림이 연결됐어요!\n담당 권역(대구 북구) 요청이 오면 여기로 바로 보내 드릴게요.");
  assert.ok(!sends[0].payload.text.includes(TG_HELPER_TOKEN));
  assert.ok(!JSON.stringify(res).includes(TG_HELPER_TOKEN));
  assert.ok(!JSON.stringify(res).includes(TG_HELPER_CHAT));
  /* 이제 readPermissionRows_·telegramTargets_ 가 그 chat id 를 읽어 1:1 대상을 함께 돌려준다 */
  assert.equal(gasCtx.readPermissionRows_()[0][8], TG_HELPER_CHAT);
  const targets = gasCtx.telegramTargets_("대구 북구");
  assert.equal(targets.length, 2);
  assert.equal(targets[1].chatId, TG_HELPER_CHAT);
  assert.equal(targets[1].direct, true);
  assert.equal(targets[1].helperToken, TG_HELPER_TOKEN);
  /* 이미 telegramChatId 열이 있는 시트에서는 그 열을 쓰고 J열에 새 머리글을 만들지 않는다 */
  setPermRows([helperRow()]);
  const head = PERM_HEAD.slice();
  head[7] = "telegramChatId"; /* H열에 이미 존재하는 경우(위치 고정 가정 금지) */
  gasState.sheets["권한"] = makeSheet("권한", [head, ["helper@example.com", "helper", "홍길동", "대구 북구", "1", "", "8", "", TG_HELPER_TOKEN]]);
  gasState.order = ["시트1", "구매자푸시", "권한"];
  const r2 = outJson(postUpdate(msgUpdate("/start@daangnbaro_bot " + TG_HELPER_TOKEN)));
  assert.equal(r2.linked, true);
  const perm2 = gasState.sheets["권한"].data;
  assert.equal(String(perm2[1][7]), TG_HELPER_CHAT, "머리글로 찾은 H열에 기록");
  assert.equal(perm2[0][9], undefined, "J열에는 새 머리글을 만들지 않는다");
});

test("v49 doPost message: 없는·폐기·비활성 토큰, admin 행 토큰, 형식 오류는 모두 같은 일반 실패 안내만 (시트 무변경)", () => {
  /* ① 없는 토큰 */
  resetEnv();
  let before = permSnapshot();
  let res = outJson(postUpdate(msgUpdate("/start " + "X".repeat(40))));
  assert.deepEqual(res, { ok: true, linked: false });
  assert.equal(permSnapshot(), before);
  assert.equal(apiCalls("sendMessage").length, 1);
  assert.equal(apiCalls("sendMessage")[0].payload.text, TG_FAIL_TEXT);
  assert.ok(!apiCalls("sendMessage")[0].payload.text.includes("홍길동"));

  /* ② 비활성(active=0) */
  resetEnv();
  gasState.sheets["권한"].data[1][4] = "0";
  before = permSnapshot();
  res = outJson(postUpdate(msgUpdate("/start " + TG_HELPER_TOKEN)));
  assert.deepEqual(res, { ok: true, linked: false });
  assert.equal(permSnapshot(), before);
  assert.equal(apiCalls("sendMessage")[0].payload.text, TG_FAIL_TEXT);

  /* ③ 폐기(토큰 지움) */
  resetEnv();
  gasState.sheets["권한"].data[1][8] = "";
  before = permSnapshot();
  res = outJson(postUpdate(msgUpdate("/start " + TG_HELPER_TOKEN)));
  assert.deepEqual(res, { ok: true, linked: false });
  assert.equal(permSnapshot(), before);
  assert.equal(apiCalls("sendMessage")[0].payload.text, TG_FAIL_TEXT);

  /* ④ role=admin 행에 같은 토큰이 적혀 있어도 절대 연결하지 않는다 */
  const adminWithToken = adminRow();
  adminWithToken[8] = "A".repeat(40);
  setPermRows([adminWithToken]);
  before = permSnapshot();
  res = outJson(postUpdate(msgUpdate("/start " + "A".repeat(40))));
  assert.deepEqual(res, { ok: true, linked: false });
  assert.equal(permSnapshot(), before);
  assert.equal(apiCalls("sendMessage")[0].payload.text, TG_FAIL_TEXT);

  /* ⑤ role=agent 행 토큰도 연결하지 않는다(활성 helper 행만) */
  const agentWithToken = helperRow();
  agentWithToken[1] = "agent";
  setPermRows([agentWithToken]);
  before = permSnapshot();
  res = outJson(postUpdate(msgUpdate("/start " + TG_HELPER_TOKEN)));
  assert.deepEqual(res, { ok: true, linked: false });
  assert.equal(permSnapshot(), before);
  assert.equal(apiCalls("sendMessage")[0].payload.text, TG_FAIL_TEXT);

  /* ⑥ /start 명령이지만 페이로드가 없거나 형식이 틀리면 일반 실패 안내 1통(무변경) */
  resetEnv();
  before = permSnapshot();
  for (const text of ["/start", "/start abc", "/start " + "H".repeat(65)]) {
    const r = outJson(postUpdate(msgUpdate(text)));
    assert.deepEqual(r, { ok: true, linked: false }, text);
  }
  assert.equal(permSnapshot(), before);
  assert.equal(apiCalls("sendMessage").length, 3);
  for (const c of apiCalls("sendMessage")) assert.equal(c.payload.text, TG_FAIL_TEXT);
});

test("v49 doPost message: 대리인 chat_id 가 관리자 TELEGRAM_CHAT_ID 와 같으면 seen 중복 제거로 알림은 1통만 간다", () => {
  resetEnv();
  /* 관리자 개인 chat(7471144928)에서 같은 대리인 토큰을 연결한 경우 */
  const res = outJson(postUpdate(msgUpdate("/start " + TG_HELPER_TOKEN, {
    chat: { id: Number(ADMIN_CHAT), type: "private" },
    from: { id: Number(ADMIN_CHAT), is_bot: false, first_name: "관리자" }
  })));
  assert.equal(res.linked, true);
  assert.equal(String(gasState.sheets["권한"].data[1][9]), ADMIN_CHAT);
  const targets = gasCtx.telegramTargets_("대구 북구");
  assert.equal(targets.length, 1, "같은 chat id 는 한 번만");
  assert.equal(targets[0].chatId, ADMIN_CHAT);
  assert.equal(targets[0].direct, false, "먼저 등록된 관리자(공용) 대상이 유지된다");
  gasState.calls = [];
  gasCtx.notifyTelegram_(baseItem({ id: "req_1798105600002", toRegion: "대구 북구" }));
  const sends = apiCalls("sendMessage");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].payload.chat_id, ADMIN_CHAT);
});

test("v55/v60 helper.html: ?k= 전용 링크 모드에서만 텔레그램 알림 켜기 딥링크(t.me/daangnbaro_bot?start=)를 목록 아래 .push-row 에 보여 준다", () => {
  assert.ok(helperHtml.includes('class="tg-link-btn hidden" id="btn-tg-link"'));
  assert.ok(helperHtml.includes(">텔레그램 알림 켜기</a>"));
  const rowIdx = helperHtml.indexOf('<div class="push-row" id="push-row">');
  const tgIdx = helperHtml.indexOf('id="btn-tg-link"');
  assert.ok(rowIdx > helperHtml.indexOf('id="request-list"') && tgIdx > rowIdx, "텔레그램 알림 켜기 must live inside .push-row below the list (v60)");
  assert.ok(helperHtml.includes('target="_blank" rel="noopener noreferrer"'));
  assert.ok(helperHtml.includes("const TG_BOT_USERNAME = \"daangnbaro_bot\";"));
  assert.ok(helperHtml.includes("const TG_START_TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;"));
  assert.ok(helperHtml.includes("const canLink = LINK_MODE && !!auth && TG_START_TOKEN_RE.test(LINK_TOKEN);"));
  assert.ok(helperHtml.includes("tgLinkEl.href = \"https://t.me/\" + TG_BOT_USERNAME + \"?start=\" + LINK_TOKEN;"));
  assert.ok(helperHtml.includes("tgLinkEl.classList.toggle(\"hidden\", !canLink);"));
  /* 토큰은 주소창의 ?k= 값만 쓰고 저장소·다른 곳에 새로 남기지 않는다 · 봇 사용자명 외 비밀값 없음 */
  assert.ok(!helperHtml.includes("tg_secret"));
  assert.ok(!helperHtml.includes(TG_HELPER_TOKEN));
});

/* =====================================================================
   v54: 텔레그램 웹훅 update_id 중복 차단(600초) + Worker 웹훅 등록
   ===================================================================== */

test("v54 update_id 중복 차단: 같은 callback_query update_id 재전송은 시트·텔레그램을 건드리지 않고 { ok:true, duplicate:true }", () => {
  resetEnv();
  const upd = { update_id: 777001, callback_query: cbUpdate().callback_query };
  const first = outJson(postUpdate(upd));
  assert.equal(first.ok, true);
  assert.equal(first.status, "opened");
  assert.equal(sheetRow()[4], "opened");
  const callsAfterFirst = gasState.calls.length;
  assert.equal(gasState.cache["dgr_tg_update_777001"], "1");
  assert.equal(gasState.cacheTtl["dgr_tg_update_777001"], 600, "TTL 600초(10분)");

  /* 텔레그램 재시도로 같은 update_id 가 다시 오면 아무것도 하지 않는다 */
  const second = outJson(postUpdate(upd));
  assert.deepEqual(second, { ok: true, duplicate: true });
  assert.equal(gasState.calls.length, callsAfterFirst, "answerCallbackQuery·editMessageText·푸시를 다시 호출하지 않는다");

  /* update_id 가 다르면 기존처럼 처리한다(이미 opened 상태라 duplicate:true 클릭 응답) */
  const third = outJson(postUpdate({ update_id: 777002, callback_query: upd.callback_query }));
  assert.equal(third.ok, true);
  assert.equal(third.duplicate, true);
  assert.equal(apiCalls("answerCallbackQuery")[1].payload.text, "이미 바로구매 열림 상태예요");
});

test("v54 update_id 중복 차단: 같은 /start message update_id 재전송은 확인 메시지를 두 번 보내지 않는다", () => {
  resetEnv();
  const base = msgUpdate("/start " + TG_HELPER_TOKEN);
  const upd = { update_id: 777101, message: base.message };
  const first = outJson(postUpdate(upd));
  assert.equal(first.linked, true);
  assert.equal(apiCalls("sendMessage").length, 1);
  assert.equal(gasState.cacheTtl["dgr_tg_update_777101"], 600);

  const second = outJson(postUpdate(upd));
  assert.deepEqual(second, { ok: true, duplicate: true });
  assert.equal(apiCalls("sendMessage").length, 1, "확인 메시지를 두 번 보내지 않는다");

  /* 다른 update_id 로 다시 시작하면 평소처럼 다시 확인 메시지를 보낸다 */
  const third = outJson(postUpdate({ update_id: 777102, message: base.message }));
  assert.equal(third.linked, true);
  assert.equal(apiCalls("sendMessage").length, 2);
});

test("v54 update_id 중복 차단: 시크릿이 틀린 요청은 update_id 를 선점하지 않는다 · update_id 가 없어도 평소대로 처리", () => {
  resetEnv();
  const upd = { update_id: 777201, callback_query: cbUpdate().callback_query };
  const bad = outJson(postUpdate(upd, { tg_secret: "wrong-secret-wrong-secret" }));
  assert.equal(bad.error, "unauthorized");
  assert.equal(gasState.cache["dgr_tg_update_777201"], undefined, "거절된 요청은 캐시에 남기지 않는다");
  const good = outJson(postUpdate(upd, { tg_secret: WEBHOOK_SECRET }));
  assert.equal(good.ok, true);
  assert.equal(good.status, "opened");

  /* update_id 가 빠진 update 도 기존처럼 처리한다 */
  resetEnv();
  const noId = { callback_query: cbUpdate({ data: "st:ask:" + REQ_ID }).callback_query };
  const res = outJson(postUpdate(noId));
  assert.equal(res.ok, true);
  assert.equal(res.status, "asking");
});

test("v54 update_id 중복 차단: CacheService 를 쓸 수 없어도(속성 없음·오류) 평소대로 처리한다", () => {
  resetEnv();
  const saved = gasCtx.CacheService;
  try {
    gasCtx.CacheService = undefined;
    const upd = { update_id: 777301, callback_query: cbUpdate({ data: "st:ask:" + REQ_ID }).callback_query };
    const res = outJson(postUpdate(upd));
    assert.equal(res.ok, true);
    assert.equal(res.status, "asking");
    assert.equal(sheetRow()[4], "asking");
  } finally {
    gasCtx.CacheService = saved;
  }
});

test("v54 setTelegramWorkerWebhook_: Worker /tg-webhook + secret_token 헤더 시크릿 + callback_query·message 로 setWebhook", () => {
  resetEnv({ props: { TELEGRAM_WEBHOOK_SECRET: "" } });
  const out = gasCtx.setTelegramWorkerWebhook_();
  assert.equal(out, "telegram_webhook_set");
  const secret = gasState.props.TELEGRAM_WEBHOOK_SECRET;
  assert.ok(secret.length >= 16, "secret generated");
  const hooks = apiCalls("setWebhook");
  assert.equal(hooks.length, 1);
  const p = hooks[0].payload;
  assert.equal(p.url, "https://danggeun-meta-proxy.faction-ami.workers.dev/tg-webhook");
  assert.equal(p.secret_token, secret, "텔레그램이 X-Telegram-Bot-Api-Secret-Token 헤더로 보내는 값");
  assert.ok(!p.url.includes(secret), "url 에 시크릿을 넣지 않는다");
  assert.deepEqual(p.allowed_updates, ["callback_query", "message"]);
  assert.equal(p.drop_pending_updates, true);
  assert.ok(!out.includes(secret), "secret must not be returned");

  /* 이미 있는 시크릿은 그대로 쓴다 */
  resetEnv();
  assert.equal(gasCtx.setTelegramWorkerWebhook_(), "telegram_webhook_set");
  assert.equal(apiCalls("setWebhook")[0].payload.secret_token, WEBHOOK_SECRET);

  /* /tg-webhook 아닌 주소·봇 토큰 없음은 등록하지 않는다 */
  resetEnv();
  assert.equal(gasCtx.setTelegramWorkerWebhook_("https://evil.example/hook"), "webhook_not_configured");
  assert.equal(apiCalls("setWebhook").length, 0);
  resetEnv({ props: { TELEGRAM_BOT_TOKEN: "" } });
  assert.equal(gasCtx.setTelegramWorkerWebhook_(), "telegram_not_configured");
});
