/* v50: 대리인 자동 신청(apply.html + helper_apply + 텔레그램 관리자 승인/거절) 단위 테스트.
   - apply.html 정적 검사(필수 항목·성공 문구·비밀값 미노출·inline script 문법) + vm.Script 문법 검사
   - 순수 함수: 지역 정규화 · 이메일 검증 · 응답 시간대 · 콜백 파싱 · 텔레그램 신청/전달 메시지
   - doPost 통합(모의 시트·텔레그램): 신청 저장 · 검증 오류 · 중복 거절 · 허니팟 · 속도 제한 ·
     대기 행 격리(권한·배정·푸시·텔레그램·관리자 목록) · 콜백 관리자 권한 검증 · 승인(토큰 발급·전용 링크 전달) · 멱등성 · 거절
   실행: node --test tests/helper-apply.test.mjs (의존성 없음 · Node 18+) */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codeGs = fs.readFileSync(path.join(ROOT, "sync", "Code.gs"), "utf8");
const applyHtml = fs.readFileSync(path.join(ROOT, "apply.html"), "utf8");
const sharedJs = fs.readFileSync(path.join(ROOT, "shared.js"), "utf8");

/* ---------- load Apps Script Code.gs in a VM (pure functions + mocked services) ---------- */
const gasCtx = {
  console, URL, JSON, Math, Date, Number, String, Object, Array, RegExp,
  encodeURIComponent, decodeURIComponent, isFinite, parseInt, parseFloat
};
gasCtx.globalThis = gasCtx;
vm.createContext(gasCtx);
vm.runInContext(codeGs, gasCtx, { filename: "Code.gs" });

const HELPER_URL = "https://junghan1121.github.io/danggeun-buy-code/helper.html";
const ADMIN_CHAT = "7471144928";
const BOT_TOKEN = "123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ";
const WEBHOOK_SECRET = "s3cr3tWebhookValue1234567890";
const MINIAPP_KEY = "K".repeat(32);
const EXISTING_HELPER_TOKEN = "H".repeat(40);

const gasState = { props: {}, calls: [], sheets: {}, order: [], lockBusy: false, uuidSeq: 0, msgSeq: 100 };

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
  /* 매 호출마다 다른 hex UUID — 신청 ID·helperToken 이 겹치지 않게 */
  getUuid: () => {
    gasState.uuidSeq++;
    const hex = gasState.uuidSeq.toString(16).padStart(8, "0");
    return hex + "-2222-4333-8444-555555555555";
  },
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
    const isSend = /\/sendMessage$/.test(url);
    const mid = isSend ? ++gasState.msgSeq : 0;
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify(isSend ? { ok: true, result: { message_id: mid, chat: { id: Number(ADMIN_CHAT) } } } : { ok: true, result: true })
    };
  }
};

const REQ_ID = "req_1798105600000";
function requestRow(over = {}) {
  return [
    REQ_ID, "5153", "12/31 16:20", 1798105600000, "waiting", "혼다 CG125", "5,000원", "",
    "https://www.daangn.com/kr/buy-sell/x-1234", "대구광역시 북구", 0, "", "buyer", 1798105600000, "", "",
    "abcdefghijklmnopqrstuvwx12345678", ...(over.extra || [])
  ];
}

function resetEnv(opts = {}) {
  gasState.props = Object.assign({
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_CHAT_ID: ADMIN_CHAT,
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    MINIAPP_ADMIN_KEY: MINIAPP_KEY
  }, opts.props || {});
  gasState.calls = [];
  gasState.lockBusy = false;
  gasState.uuidSeq = 0;
  gasState.msgSeq = 100;
  gasState.sheets = {
    "시트1": makeSheet("시트1", [gasCtx.HEADERS.slice(), requestRow()]),
    "권한": makeSheet("권한", [
      ["email", "role", "name", "regions", "active", "updatedAt", "radiusKm", "helperToken"],
      ["helper@example.com", "helper", "홍길동", "대구 북구", "1", "", "8", EXISTING_HELPER_TOKEN]
    ])
  };
  gasState.order = ["시트1", "권한"];
}

const APPLICANT = {
  action: "helper_apply",
  name: "해운대토끼",
  email: "Applicant@Example.com",
  region: "부산광역시 해운대구 우동",
  verified: true,
  telegramApp: "yes",
  hours: ["weekday_am", "weekend"],
  agree: true
};
function applyPayload(over = {}) { return Object.assign({}, APPLICANT, over); }
function outJson(out) { return JSON.parse(out.getContent()); }
function postAction(body) { return outJson(gasCtx.doPost({ parameter: {}, postData: { contents: JSON.stringify(body) } })); }
function postUpdate(body, query = { tg_secret: WEBHOOK_SECRET }) {
  return outJson(gasCtx.doPost({ parameter: query, postData: { contents: JSON.stringify(body) } }));
}
function apiCalls(method) { return gasState.calls.filter((c) => c.url.endsWith("/" + method)); }
function lastSendPayload() { const s = apiCalls("sendMessage"); return s[s.length - 1].payload; }
function appIdFromNotice(payload) {
  return payload.reply_markup.inline_keyboard[0][0].callback_data.replace(/^h_ok:/, "");
}
function helperCbUpdate(data, over = {}) {
  const cq = Object.assign({
    id: "88001122",
    from: { id: Number(ADMIN_CHAT), is_bot: false, first_name: "관리자" },
    message: { message_id: 77, chat: { id: Number(ADMIN_CHAT), type: "private" }, text: "신청 알림" },
    data: data
  }, over);
  return { update_id: 5001, callback_query: cq };
}
function permRowsFor(email) {
  return gasState.sheets["권한"].data.filter((r, i) => i > 0 && String(r[0] || "").toLowerCase() === email);
}
function applyAndGetAppId(over = {}) {
  const res = postAction(applyPayload(over));
  assert.equal(res.ok, true, "apply must succeed");
  return appIdFromNotice(lastSendPayload());
}

