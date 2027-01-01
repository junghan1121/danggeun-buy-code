/* v61: 타지역 매물 먼저 찾기 — 접힌 채로 시작하는 당근 공식 검색 딥링크 도우미.
   - index.html 이 당근을 조회하지 않고(스크래핑·API 호출 0) 공식 검색 URL만 만든다.
   - 동네는 API(regions/keyword)로 직접 확인한 54곳의 ID 만 쓴다(추측 ID 금지).
   - 검색어만: https://www.daangn.com/kr/buy-sell/?search=<검색어>&only_on_sale=true
   - 동네 선택: 같은 URL 에 &in=<동네ID> (2027-01-01 라이브 확인).
   실행: node --test tests/search-helper.test.mjs (의존성 없음 · Node 18+) */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

/* ---------- index.html 메인 IIFE 안의 v61 순수 함수 블록 추출 ---------- */
function extractSearchCore() {
  const start = indexHtml.indexOf("const SEARCH_BASE_URL = ");
  assert.ok(start >= 0, "index.html에 SEARCH_BASE_URL 상수가 있어야 한다");
  const end = indexHtml.indexOf("function initSearchHelper()", start);
  assert.ok(end > start, "initSearchHelper 함수가 있어야 한다");
  return indexHtml.slice(start, end);
}

function loadSearchApi() {
  const sandbox = {};
  vm.runInNewContext(
    extractSearchCore() +
      "\nthis.__api = { SEARCH_REGIONS, SEARCH_BASE_URL, buildDaangnSearchUrl, normalizeSearchRegionName, findSearchRegion };",
    sandbox
  );
  return sandbox.__api;
}

const api = loadSearchApi();

/* ---------- 마크업 ---------- */
test("검색 도우미는 <details> 카드로 기본 접힘 상태다", () => {
  const m = indexHtml.match(/<details class="card search-card" id="search-card">/);
  assert.ok(m, "#search-card 는 <details class=\"card search-card\"> 여야 한다");
  const openTag = indexHtml.slice(m.index, indexHtml.indexOf(">", m.index) + 1);
  assert.ok(!/\sopen\b/.test(openTag), "기본 접힘(open 속성 없음)이어야 첫 화면이 깔끔하다");
  const summary = indexHtml.slice(m.index, indexHtml.indexOf("</summary>", m.index));
  assert.ok(summary.includes("🔍 타지역 매물 먼저 찾기"), "요약 줄 문구");
});

test("검색 도우미 카드는 상품 링크 카드 바로 아래, 내 요청 카드 앞에 둔다", () => {
  const reqAt = indexHtml.indexOf('<section class="card" id="new-request"');
  assert.ok(reqAt > 0, "새 요청 카드");
  const reqEnd = indexHtml.indexOf("</section>", reqAt);
  const cardAt = indexHtml.indexOf('id="search-card"');
  const myReqAt = indexHtml.indexOf('<section class="card my-requests hidden" id="my-requests"');
  assert.ok(reqEnd > reqAt && cardAt > reqEnd, "새 요청 카드 뒤에 있어야 한다");
  assert.ok(myReqAt > cardAt, "내 요청 카드보다 위에 있어야 한다");
});

test("당근에서 열기 링크는 새 탭·noopener 로 열고, 검색어 전에는 꺼져 있다", () => {
  const m = indexHtml.match(/<a [^>]*id="btn-search-open"[^>]*>[^<]*<\/a>/);
  assert.ok(m, "#btn-search-open 앵커가 있어야 한다");
  const tag = m[0];
  assert.ok(tag.includes('target="_blank"'));
  assert.ok(tag.includes('rel="noopener noreferrer"'));
  assert.ok(tag.includes('aria-disabled="true"'), "처음에는 검색어가 없어 꺼진 상태");
  assert.ok(!/\shref=/.test(tag), "처음에는 href 가 없어야 한다");
  assert.ok(tag.includes("당근에서 열기 ↗"), "버튼 문구");
  const openFn = indexHtml.slice(indexHtml.indexOf("function initSearchHelper()"));
  assert.ok(openFn.includes('open.setAttribute("href", url)'));
  assert.ok(openFn.includes('open.classList.toggle("is-off", !on)'));
});

