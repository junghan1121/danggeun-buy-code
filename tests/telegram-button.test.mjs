/* v44: 텔레그램 새 요청 알림 — 표준 멘트 탭-투-복사 블록 + '멘트 복사 · 상품 열기' 브리지 버튼 단위 테스트.
   실행: node --test tests/telegram-button.test.mjs (의존성 없음 · Node 18+) */
import test from "node:test";
import assert from "node:assert/strict";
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

function baseItem(over = {}) {
  return {
    code: "5153", title: TITLE, price: "5,000원", toRegion: "대구광역시 북구",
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

test("buildTelegramMessage_: 유효한 당근 URL → 멘트 <pre> 블록 + 2버튼", () => {
  const msg = gasCtx.buildTelegramMessage_(baseItem(), { name: "홍길동", distanceKm: 1.2 }, HELPER);
  assert.ok(msg.text.startsWith("<b>[새 바로구매 요청] 대구광역시 북구</b>"));
  assert.ok(msg.text.includes("상품: " + TITLE));
  assert.ok(msg.text.includes("가격: 5,000원"));
  assert.ok(msg.text.includes("구매코드: 5153"));
  assert.ok(msg.text.includes("담당: 홍길동 · 1.2km"));
  assert.ok(msg.text.includes("멘트 (탭해서 복사):"));
  const m = /<pre>([\s\S]*?)<\/pre>/.exec(msg.text);
  assert.ok(m, "<pre> block must exist");
  assert.equal(m[1], EXPECTED_MENT);
  assert.ok(m[1].includes("[예약중-5153]"));

  const kb = msg.reply_markup.inline_keyboard;
  assert.equal(kb.length, 1);
  assert.equal(kb[0].length, 2);
  assert.equal(kb[0][0].text, "멘트 복사 · 상품 열기");
  assert.equal(kb[0][1].text, "대리인 보드 열기");
  assert.equal(kb[0][1].url, HELPER);
  const bridge = new URL(kb[0][0].url);
  assert.equal(bridge.origin + bridge.pathname, "https://junghan1121.github.io/danggeun-buy-code/open.html");
  assert.equal(bridge.searchParams.get("u"), LISTING);
  assert.equal(bridge.searchParams.get("code"), "5153");
  assert.equal(bridge.searchParams.get("title"), TITLE);
});

test("buildTelegramMessage_: 본문·멘트의 HTML 메타문자를 모두 이스케이프한다", () => {
  const evil = `<script>alert("x")</script> & <b>제목</b>`;
  const msg = gasCtx.buildTelegramMessage_(
    baseItem({ title: evil, toRegion: `<i>대구</i> & 경북`, price: `1<2 & 3>2` }),
    { name: `<u>담당</u> & co`, distanceKm: 0.4 }, HELPER
  );
  assert.ok(!msg.text.includes("<script>"));
  assert.ok(!msg.text.includes("<i>"));
  assert.ok(!msg.text.includes("<u>"));
  assert.ok(msg.text.includes("&lt;script&gt;alert("));
  assert.ok(msg.text.includes("&lt;i&gt;대구&lt;/i&gt; &amp; 경북"));
  assert.ok(msg.text.includes("1&lt;2 &amp; 3&gt;2"));
  /* 허용한 텔레그램 HTML 태그는 <b> · </b> · <pre> · </pre> 뿐이다. */
  const tags = msg.text.match(/<\/?[^>]+>/g) || [];
  for (const tag of tags) {
    assert.ok(["<b>", "</b>", "<pre>", "</pre>"].includes(tag), "unexpected raw tag: " + tag);
  }
  const m = /<pre>([\s\S]*?)<\/pre>/.exec(msg.text);
  assert.ok(m);
  assert.ok(m[1].includes("&lt;script&gt;"));
  assert.ok(!m[1].includes("<script>"));
  assert.ok(m[1].includes("[예약중-5153]"));
});

test("buildTelegramMessage_: URL 이 없거나 당근 URL 이 아니면 '대리인 보드 열기' 1버튼만", () => {
  for (const link of ["", null, undefined, "http://www.daangn.com/kr/buy-sell/x-1",
    "javascript:alert(1)", "https://evil.com/kr/buy-sell/x-1", "https://www.daangn.com.evil.com/x"]) {
    const msg = gasCtx.buildTelegramMessage_(baseItem({ link }), null, "");
    const kb = msg.reply_markup.inline_keyboard;
    assert.equal(kb.length, 1, "one row for link=" + link);
    assert.equal(kb[0].length, 1, "one button for link=" + link);
    assert.equal(kb[0][0].text, "대리인 보드 열기");
    assert.equal(kb[0][0].url, gasCtx.HELPER_URL);
    /* 멘트 블록은 URL 유무와 상관없이 그대로 포함된다. */
    assert.ok(msg.text.includes("<pre>"));
    assert.ok(msg.text.includes("[예약중-5153]"));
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
  assert.ok(openHtml.includes('src="shared.js?v=20261231-44"'));
  assert.ok(openHtml.includes("Dgr.strictDaangnUrl"));
  assert.ok(openHtml.includes("Dgr.buildMent"));
  assert.ok(openHtml.includes("멘트 복사 · 당근 상품 열기"));
  assert.ok(openHtml.includes('rel="noindex"') || openHtml.includes('content="noindex"'));
  assert.ok(!/mentEl\.innerHTML\s*=/.test(openHtml), "멘트는 textContent 로만 그려야 한다");
});