/* =====================================================================
   0. 문법 검사 (vm.Script)
   ===================================================================== */

test("vm.Script 문법 검사: Code.gs · shared.js · apply.html inline script", () => {
  assert.doesNotThrow(() => new vm.Script(codeGs, { filename: "Code.gs" }));
  assert.doesNotThrow(() => new vm.Script(sharedJs, { filename: "shared.js" }));
  const scripts = [...applyHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 2, "apply.html must have the theme boot script + main script");
  scripts.forEach((src, i) => {
    assert.doesNotThrow(() => new vm.Script(src, { filename: "apply.html#script" + i }));
  });
});

test("apply.html: 필수 항목 · 성공 문구 · 제출 액션 · 비밀값 미노출", () => {
  for (const needle of [
    'id="f-name"', 'id="f-email"', 'id="f-region"', 'id="f-verified"',
    'name="telegramApp"', 'value="yes"', 'value="no"',
    'name="hours"', 'value="weekday_am"', 'value="weekday_pm"', 'value="weekday_eve"', 'value="weekend"',
    'id="f-agree"', 'name="hp_field"',
    'action: "helper_apply"',
    "신청이 접수됐어요! 관리자 승인 후 전용 보드 링크를 전달해 드립니다.",
    'shared.js?v=20270101-45',
    'content="noindex"',
    "당근 앱에서 위 지역으로", "동네인증을 마쳤어요",
    "결제·송금은 대리하지 않아요",
    "텔레그램 알림 연결"
  ]) {
    assert.ok(applyHtml.includes(needle), "apply.html missing: " + needle);
  }
  for (const label of ["활동명(닉네임)", "구글 이메일 주소", "당근 동네인증 지역", "텔레그램 앱 설치 여부", "주로 응답 가능한 시간대", "평일 오전", "평일 오후", "평일 저녁", "주말"]) {
    assert.ok(applyHtml.includes(label), "missing label: " + label);
  }
  /* 공개 페이지에 helperToken·관리자 비밀·콜백 데이터가 없어야 한다. */
  assert.ok(!/helperToken|\?k=|h_ok:|h_no:|TELEGRAM_|BOT_TOKEN|ADMIN_CHAT|WEBHOOK_SECRET/i.test(applyHtml));
  assert.ok(!/innerHTML\s*=/.test(applyHtml), "신청 값은 textContent 로만 그려야 한다");
});

/* =====================================================================
   1. 순수 함수
   ===================================================================== */

test("Code.gs normalizeApplyRegion_: 시/도 약칭 + 시·군·구 형식으로 정규화", () => {
  const cases = [
    ["대구광역시 북구 산격동", "대구 북구 산격동"],
    ["대구광역시 > 북구", "대구 북구"],
    ["대구 / 북구 / 산격동", "대구 북구 산격동"],
    ["대구 > 북구 | 산격동", "대구 북구 산격동"],
    ["대구 북구", "대구 북구"],
    ["대구광역시북구", "대구 북구"],
    ["부산광역시 해운대구 우동", "부산 해운대구 우동"],
    ["서울특별시 강남구 역삼동", "서울 강남구 역삼동"],
    ["경기도 수원시 영통구 매탄동", "경기 수원시 영통구 매탄동"],
    ["세종특별자치시", "세종"],
    ["세종특별자치시 조치원읍", "세종"],
    ["  대구   달서구  ", "대구 달서구"]
  ];
  for (const [input, expected] of cases) {
    assert.equal(gasCtx.normalizeApplyRegion_(input), expected, "input=" + input);
  }
  for (const bad of ["", "   ", null, undefined, "북구", "대구", "대구광역시", "아무말", "12345", "Seoul Gangnam"]) {
    assert.equal(gasCtx.normalizeApplyRegion_(bad), "", "must reject: " + bad);
  }
  /* 정규화 결과는 기존 권한 지역 매칭(matchesAgentRegions_)에 그대로 쓰인다. */
  assert.equal(gasCtx.matchesAgentRegions("부산광역시 해운대구 중동", "부산 해운대구 우동", 8), true);
  assert.equal(gasCtx.matchesAgentRegions("제주특별자치도 제주시 노형동", "제주 제주시 노형동", 8), true);
});

