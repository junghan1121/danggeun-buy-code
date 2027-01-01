/* v59: 해피톡 상담 태그 — 상담사 콘솔(부품파인더와 같은 siteId 1000428550)에서 구분되도록
   문의 첫 줄에 [당근바로구매 문의] 를 붙인다.
   - 구매코드 문의(등록 완료 화면·?t= 조회 카드): 기존 3줄 문구 앞에 태그 줄을 붙여 한 통으로 보낸다.
   - 일반 상담(플로팅 '상담하기'): happytalk:open 뒤 3초에 한 세션에 한 번만 보낸다(닫으면 취소).
   v60: 플로팅 '상담하기'도 이 브라우저에 저장된 최신 구매 요청(4자리 코드)이 있으면 카드 '채팅 문의'와
        같은 4줄 문구를 보낸다. 저장된 요청이 없으면 기존 태그 한 줄. 같은 세션에서 같은 코드는 중복 전송하지 않고,
        새 요청(새 코드)이 생기면 새 코드를 보낸다. 카드 '채팅 문의' 동작은 그대로.
   실행: node --test tests/happytalk-tag.test.mjs (의존성 없음 · Node 18+) */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

const TAG = "[당근바로구매 문의]";
const TAG_KEY = "danggeun.happytalk.sourceTagSent";
const SENT_KEY = "danggeun.happytalk.sourceTagSentKey";

/* ---------- index.html 맨 아래 해피톡 SDK <script> 블록 추출 ---------- */
function extractHappytalkScript() {
  const marker = "<script>\n    var ht = null;";
  const at = indexHtml.indexOf(marker);
  assert.ok(at >= 0, "index.html에 해피톡 SDK 스크립트 블록이 있어야 한다");
  const start = indexHtml.indexOf("<script>", at) + "<script>".length;
  const end = indexHtml.indexOf("</script>", start);
  assert.ok(end > start, "해피톡 SDK 스크립트 블록의 끝을 찾아야 한다");
  return indexHtml.slice(start, end);
}