test("안내 한 줄과 빠른 동네 칩은 확인된 동네만 가리킨다", () => {
  assert.ok(
    indexHtml.includes("마음에 드는 상품 링크를 복사해서 위 입력창에 붙여넣어 주세요."),
    "상품 링크 입력칸으로 이어 주는 안내 한 줄"
  );
  const pills = [...indexHtml.matchAll(/data-search-region="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(pills.length >= 3, "빠른 동네 칩");
  for (const label of pills) {
    const hit = api.findSearchRegion(label);
    assert.equal(hit.reason, "ok", `칩 ${label} 은 목록에서 찾을 수 있어야 한다`);
    assert.equal(hit.region.label, label);
  }
});

/* ---------- 동네 목록 ---------- */
test("동네 목록은 ID·이름이 모두 다르고, 검증된 동 단위 ID(숫자)만 쓴다", () => {
  const rows = api.SEARCH_REGIONS;
  assert.ok(Array.isArray(rows) && rows.length >= 50, "동네 목록(54곳)");
  const ids = new Set();
  const labels = new Set();
  for (const [id, label] of rows) {
    assert.ok(Number.isInteger(id) && id > 0, `ID 는 양의 정수: ${id}`);
    assert.ok(typeof label === "string" && /^[가-힣]+(?: [가-힣0-9]+){1,3}$/.test(label), `지역 이름 형식: ${label}`);
    assert.ok(!ids.has(id), `ID 중복: ${id}`);
    assert.ok(!labels.has(label), `이름 중복: ${label}`);
    ids.add(id);
    labels.add(label);
  }
  // 대표 확인값 (2027-01-01 당근 regions/keyword 응답)
  const pair = (id) => Array.from(rows.find((r) => r[0] === id));
  assert.deepEqual(pair(5663), [5663, "대구 수성구 범어동"]);
  assert.deepEqual(pair(231), [231, "서울 마포구 합정동"]);
  assert.deepEqual(pair(6026), [6026, "부산 해운대구 우동"]);
});

/* ---------- URL 만들기 ---------- */
test("검색어만 있으면 공식 검색 URL(only_on_sale=true)을 만든다", () => {
  assert.equal(
    api.buildDaangnSearchUrl("아이폰 15", null),
    "https://www.daangn.com/kr/buy-sell/?search=%EC%95%84%EC%9D%B4%ED%8F%B0%2015&only_on_sale=true"
  );
  assert.equal(
    api.buildDaangnSearchUrl("  자전거  ", ""),
    "https://www.daangn.com/kr/buy-sell/?search=%EC%9E%90%EC%A0%84%EA%B1%B0&only_on_sale=true"
  );
});

test("동네를 고르면 &in=<동네ID> 를 붙인다", () => {
  assert.equal(
    api.buildDaangnSearchUrl("자전거", 5663),
    "https://www.daangn.com/kr/buy-sell/?in=5663&search=%EC%9E%90%EC%A0%84%EA%B1%B0&only_on_sale=true"
  );
  assert.ok(api.buildDaangnSearchUrl("자전거", 231).startsWith("https://www.daangn.com/kr/buy-sell/?in=231&search="));
});

test("검색어가 비면 URL 을 만들지 않고, 공백·특수문자는 안전하게 인코딩한다", () => {
  assert.equal(api.buildDaangnSearchUrl("", 5663), "");
  assert.equal(api.buildDaangnSearchUrl("   ", 5663), "");
  assert.equal(api.buildDaangnSearchUrl(null, null), "");
  const url = api.buildDaangnSearchUrl("a&b?c=1 #딜", 5663);
  assert.equal(
    url,
    "https://www.daangn.com/kr/buy-sell/?in=5663&search=a%26b%3Fc%3D1%20%23%EB%94%9C&only_on_sale=true"
  );
  assert.ok(url.startsWith("https://www.daangn.com/kr/buy-sell/?"), "당근 공식 주소만");
});

/* ---------- 동네 이름 찾기 ---------- */
test("전체 이름·붙여 쓴 이름·유일한 동 이름은 그 동네로 찾는다", () => {
  assert.equal(api.findSearchRegion("대구 수성구 범어동").region.id, 5663);
  assert.equal(api.findSearchRegion("대구수성구범어동").region.id, 5663);
  assert.equal(api.findSearchRegion("범어동").region.id, 5663);
  assert.equal(api.findSearchRegion("  범어동 ").region.id, 5663);
  assert.equal(api.findSearchRegion("대구 범어동").region.id, 5663);
  assert.equal(api.findSearchRegion("수성구 범어동").region.id, 5663);
  assert.equal(api.findSearchRegion("합정동").region.id, 231);
  assert.equal(api.findSearchRegion("제주 연동").region.id, 3834);
});

test("같은 이름이 여러 곳이면 ambiguous, 없으면 unknown, 비면 empty", () => {
  assert.equal(api.findSearchRegion("중동").reason, "ambiguous");
  assert.equal(api.findSearchRegion("중동").region, null);
  assert.equal(api.findSearchRegion("부산 중동").region.id, 6029);
  assert.equal(api.findSearchRegion("부천 중동").region.id, 1420);
  assert.equal(api.findSearchRegion("서울 범어동").reason, "unknown", "다른 도시 이름이 붙으면 다른 동네로 넘기지 않는다");
  assert.equal(api.findSearchRegion("해운대구").reason, "unknown", "구 이름만으로는 동네를 추측하지 않는다");
  assert.equal(api.findSearchRegion("없는동").reason, "unknown");
  assert.equal(api.findSearchRegion("").reason, "empty");
  assert.equal(api.findSearchRegion("   ").reason, "empty");
});

test("동네를 못 찾으면 안내 문구를 띄우고 동네 없이 검색어로만 연다", () => {
  const fn = indexHtml.slice(indexHtml.indexOf("function initSearchHelper()"));
  assert.ok(fn.includes("목록에 없는 동네예요 · 지금은 동네 없이 검색어로만 열립니다."));
  assert.ok(fn.includes("같은 이름의 동네가 여러 곳이에요 · 시·구까지 적어 주세요. (지금은 동네 없이 검색)"));
  assert.ok(fn.includes('note.classList.toggle("hidden", !note.textContent)'));
  assert.ok(fn.includes("buildDaangnSearchUrl(kw.value, res.region ? res.region.id : null)"));
  assert.ok(indexHtml.includes("initSearchHelper();"), "init 에서 호출");
});

/* ---------- 안전: 페이지가 당근을 조회하지 않는다 ---------- */
test("검색 도우미 블록은 fetch·XHR·당근 API 를 쓰지 않는다", () => {
  const core = extractSearchCore();
  for (const banned of ["fetch(", "XMLHttpRequest", "sendBeacon", "regions/keyword", "api/v1", "innerHTML"]) {
    assert.ok(!core.includes(banned), `검색 도우미 코어에 ${banned} 가 없어야 한다`);
  }
  assert.ok(!indexHtml.includes("api/v1/regions"), "index.html 어디에서도 당근 지역 API 를 부르지 않는다");
  assert.equal(api.SEARCH_BASE_URL, "https://www.daangn.com/kr/buy-sell/");
});

test("기존 요청 흐름의 핵심 요소는 그대로 남아 있다", () => {
  for (const id of ['id="f-url"', 'id="btn-submit"', 'id="issued-box"', 'id="my-requests"', 'id="lookup-card"']) {
    assert.ok(indexHtml.includes(id), `${id} 유지`);
  }
});