test("Code.gs validApplyEmail_ · isCheckedFlag_: 이메일 형식과 체크 값", () => {
  for (const ok of ["a@b.co", "hong.kim@gmail.com", "user+tag@naver.com", "x_y-z@sub.example.org"]) {
    assert.equal(gasCtx.validApplyEmail_(ok), ok);
  }
  assert.equal(gasCtx.validApplyEmail_("  hong.kim@gmail.com  "), "hong.kim@gmail.com");
  for (const bad of ["", "plain", "a@b", "a@b.c", "@b.com", "a..b@c.com", "a b@c.com", "+a@b.com", "<x>@b.com", "a@b.com/", "a@-b.com", "a@b-.com", "x".repeat(250) + "@b.com"]) {
    assert.equal(gasCtx.validApplyEmail_(bad), "", "must reject: " + bad);
  }
  for (const v of [true, 1, "1", "true", "TRUE", "on", "yes", "y", "Y"]) assert.equal(gasCtx.isCheckedFlag_(v), true, "truthy: " + v);
  for (const v of [false, 0, "", null, undefined, "0", "false", "off", "no", "n"]) assert.equal(gasCtx.isCheckedFlag_(v), false, "falsy: " + v);
});

test("Code.gs normalizeApplyHours_ · helperApplyHoursLabels_: 허용 시간대만 순서대로", () => {
  assert.deepEqual([...gasCtx.normalizeApplyHours_(["weekend", "weekday_am", "weekend", "night"])], ["weekday_am", "weekend"]);
  assert.deepEqual([...gasCtx.normalizeApplyHours_("weekday_pm,weekday_eve")], ["weekday_pm", "weekday_eve"]);
  assert.deepEqual([...gasCtx.normalizeApplyHours_(null)], []);
  assert.deepEqual([...gasCtx.helperApplyHoursLabels_("weekday_am,weekday_pm,weekday_eve,weekend")], ["평일 오전", "평일 오후", "평일 저녁", "주말"]);
  assert.deepEqual([...gasCtx.helperApplyHoursLabels_("")], []);
});

test("Code.gs parseHelperApplyCallback_: h_ok:/h_no:<appId> 만 허용", () => {
  assert.deepEqual({ ...gasCtx.parseHelperApplyCallback_("h_ok:app_1a2b3c4d") }, { decision: "approve", appId: "app_1a2b3c4d" });
  assert.deepEqual({ ...gasCtx.parseHelperApplyCallback_("h_no:app_0000000a") }, { decision: "reject", appId: "app_0000000a" });
  for (const bad of ["", null, undefined, "h_ok:", "h_ok:app_zzzzzzzz", "h_ok:app_1234567", "h_ok:app_123456789", "h_ok:req_1234", "st:open:req_1798105600000", "x".repeat(65), "h_yes:app_1a2b3c4d"]) {
    assert.equal(gasCtx.parseHelperApplyCallback_(bad), null, "must reject: " + bad);
  }
  /* 기존 상태변경 콜백 파싱은 그대로 동작한다. */
  assert.equal(gasCtx.parseTelegramCallback_("st:open:req_1798105600000").status, "opened");
});

test("Code.gs buildHelperApplyTelegramMessage_: 대기 알림 + 승인/거절 버튼, 상태별 본문", () => {
  const app = {
    appId: "app_1a2b3c4d", name: "해운대토끼", email: "applicant@example.com",
    regions: "부산 해운대구 우동", verified: "1", telegramApp: "yes", hours: "weekday_am,weekend"
  };
  const pending = gasCtx.buildHelperApplyTelegramMessage_(app, "pending");
  assert.equal(pending.text, [
    "<b>[새 대리인 신청] 해운대토끼</b>",
    "지역: 부산 해운대구 우동",
    "이메일: applicant@example.com",
    "동네인증: 완료",
    "텔레그램 앱: 있어요",
    "가능 시간: 평일 오전, 주말",
    "상태: ⏳ 검토 대기"
  ].join("\n"));
  const kb = pending.reply_markup.inline_keyboard;
  assert.equal(kb.length, 1);
  assert.equal(kb[0].length, 2);
  assert.equal(kb[0][0].text, "✅ 승인");
  assert.equal(kb[0][0].callback_data, "h_ok:app_1a2b3c4d");
  assert.equal(kb[0][1].text, "❌ 거절");
  assert.equal(kb[0][1].callback_data, "h_no:app_1a2b3c4d");
  for (const b of kb[0]) assert.ok(Buffer.byteLength(b.callback_data, "utf8") <= 64);

  const approved = gasCtx.buildHelperApplyTelegramMessage_(app, "approved");
  assert.ok(approved.text.endsWith("상태: ✅ 승인 완료"));
  assert.equal(approved.reply_markup.inline_keyboard.length, 0);
  assert.ok(!approved.text.includes("h_ok:"));
  const rejected = gasCtx.buildHelperApplyTelegramMessage_(app, "rejected");
  assert.ok(rejected.text.endsWith("상태: ❌ 거절됨"));
  assert.equal(rejected.reply_markup.inline_keyboard.length, 0);

  /* 옵션 미응답·시간 미선택 + HTML 이스케이프 */
  const plain = gasCtx.buildHelperApplyTelegramMessage_({
    appId: "app_1a2b3c4d", name: "<b>x</b>&", email: "a@b.co", regions: "<i>대구</i>", verified: "", telegramApp: "", hours: ""
  }, "pending");
  assert.ok(!plain.text.includes("<b>x</b>"));
  assert.ok(plain.text.includes("&lt;b&gt;x&lt;/b&gt;&amp;"));
  assert.ok(plain.text.includes("동네인증: 미확인"));
  assert.ok(plain.text.includes("텔레그램 앱: 미응답"));
  assert.ok(plain.text.includes("가능 시간: 미선택"));
  assert.ok(plain.text.includes("텔레그램 앱: 미응답"));
  const tgNo = gasCtx.buildHelperApplyTelegramMessage_(Object.assign({}, app, { telegramApp: "no" }), "pending");
  assert.ok(tgNo.text.includes("텔레그램 앱: 아직 없어요"));

  /* appId 형식이 틀리면 버튼을 붙이지 않는다. */
  const noBtn = gasCtx.buildHelperApplyTelegramMessage_(Object.assign({}, app, { appId: "bad id" }), "pending");
  assert.ok(!noBtn.reply_markup);
});