/* ---------- buildHappytalkInquiryText 함수 추출(메인 IIFE 안) ---------- */
function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} 함수를 찾아야 한다`);
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`${name} 함수의 끝을 찾지 못했다`);
}

/* ---------- 가짜 타이머 ---------- */
function makeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, ms = 0) {
      const id = nextId++;
      timers.set(id, { fn, at: now + (Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let pick = null;
        for (const [id, t] of timers) {
          if (t.at <= target && (!pick || t.at < pick.t.at || (t.at === pick.t.at && id < pick.id))) {
            pick = { id, t };
          }
        }
        if (!pick) break;
        timers.delete(pick.id);
        now = pick.t.at;
        pick.t.fn();
      }
      now = target;
    }
  };
}

/* ---------- 해피톡 SDK 블록을 VM에서 실행 ---------- */
function loadHappytalkBlock(opts = {}) {
  const timers = makeTimers();
  const storage = new Map();
  const sessionStorage = opts.brokenStorage
    ? {
        getItem() { throw new Error("storage unavailable"); },
        setItem() { throw new Error("storage unavailable"); }
      }
    : {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => { storage.set(k, String(v)); }
      };

  const insertedScripts = [];
  const localData = new Map(Object.entries(opts.localStorage || {}));
  const localStorage = opts.brokenLocalStorage
    ? {
        get length() { throw new Error("storage unavailable"); },
        key() { throw new Error("storage unavailable"); },
        getItem() { throw new Error("storage unavailable"); }
      }
    : {
        get length() { return localData.size; },
        key: (i) => Array.from(localData.keys())[i] ?? null,
        getItem: (k) => (localData.has(k) ? localData.get(k) : null),
        setItem: (k, v) => { localData.set(k, String(v)); },
        removeItem: (k) => { localData.delete(k); }
      };
  const doc = {
    getElementById: () => null,
    createElement: () => ({
      listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; }
    }),
    getElementsByTagName: () => [{ parentNode: { insertBefore: (s) => insertedScripts.push(s) } }]
  };

  const instances = [];
  class FakeHappytalk {
    constructor(config) {
      this.config = config;
      this.handlers = {};
      this.openCalls = 0;
      this.sent = [];
      this.event = { on: (name, fn) => { (this.handlers[name] = this.handlers[name] || []).push(fn); } };
      instances.push(this);
    }
    open() { this.openCalls++; }
    sendText(text) { this.sent.push(text); }
    emit(name) { for (const fn of this.handlers[name] || []) fn(); }
  }

  const sandbox = {
    console,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    document: doc,
    Happytalk: FakeHappytalk,
    sessionStorage,
    localStorage
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(extractHappytalkScript(), sandbox, { filename: "index.html:happytalk" });

  assert.equal(insertedScripts.length, 1, "SDK 스크립트를 한 번 붙여야 한다");
  const sdkScript = insertedScripts[0];
  sdkScript.listeners.load({});

  return { sandbox, ht: instances[0], instances, timers, storage, sdkScript, localData, localStorage };
}

/* v60: 이 브라우저 localStorage(dgr_item_*)에 저장된 구매자 요청 한 건 */
function savedItem(id, code, item, ts, extra = {}) {
  return {
    id,
    ts,
    code,
    item,
    url: "https://www.daangn.com/kr/search/buy-sell/",
    fromRegion: "",
    toRegion: "서울특별시 강남구 역삼동",
    tip: 0,
    status: "waiting",
    createdAt: "1/1 15:00",
    ...extra
  };
}
function seedLocalStorage(items, extra = {}) {
  const out = { ...extra };
  for (const it of items) out[`dgr_item_${it.id}`] = JSON.stringify(it);
  return out;
}

function expectedInquiryText(title, code) {
  return `${TAG}\n[${title}]\n구매코드: ${code}\n문의드립니다.`;
}

/* ---------- 문의 문구 ---------- */

test("buildHappytalkInquiryText: 구매코드 문의 첫 줄에 [당근바로구매 문의] 태그가 붙는다", () => {
  const fnSrc = extractFunction(indexHtml, "buildHappytalkInquiryText");
  const ctx = vm.createContext({ HAPPYTALK_SOURCE_TAG: TAG });
  vm.runInContext(`${fnSrc}\nthis.build = buildHappytalkInquiryText;`, ctx);

  assert.equal(
    ctx.build("샤오미 모니터", "1732"),
    "[당근바로구매 문의]\n[샤오미 모니터]\n구매코드: 1732\n문의드립니다."
  );
  /* 기존 3줄 문구(상품명·구매코드·인사)는 그대로 두고 맨 앞에 한 줄만 더한다 */
  assert.ok(ctx.build("샤오미 모니터", "1732").endsWith("[샤오미 모니터]\n구매코드: 1732\n문의드립니다."));
  /* 공백 정리·상품명 없을 때 기본 문구·코드 없으면 빈 문구 */
  assert.equal(
    ctx.build("  샤오미   모니터  ", " 1732 "),
    expectedInquiryText("샤오미 모니터", "1732")
  );
  assert.equal(
    ctx.build("", "4455"),
    expectedInquiryText("당근 상품 바로구매 요청", "4455")
  );
  assert.equal(ctx.build("샤오미 모니터", ""), "");
  assert.equal(ctx.build("샤오미 모니터", null), "");
  /* index.html 안에 태그 상수는 정확히 한 가지([당근바로구매 문의])만 쓴다 */
  assert.ok(indexHtml.includes(`const HAPPYTALK_SOURCE_TAG = "${TAG}";`));
  assert.ok(!indexHtml.includes("[부품파인더 문의]"));
});

/* ---------- SDK 설정 ---------- */

test("해피톡 SDK: siteId·siteName(당근바로구매)·categoryId·divisionId 와 로더 설정은 그대로", () => {
  const { ht, sdkScript } = loadHappytalkBlock();
  assert.equal(sdkScript.id, "happytalkSDK");
  assert.equal(sdkScript.async, true);
  assert.equal(sdkScript.src, "https://chat-static.happytalkio.com/sdk/happytalk.chat.v2.min.js");
  assert.deepEqual({ ...ht.config }, {
    siteId: "1000428550",
    siteName: "당근바로구매",
    categoryId: "220806",
    divisionId: "220807"
  });
});

/* ---------- 일반 상담: 3초 뒤 한 세션에 한 번 ---------- */

test("일반 상담: happytalk:open 3초 뒤 [당근바로구매 문의]를 한 세션에 한 번만 보낸다", () => {
  const { ht, timers, storage } = loadHappytalkBlock();
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(2999);
  assert.deepEqual(ht.sent, [], "3초 전에는 보내지 않는다");
  timers.advance(1);
  assert.deepEqual(ht.sent, [TAG]);
  assert.equal(storage.get(TAG_KEY), "1");

  /* 닫았다 다시 열어도 같은 세션에서는 태그를 또 보내지 않는다 */
  ht.emit("happytalk:close");
  ht.emit("happytalk:open");
  timers.advance(10000);
  assert.deepEqual(ht.sent, [TAG]);
});

test("일반 상담: 3초를 기다리는 동안 닫으면 태그를 취소하고, 다음에 열 때 보낸다", () => {
  const { ht, timers, storage } = loadHappytalkBlock();
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(2000);
  ht.emit("happytalk:close");
  timers.advance(10000);
  assert.deepEqual(ht.sent, []);
  assert.equal(storage.has(TAG_KEY), false, "취소한 경우 보냄 기록을 남기지 않는다");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [TAG]);
  assert.equal(storage.get(TAG_KEY), "1");
});

/* ---------- 구매코드 문의 ---------- */

test("구매코드 문의: 태그가 첫 줄에 든 한 통만 보내고, 별도 태그나 중복 문구를 보내지 않는다", () => {
  const { sandbox, ht, timers, storage } = loadHappytalkBlock();
  ht.emit("happytalk:ready");

  const text = expectedInquiryText("샤오미 모니터", "1732");
  assert.equal(sandbox.openHappytalkInquiry(text), true);
  assert.equal(ht.openCalls, 1, "상담창을 연다");

  ht.emit("happytalk:open");
  timers.advance(2999);
  assert.deepEqual(ht.sent, [], "방이 만들어지기 전에는 보내지 않는다");
  timers.advance(1);
  assert.deepEqual(ht.sent, [text]);
  assert.equal(storage.get(TAG_KEY), "1", "이미 태그가 든 문의를 보냈으므로 일반 태그는 생략");

  /* 닫았다 다시 열어도 일반 태그가 따라오지 않는다 */
  ht.emit("happytalk:close");
  ht.emit("happytalk:open");
  timers.advance(10000);
  assert.deepEqual(ht.sent, [text]);
});

test("구매코드 문의: 이미 열려 있어 open 이벤트가 없어도 클릭 3초 뒤 문의 문구를 보낸다", () => {
  const { sandbox, ht, timers } = loadHappytalkBlock();
  ht.emit("happytalk:ready");

  /* 먼저 플로팅 '상담하기'로 열어 둔 상태(일반 태그 타이머가 걸려 있음) */
  ht.emit("happytalk:open");
  const text = expectedInquiryText("자전거 안장", "4455");
  assert.equal(sandbox.openHappytalkInquiry(text), true);
  assert.equal(ht.openCalls, 1);

  /* 일반 태그 타이머는 취소되고, 다시 open 이벤트 없이 문의 문구만 3초 뒤 한 통 */
  timers.advance(3000);
  assert.deepEqual(ht.sent, [text]);
  timers.advance(10000);
  assert.deepEqual(ht.sent, [text]);
});

test("같은 세션에서 일반 상담 태그 뒤에 구매코드 문의를 보내면 문의 문구는 그대로 한 통 더 간다", () => {
  const { sandbox, ht, timers } = loadHappytalkBlock();
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [TAG]);
  ht.emit("happytalk:close");

  const text = expectedInquiryText("샤오미 모니터", "1732");
  sandbox.openHappytalkInquiry(text);
  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [TAG, text]);
  timers.advance(10000);
  assert.deepEqual(ht.sent, [TAG, text]);
});

test("구매코드 문의: SDK 준비 전에 눌러도 ready 뒤 열리고 3초 뒤 문의 문구를 보낸다", () => {
  const { sandbox, ht, timers } = loadHappytalkBlock();
  const text = expectedInquiryText("샤오미 모니터", "1732");

  assert.equal(sandbox.openHappytalkInquiry(text), true);
  assert.equal(ht.openCalls, 0, "ready 전에는 아직 열지 않는다");
  ht.emit("happytalk:ready");
  assert.equal(ht.openCalls, 1, "ready 되면 열림");
  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [text]);
});

/* ---------- v60: 플로팅 '상담하기' — 저장된 최신 요청 4줄 자동 첨부 ---------- */

test("플로팅 상담하기: 저장된 최신 요청이 있으면 그 요청의 4줄 문구를 보낸다(최신 코드·상품명)", () => {
  const older = savedItem("req_old", "1111", "오래된 상품", 1000);
  const newer = savedItem("req_new", "1732", "샤오미 모니터", 2000);
  /* localStorage 저장 순서와 무관하게 ts가 가장 큰 요청을 고른다 */
  const { ht, timers, storage } = loadHappytalkBlock({
    localStorage: seedLocalStorage([newer, older], { "dgr_theme": "light" })
  });
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(2999);
  assert.deepEqual(ht.sent, [], "3초 전에는 보내지 않는다");
  timers.advance(1);
  assert.deepEqual(ht.sent, [expectedInquiryText("샤오미 모니터", "1732")]);
  assert.equal(storage.get(TAG_KEY), "1");
  assert.equal(storage.get(SENT_KEY), JSON.stringify(["code:1732"]));
});

test("플로팅 상담하기: 저장된 요청이 없으면 기존처럼 [당근바로구매 문의] 한 줄을 보낸다", () => {
  const { ht, timers, storage } = loadHappytalkBlock();
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [TAG]);
  assert.equal(storage.get(SENT_KEY), JSON.stringify(["general"]));
});

test("플로팅 상담하기: 예시(sample)·동기화 사본(fromSync)·삭제(dgr_del_)·4자리 코드가 아닌 요청은 최신 요청으로 쓰지 않는다", () => {
  const sample = savedItem("sample_x", "9999", "예시 상품", 9000, { sample: true });
  const synced = savedItem("req_sync", "8888", "다른 기기에서 온 요청", 8000, { fromSync: true });
  const deleted = savedItem("req_del", "7777", "지운 요청", 7000);
  const badCode = savedItem("req_bad", "abc", "코드가 이상한 요청", 6000);
  const { ht, timers } = loadHappytalkBlock({
    localStorage: seedLocalStorage([sample, synced, deleted, badCode], { "dgr_del_req_del": "1" })
  });
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [TAG]);
});

test("플로팅 상담하기: 같은 세션에서 같은 코드로 다시 열면 중복 전송하지 않는다", () => {
  const req = savedItem("req_1", "1732", "샤오미 모니터", 2000);
  const { ht, timers } = loadHappytalkBlock({ localStorage: seedLocalStorage([req]) });
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [expectedInquiryText("샤오미 모니터", "1732")]);

  ht.emit("happytalk:close");
  ht.emit("happytalk:open");
  timers.advance(10000);
  assert.deepEqual(ht.sent, [expectedInquiryText("샤오미 모니터", "1732")]);
});

test("플로팅 상담하기: 같은 세션에서 새 요청(새 코드)을 접수하면 다시 열 때 새 코드 4줄을 보낸다", () => {
  const first = savedItem("req_1", "1732", "샤오미 모니터", 1000);
  const { ht, timers, localData } = loadHappytalkBlock({ localStorage: seedLocalStorage([first]) });
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [expectedInquiryText("샤오미 모니터", "1732")]);
  ht.emit("happytalk:close");

  /* 같은 세션에서 새 요청 접수(Dgr.saveItem → localStorage dgr_item_*) */
  const second = savedItem("req_2", "4455", "자전거 안장", 2000);
  localData.set("dgr_item_req_2", JSON.stringify(second));

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [
    expectedInquiryText("샤오미 모니터", "1732"),
    expectedInquiryText("자전거 안장", "4455")
  ]);

  /* 새 코드도 한 번 보낸 뒤에는 다시 보내지 않는다 */
  ht.emit("happytalk:close");
  ht.emit("happytalk:open");
  timers.advance(10000);
  assert.equal(ht.sent.length, 2);
});

test("플로팅 상담하기: 일반 태그를 먼저 보낸 세션에서도 새 요청이 생기면 그 코드 4줄을 보낸다", () => {
  const { ht, timers, localData } = loadHappytalkBlock();
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [TAG]);
  ht.emit("happytalk:close");

  localData.set("dgr_item_req_1", JSON.stringify(savedItem("req_1", "1732", "샤오미 모니터", 1000)));
  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [TAG, expectedInquiryText("샤오미 모니터", "1732")]);
});

test("플로팅 상담하기: 저장된 요청의 상품명이 비어 있으면 빈 [] 없이 기본 상품명으로 4줄을 만든다", () => {
  const req = savedItem("req_1", "1732", "   ", 1000);
  const { ht, timers } = loadHappytalkBlock({ localStorage: seedLocalStorage([req]) });
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [expectedInquiryText("당근 상품 바로구매 요청", "1732")]);
  assert.ok(!ht.sent[0].includes("[]"));
});

test("플로팅 상담하기: 저장된 요청이 있어도 3초를 기다리는 동안 닫으면 취소하고 다음에 열 때 보낸다", () => {
  const req = savedItem("req_1", "1732", "샤오미 모니터", 1000);
  const { ht, timers, storage } = loadHappytalkBlock({ localStorage: seedLocalStorage([req]) });
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(2000);
  ht.emit("happytalk:close");
  timers.advance(10000);
  assert.deepEqual(ht.sent, []);
  assert.equal(storage.has(SENT_KEY), false);

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [expectedInquiryText("샤오미 모니터", "1732")]);
});

test("카드 문의: 같은 코드의 저장된 요청이 있어도 카드 4줄 한 통만 보내고, 다시 열 때 플로팅 문구를 중복 전송하지 않는다", () => {
  const req = savedItem("req_1", "1732", "샤오미 모니터", 1000);
  const { sandbox, ht, timers } = loadHappytalkBlock({ localStorage: seedLocalStorage([req]) });
  ht.emit("happytalk:ready");

  const text = expectedInquiryText("샤오미 모니터", "1732");
  assert.equal(sandbox.openHappytalkInquiry(text), true);
  ht.emit("happytalk:open");
  timers.advance(2999);
  assert.deepEqual(ht.sent, []);
  timers.advance(1);
  assert.deepEqual(ht.sent, [text]);

  ht.emit("happytalk:close");
  ht.emit("happytalk:open");
  timers.advance(10000);
  assert.deepEqual(ht.sent, [text]);
});

/* ---------- 세션 저장소를 못 쓰는 경우 ---------- */

test("sessionStorage를 못 써도 메모리 가드로 일반 태그를 한 번만 보낸다", () => {
  const { ht, timers } = loadHappytalkBlock({ brokenStorage: true });
  ht.emit("happytalk:ready");

  ht.emit("happytalk:open");
  timers.advance(3000);
  assert.deepEqual(ht.sent, [TAG]);

  ht.emit("happytalk:close");
  ht.emit("happytalk:open");
  timers.advance(10000);
  assert.deepEqual(ht.sent, [TAG]);
});