test("Code.gs buildHelperForwardMessage_: 전용 링크 전달 메시지", () => {
  const token = "a".repeat(40);
  const msg = buildForward(token, "해운대토끼");
  function buildForward(t, n) { return gasCtx.buildHelperForwardMessage_(n, t); }
  assert.ok(msg.text.includes(HELPER_URL + "?k=" + token));
  assert.ok(msg.text.includes("해운대토끼님 대리인 승인이 완료됐어요!"));
  assert.ok(msg.text.includes("[텔레그램 알림 연결]"));
  assert.ok(!msg.text.includes("<script"));
  const evil = gasCtx.buildHelperForwardMessage_("<b>토끼</b>", token);
  assert.ok(evil.text.includes("&lt;b&gt;토끼&lt;/b&gt;"));
  assert.equal(gasCtx.buildHelperForwardMessage_("토끼", "too-short"), null);
  assert.equal(gasCtx.buildHelperForwardMessage_("토끼", ""), null);
});

/* =====================================================================
   2. doPost helper_apply — 신청 접수
   ===================================================================== */

test("helper_apply: 신청 기록 + 권한 대기 행 + 관리자 텔레그램 알림(승인/거절 버튼)", () => {
  resetEnv();
  const res = postAction(applyPayload());
  assert.deepEqual(res, { ok: true, received: true });

  /* 대리인신청 탭 자동 생성 + 신청 기록 */
  const ash = gasState.sheets["대리인신청"];
  assert.ok(ash, "대리인신청 sheet must be created");
  assert.deepEqual(Array.from(ash.data[0]), Array.from(gasCtx.HELPER_APP_HEADERS));
  assert.equal(ash.data.length, 2);
  const row = ash.data[1];
  assert.match(row[0], /^app_[a-f0-9]{8}$/);
  assert.equal(row[1], "applicant@example.com"); /* 소문자 정규화 */
  assert.equal(row[2], "해운대토끼");
  assert.equal(row[3], "부산 해운대구 우동"); /* 지역 정규화 */
  assert.equal(row[4], "1");
  assert.equal(row[5], "yes");
  assert.equal(row[6], "weekday_am,weekend");
  assert.equal(row[7], "1");
  assert.equal(row[8], "pending");
  assert.ok(Number(row[9]) > 0);
  assert.equal(row[9], row[10]);

  /* 권한 탭: role=pending · active=FALSE · 토큰 없음 */
  const pr = permRowsFor("applicant@example.com");
  assert.equal(pr.length, 1);
  assert.equal(pr[0][1], "pending");
  assert.equal(pr[0][2], "해운대토끼");
  assert.equal(pr[0][3], "부산 해운대구 우동");
  assert.equal(pr[0][4], false);
  assert.ok(!pr[0][7], "대기 행에는 helperToken 이 없어야 한다");

  /* 텔레그램: 관리자 개인 chat 으로만 1통 + 승인/거절 버튼 */
  const sends = apiCalls("sendMessage");
  assert.equal(sends.length, 1);
  const payload = sends[0].payload;
  assert.equal(payload.chat_id, ADMIN_CHAT);
  assert.equal(payload.parse_mode, "HTML");
  assert.ok(payload.text.includes("<b>[새 대리인 신청] 해운대토끼</b>"));
  assert.ok(payload.text.includes("이메일: applicant@example.com"));
  assert.ok(payload.text.includes("상태: ⏳ 검토 대기"));
  const kb = payload.reply_markup.inline_keyboard;
  assert.equal(kb.length, 1);
  assert.equal(kb[0][0].text, "✅ 승인");
  assert.equal(kb[0][0].callback_data, "h_ok:" + row[0]);
  assert.equal(kb[0][1].text, "❌ 거절");
  assert.equal(kb[0][1].callback_data, "h_no:" + row[0]);

  /* 공개 응답에는 토큰·appId·비밀이 없다. */
  assert.ok(!/token|helper\?|k=|app_/i.test(JSON.stringify(res)));
});

test("helper_apply: 관리자 알림은 TELEGRAM_ADMIN_CHAT_ID 개인 chat 으로만 보낸다", () => {
  resetEnv({ props: { TELEGRAM_ADMIN_CHAT_ID: "1111111111,2222222222", TELEGRAM_CHAT_ID: "7471144928" } });
  const res = postAction(applyPayload());
  assert.equal(res.ok, true);
  const chats = apiCalls("sendMessage").map((c) => c.payload.chat_id);
  assert.deepEqual(chats.sort(), ["1111111111", "2222222222"]);
  assert.ok(!chats.includes("7471144928"));
});

test("helper_apply: 잘못된 입력은 각 오류 코드로 거절하고 아무것도 저장·발송하지 않는다", () => {
  const cases = [
    [{ name: "   " }, "invalid_name"],
    [{ name: "=== " }, "invalid_name"],
    [{ email: "not-an-email" }, "invalid_email"],
    [{ email: "a@b" }, "invalid_email"],
    [{ email: "" }, "invalid_email"],
    [{ region: "" }, "invalid_region"],
    [{ region: "북구" }, "invalid_region"],
    [{ region: "대구광역시" }, "invalid_region"],
    [{ verified: false }, "not_verified"],
    [{ agree: false }, "not_agreed"]
  ];
  for (const [over, err] of cases) {
    resetEnv();
    const res = postAction(applyPayload(over));
    assert.equal(res.ok, false, "must fail: " + JSON.stringify(over));
    assert.equal(res.error, err, "wrong error for " + JSON.stringify(over));
    assert.equal(gasState.sheets["대리인신청"], undefined, "no app sheet for " + err);
    assert.equal(gasState.sheets["권한"].data.length, 2, "no permission row for " + err);
    assert.equal(apiCalls("sendMessage").length, 0, "no telegram for " + err);
  }
});

test("helper_apply: 같은 이메일의 대기·등록 신청은 중복 거절(대소문자 무시)", () => {
  resetEnv();
  assert.equal(postAction(applyPayload()).ok, true);
  const sends = apiCalls("sendMessage").length;
  const dup = postAction(applyPayload({ name: "다른이름", email: "APPLICANT@example.com" }));
  assert.deepEqual(dup, { ok: false, error: "duplicate_apply" });
  assert.equal(gasState.sheets["대리인신청"].data.length, 2);
  assert.equal(permRowsFor("applicant@example.com").length, 1);
  assert.equal(apiCalls("sendMessage").length, sends);

  /* 이미 활성 대리인인 이메일도 중복 */
  const dup2 = postAction(applyPayload({ email: "helper@example.com" }));
  assert.deepEqual(dup2, { ok: false, error: "duplicate_apply" });
  assert.equal(permRowsFor("helper@example.com").length, 1);
  assert.equal(gasState.sheets["대리인신청"].data.length, 2);
});

test("helper_apply: 허니팟 필드가 채워지면 저장·알림 없이 성공처럼 응답한다", () => {
  resetEnv();
  const res = postAction(applyPayload({ hp_field: "https://spam.example" }));
  assert.deepEqual(res, { ok: true, received: true });
  assert.equal(gasState.sheets["대리인신청"], undefined);
  assert.equal(gasState.sheets["권한"].data.length, 2);
  assert.equal(apiCalls("sendMessage").length, 0);
});

test("helper_apply: 10분 안 신청이 상한을 넘으면 rate_limited", () => {
  resetEnv();
  const now = Date.now();
  const rows = [gasCtx.HELPER_APP_HEADERS.slice()];
  for (let i = 0; i < gasCtx.HELPER_APP_RATE_MAX; i++) {
    rows.push(["app_000000" + i.toString(16).padStart(2, "0"), "old" + i + "@example.com", "오래", "대구 북구", "1", "yes", "", "1", "rejected", now - 1000, now - 1000]);
  }
  gasState.sheets["대리인신청"] = makeSheet("대리인신청", rows);
  gasState.order.push("대리인신청");
  const res = postAction(applyPayload());
  assert.deepEqual(res, { ok: false, error: "rate_limited" });
  assert.equal(gasState.sheets["대리인신청"].data.length, rows.length);
  assert.equal(permRowsFor("applicant@example.com").length, 0);
  assert.equal(apiCalls("sendMessage").length, 0);
});

/* =====================================================================
   3. 대기 행 격리 — 승인 전에는 절대 접근·배정되지 않는다
   ===================================================================== */

test("대기 행 격리: pending 행은 로그인·전용 링크·배정·푸시·텔레그램·관리자 목록 어디에도 잡히지 않는다", () => {
  resetEnv();
  postAction(applyPayload());
  const rows = gasCtx.readPermissionRows_();
  const pendingRow = rows.find((r) => String(r[0]).toLowerCase() === "applicant@example.com");
  assert.ok(pendingRow, "pending row must exist in 권한");
  assert.equal(pendingRow[1], "pending");
  assert.equal(pendingRow[4], false);

  /* Google 로그인 권한 판정: forbidden_email */
  assert.equal(gasCtx.resolveAuth_("applicant@example.com", pendingRow, []).error, "forbidden_email");
  /* active 칸이 실수로 TRUE 여도 pending/rejected 행은 항상 비활성 */
  const forced = pendingRow.slice();
  forced[4] = true;
  assert.equal(gasCtx.permissionRowToAuth_("applicant@example.com", forced).active, false);
  assert.equal(gasCtx.resolveAuth_("applicant@example.com", forced, []).error, "forbidden_email");
  /* 전용 링크 토큰 행 조건(role=helper) 불가 */
  assert.equal(gasCtx.isHelperTokenRow_(forced), false);

  /* 담당 배정·푸시 수신자·텔레그램 대상·관리자 대리인 목록에서 제외 */
  assert.equal(gasCtx.findAssignedHelper_("부산광역시 해운대구 우동"), null);
  assert.ok(!gasCtx.pushRecipientEmails_("부산광역시 해운대구 우동").includes("applicant@example.com"));
  assert.ok(!gasCtx.listAgentsForAdmin_().some((a) => a.name === "해운대토끼"));
  const targets = gasCtx.telegramTargets_("부산광역시 해운대구 우동");
  assert.ok(targets.every((t) => !t.direct));
  assert.ok(!targets.some((t) => t.chatId === "applicant@example.com"));

  /* 관리자 list 응답: agents 에 신청자 없음 · 요청 목록은 그대로 */
  const list = postAction({ action: "list", adminKey: MINIAPP_KEY });
  assert.equal(list.ok, true);
  assert.ok(list.agents.some((a) => a.name === "홍길동"));
  assert.ok(!list.agents.some((a) => a.name === "해운대토끼"));

  /* 임의 토큰으로 helperToken 인증 불가 */
  assert.equal(gasCtx.resolveHelperTokenAuth_("x".repeat(40), rows).error, "unauthorized");
});

test("sheet_(): 새 대리인신청 탭은 요청 시트(시트1)로 선택되지 않는다", () => {
  resetEnv();
  postAction(applyPayload());
  gasState.order = ["대리인신청", "권한", "시트1"];
  assert.equal(gasCtx.sheet_().getName(), "시트1");
});

/* =====================================================================
   4. 텔레그램 콜백 — 관리자 권한 검증
   ===================================================================== */

test("콜백 권한: 웹훅 시크릿·관리자 개인 chat_id·from id 가 아니면 무변경 거절", () => {
  resetEnv();
  const appId = applyAndGetAppId();
  const before = JSON.stringify(gasState.sheets);
  const apiBefore = gasState.calls.length;

  const badSecret = postUpdate(helperCbUpdate("h_ok:" + appId), { tg_secret: "wrong-secret-0000000000" });
  assert.equal(badSecret.ok, false);
  assert.equal(badSecret.error, "unauthorized");

  const noSecret = outJson(gasCtx.doPost({ parameter: {}, postData: { contents: JSON.stringify(helperCbUpdate("h_ok:" + appId)) } }));
  assert.equal(noSecret.error, "unauthorized");

  const otherChat = postUpdate(helperCbUpdate("h_ok:" + appId, { message: { message_id: 77, chat: { id: 999999999, type: "private" } } }));
  assert.equal(otherChat.error, "forbidden_chat");

  const otherFrom = postUpdate(helperCbUpdate("h_ok:" + appId, { from: { id: 999999999, first_name: "남" } }));
  assert.equal(otherFrom.error, "forbidden_chat");

  const groupChat = postUpdate(helperCbUpdate("h_ok:" + appId, { message: { message_id: 77, chat: { id: -1001234567890, type: "group" } } }));
  assert.equal(groupChat.error, "forbidden_chat");

  assert.equal(JSON.stringify(gasState.sheets), before, "no sheet change on rejected callbacks");
  assert.equal(gasState.calls.length, apiBefore, "no Telegram API call on rejected callbacks");
});

test("콜백: 없는 신청 ID 는 not_found 토스트만, 시트 무변경", () => {
  resetEnv();
  gasCtx.helperApplySheet_(true);
  const before = JSON.stringify(gasState.sheets);
  const res = postUpdate(helperCbUpdate("h_ok:app_deadbeef"));
  assert.equal(res.ok, false);
  assert.equal(res.error, "not_found");
  assert.equal(JSON.stringify(gasState.sheets), before);
  const ans = apiCalls("answerCallbackQuery");
  assert.equal(ans.length, 1);
  assert.equal(ans[0].payload.text, "신청을 찾을 수 없어요");
});

/* =====================================================================
   5. 승인 · 멱등성 · 거절
   ===================================================================== */

test("승인(h_ok): 권한 활성화 + 40자 토큰 + 메시지 ✅ 승인 완료 + 전달용 전용 링크 메시지", () => {
  resetEnv();
  postAction(applyPayload());
  /* 승인 후 대리인이 받을 수 있는 요청 확인용 — 같은 지역(부산 해운대구) 요청 1건 추가 */
  gasState.sheets["시트1"].data.push([
    "req_1798105700000", "6261", "12/31 16:30", 1798105700000, "waiting", "에어프라이어", "30,000원", "",
    "https://www.daangn.com/kr/buy-sell/y-5678", "부산광역시 해운대구 중동", 0, "", "buyer", 1798105700000, "", "",
    "abcdefghijklmnopqrstuvwx87654321"
  ]);
  const appId = appIdFromNotice(lastSendPayload());
  const sendsBefore = apiCalls("sendMessage").length;

  const res = postUpdate(helperCbUpdate("h_ok:" + appId));
  assert.equal(res.ok, true);
  assert.equal(res.status, "approved");
  assert.equal(res.duplicate, false);
  assert.equal(res.linkSent, true);

  /* 신청 상태 approved */
  assert.equal(gasState.sheets["대리인신청"].data[1][8], "approved");
  assert.ok(Number(gasState.sheets["대리인신청"].data[1][10]) > 0);

  /* 권한 행: role=helper · active=TRUE · 40자 hex 토큰 */
  const pr = permRowsFor("applicant@example.com");
  assert.equal(pr.length, 1);
  assert.equal(pr[0][1], "helper");
  assert.equal(pr[0][4], true);
  const token = pr[0][7];
  assert.match(token, /^[a-f0-9]{40}$/);
  assert.ok(gasCtx.validHelperToken_(token));
  assert.notEqual(token, EXISTING_HELPER_TOKEN);

  /* answerCallbackQuery 토스트 */
  const ans = apiCalls("answerCallbackQuery");
  assert.equal(ans.length, 1);
  assert.equal(ans[0].payload.callback_query_id, "88001122");
  assert.ok(ans[0].payload.text.includes("승인 완료"));

  /* editMessageText: ✅ 승인 완료 · 버튼 제거 */
  const edits = apiCalls("editMessageText");
  assert.equal(edits.length, 1);
  const ep = edits[0].payload;
  assert.equal(ep.chat_id, ADMIN_CHAT);
  assert.equal(ep.message_id, 77);
  assert.ok(ep.text.includes("상태: ✅ 승인 완료"));
  assert.ok(!ep.text.includes("⏳"));
  assert.equal(ep.reply_markup.inline_keyboard.length, 0);

  /* 전달용 메시지 1통: 이름 + helper.html?k=<token> + 텔레그램 알림 연결 안내 */
  const sends = apiCalls("sendMessage");
  assert.equal(sends.length, sendsBefore + 1);
  const fwd = sends[sends.length - 1].payload;
  assert.equal(fwd.chat_id, ADMIN_CHAT);
  assert.ok(fwd.text.includes("해운대토끼"));
  assert.ok(fwd.text.includes(HELPER_URL + "?k=" + token));
  assert.ok(fwd.text.includes("텔레그램 알림 연결"));
  assert.ok(!fwd.reply_markup);

  /* 공개 콜백 응답에 토큰이 새지 않는다. */
  assert.ok(!JSON.stringify(res).includes(token));

  /* 이제 helperToken 으로 대리인 인증·담당 지역 요청만 조회 가능 */
  const who = postAction({ action: "whoami", helperToken: token });
  assert.equal(who.ok, true);
  assert.equal(who.role, "agent");
  assert.equal(who.via, "helperToken");
  assert.equal(who.name, "해운대토끼");
  assert.deepEqual([...who.regions], ["부산 해운대구 우동"]);
  const list = postAction({ action: "list", helperToken: token });
  assert.equal(list.ok, true);
  assert.equal(list.count, 1);
  assert.equal(list.items[0].code, "6261");
  assert.equal(list.agents, undefined);
  const assigned = gasCtx.findAssignedHelper_("부산광역시 해운대구 우동");
  assert.equal(assigned.name, "해운대토끼");
  const adminList = postAction({ action: "list", adminKey: MINIAPP_KEY });
  assert.ok(adminList.agents.some((a) => a.name === "해운대토끼" && a.role === "helper" && a.active === true));
});

test("승인 멱등성: h_ok 를 다시 눌러도 행 추가·토큰 재발급·전달용 메시지 재발송이 없다", () => {
  resetEnv();
  const appId = applyAndGetAppId();
  postUpdate(helperCbUpdate("h_ok:" + appId));
  const pr = permRowsFor("applicant@example.com");
  const token = pr[0][7];
  const permCount = gasState.sheets["권한"].data.length;
  const appRows = gasState.sheets["대리인신청"].data.length;
  const sends = apiCalls("sendMessage").length;
  const edits = apiCalls("editMessageText").length;

  const again = postUpdate(helperCbUpdate("h_ok:" + appId));
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(again.linkSent, false);
  assert.equal(gasState.sheets["권한"].data.length, permCount, "no duplicate permission row");
  assert.equal(gasState.sheets["대리인신청"].data.length, appRows, "no duplicate application row");
  assert.equal(permRowsFor("applicant@example.com")[0][7], token, "token must not be rotated");
  assert.equal(apiCalls("sendMessage").length, sends, "no duplicate forward message");
  assert.equal(apiCalls("editMessageText").length, edits + 1);
  assert.equal(apiCalls("answerCallbackQuery").at(-1).payload.text, "이미 승인된 신청이에요");
  const ep = apiCalls("editMessageText").at(-1).payload;
  assert.ok(ep.text.includes("상태: ✅ 승인 완료"));
});

test("거절(h_no): 권한 rejected · inactive, 메시지 ❌ 거절됨, 다시 신청하면 새 대기 행이 승인된다", () => {
  resetEnv();
  const appId = applyAndGetAppId();
  const sendsAfterApply = apiCalls("sendMessage").length;

  const res = postUpdate(helperCbUpdate("h_no:" + appId));
  assert.equal(res.ok, true);
  assert.equal(res.status, "rejected");
  assert.equal(res.duplicate, false);
  assert.equal(gasState.sheets["대리인신청"].data[1][8], "rejected");
  const pr = permRowsFor("applicant@example.com");
  assert.equal(pr.length, 1);
  assert.equal(pr[0][1], "rejected");
  assert.equal(pr[0][4], false);
  assert.ok(!pr[0][7]);
  assert.equal(apiCalls("answerCallbackQuery").at(-1).payload.text, "❌ 거절 처리 완료");
  const ep = apiCalls("editMessageText").at(-1).payload;
  assert.ok(ep.text.includes("상태: ❌ 거절됨"));
  assert.equal(ep.reply_markup.inline_keyboard.length, 0);
  assert.equal(apiCalls("sendMessage").length, sendsAfterApply, "no forward message on reject");

  /* 두 번째 거절 클릭은 멱등 */
  const again = postUpdate(helperCbUpdate("h_no:" + appId));
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(apiCalls("answerCallbackQuery").at(-1).payload.text, "이미 거절된 신청이에요");

  /* 거절된 이메일은 다시 신청할 수 있고, 새 pending 행이 승인된다(옛 rejected 행 아님) */
  const reapply = postAction(applyPayload({ name: "다시토끼" }));
  assert.equal(reapply.ok, true);
  const appId2 = appIdFromNotice(lastSendPayload());
  const rowsForEmail = permRowsFor("applicant@example.com");
  assert.equal(rowsForEmail.length, 2);
  assert.equal(rowsForEmail[0][1], "rejected");
  assert.equal(rowsForEmail[1][1], "pending");

  const ok2 = postUpdate(helperCbUpdate("h_ok:" + appId2));
  assert.equal(ok2.ok, true);
  assert.equal(ok2.status, "approved");
  const afterRows = permRowsFor("applicant@example.com");
  const activated = afterRows.find((r) => r[1] === "helper");
  assert.ok(activated, "the new pending row must be activated");
  assert.equal(activated[4], true);
  assert.ok(gasCtx.validHelperToken_(activated[7]));
  assert.equal(activated[2], "다시토끼");
  const stillRejected = afterRows.find((r) => r[1] === "rejected");
  assert.ok(stillRejected && stillRejected[4] === false && !stillRejected[7]);
  assert.equal(gasState.sheets["대리인신청"].data.length, 3);
});

test("거절 후 재신청한 새 대기 행을 거절하면 그 pending 행이 rejected 가 된다", () => {
  resetEnv();
  const appId1 = applyAndGetAppId();
  postUpdate(helperCbUpdate("h_no:" + appId1));
  const appId2 = applyAndGetAppId({ name: "다시토끼" });
  let rows = permRowsFor("applicant@example.com");
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1], "pending");

  const res = postUpdate(helperCbUpdate("h_no:" + appId2));
  assert.equal(res.ok, true);
  assert.equal(res.status, "rejected");
  rows = permRowsFor("applicant@example.com");
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r[1] === "rejected" && r[4] === false && !r[7]), "pending 행까지 rejected 로 바뀌어야 한다");
  /* 이제 다시 신청할 수 있다 */
  assert.equal(postAction(applyPayload({ name: "세번쨀토끼" })).ok, true);
});

test("승인 멱등성: 관리자가 꺼 둔 대리인은 중복 h_ok 로 되살아나지 않는다", () => {
  resetEnv();
  const appId = applyAndGetAppId();
  postUpdate(helperCbUpdate("h_ok:" + appId));
  /* 관리자가 시트에서 active 를 끔 */
  const row = permRowsFor("applicant@example.com")[0];
  row[4] = false;
  const token = row[7];
  const res = postUpdate(helperCbUpdate("h_ok:" + appId));
  assert.equal(res.ok, true);
  assert.equal(res.duplicate, true);
  const after = permRowsFor("applicant@example.com")[0];
  assert.equal(after[4], false, "suspended helper must stay inactive");
  assert.equal(after[7], token);
});

test("이미 승인된 신청은 거절 버튼(h_no)으로 내려가지 않는다", () => {
  resetEnv();
  const appId = applyAndGetAppId();
  postUpdate(helperCbUpdate("h_ok:" + appId));
  const token = permRowsFor("applicant@example.com")[0][7];
  const res = postUpdate(helperCbUpdate("h_no:" + appId));
  assert.equal(res.ok, false);
  assert.equal(res.error, "already_approved");
  assert.equal(apiCalls("answerCallbackQuery").at(-1).payload.text, "이미 승인된 신청이에요");
  const pr = permRowsFor("applicant@example.com")[0];
  assert.equal(pr[1], "helper");
  assert.equal(pr[4], true);
  assert.equal(pr[7], token);
  assert.equal(gasState.sheets["대리인신청"].data[1][8], "approved");
});
