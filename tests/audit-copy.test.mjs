/* v54 (2027-01-02 AI 팀 점검 Top 3): 문구·개인정보처리방침 정리 정적 테스트.
   - index.html: '보통 몇 시간 안에…' 약속 문구 제거 · '수수료 0원' 문구는 버튼 아래 한 곳만(보이는 곳)
   - privacy.html: 문의 이메일 게시 · 텔레그램 chat_id · 브라우저 푸시 구독 정보 · Telegram 국외이전 고지
   - Code.gs buildHelperForwardMessage_: '보드 하단 [브라우저 알림 켜기]' 문구 통일
   - worker/index.js: POST /tg-webhook 라우트 존재
   실행: node --test tests/audit-copy.test.mjs (의존성 없음 · Node 18+) */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const privacyHtml = fs.readFileSync(path.join(ROOT, "privacy.html"), "utf8");
const applyHtml = fs.readFileSync(path.join(ROOT, "apply.html"), "utf8");
const codeGs = fs.readFileSync(path.join(ROOT, "sync", "Code.gs"), "utf8");
const workerJs = fs.readFileSync(path.join(ROOT, "worker", "index.js"), "utf8");

function countMatches(haystack, re) {
  return (haystack.match(re) || []).length;
}
function inlineScripts(html) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}

test("vm.Script 문법 검사: index.html · privacy.html inline script", () => {
  for (const [name, html] of [["index.html", indexHtml], ["privacy.html", privacyHtml]]) {
    const scripts = inlineScripts(html);
    assert.ok(scripts.length >= 1, name + " inline script 가 있어야 한다");
    scripts.forEach((src, i) => {
      assert.doesNotThrow(() => new vm.Script(src, { filename: name + "#script" + i }));
    });
  }
});

test("index.html v61: '보통 몇 시간 안에…' 약속 문구를 뺐고 '수수료 0원' 문구는 버튼 아래 한 곳(보이는 곳)에만 있다", () => {
  assert.ok(!indexHtml.includes("보통 몇 시간 안에"), "시간 약속 문구가 남아 있으면 안 된다");
  assert.ok(!indexHtml.includes("몇 시간 안에 대리인"), "시간 약속 문구가 남아 있으면 안 된다");
  assert.ok(!indexHtml.includes('class="issued-eta"'), "발급 배너의 시간 약속 span 제거");
  /* '수수료 0원' 은 정확히 1곳 — 요청 버튼 바로 아래 #fee-note 이고 hidden 이 아니다. */
  assert.equal(countMatches(indexHtml, /수수료 0원/g), 1, "'수수료 0원' 문구는 1곳만");
  assert.ok(indexHtml.includes('<p class="fee-note" id="fee-note">무료 테스트 기간 · 수수료 0원</p>'), "보이는 한 곳(#fee-note)만 남긴다");
  assert.ok(!indexHtml.includes('class="ment-foot'), "멘트 미리보기의 숨은 중복 문구 제거");
  assert.ok(!indexHtml.includes("무료 테스트 중 (수수료 0원)"), "발급 1단계의 숨은 중복 문구 제거");
});

test("privacy.html: 문의 이메일 게시 · 텔레그램 chat_id · 브라우저 푸시 구독 정보 · Telegram 국외이전 고지", () => {
  /* 문의처 — '별도 문의처 없음' 문구를 빼고 공개 문의 이메일을 게시한다. */
  assert.ok(!privacyHtml.includes("별도 문의처를 게시하지 않으며"), "문의처 미게시 문구가 남아 있으면 안 된다");
  assert.ok(!privacyHtml.includes("별도의 보호책임자·문의처·사업자 정보를 게시하지 않으며"), "문의처 미게시 문구가 남아 있으면 안 된다");
  assert.ok(privacyHtml.includes("faction.ami@gmail.com"), "공개 문의 이메일 게시");
  assert.ok(privacyHtml.includes('href="mailto:faction.ami@gmail.com"'), "문의 이메일 링크");
  /* 알림 데이터 고지 */
  assert.ok(privacyHtml.includes("chat_id"), "텔레그램 chat_id 수집 고지");
  assert.ok(privacyHtml.includes("텔레그램"), "텔레그램 고지");
  assert.ok(privacyHtml.includes("브라우저 알림(웹 푸시) 구독 정보"), "브라우저 푸시 구독 정보 고지");
  assert.ok(privacyHtml.includes("endpoint"), "푸시 구독 주소(endpoint) 항목");
  assert.ok(privacyHtml.includes("암호화 키"), "푸시 암호화 키 항목");
  /* 국외이전(처리위탁) 표에 Telegram 행 */
  const start = privacyHtml.indexOf('aria-labelledby="p3"');
  const end = privacyHtml.indexOf("</section>", start);
  const section3 = privacyHtml.slice(start, end);
  assert.ok(section3.includes("<th>Telegram</th>"), "처리위탁·국외이전 표에 Telegram 행");
  assert.ok(section3.includes("해외 서버"), "국외이전(해외 서버) 안내");
  assert.ok(section3.includes("텔레그램 봇 API"));
  assert.ok(section3.includes("Cloudflare, Inc."), "기존 Cloudflare 행 유지");
  /* 시행일 갱신 */
  assert.ok(privacyHtml.includes("시행일 2027년 1월 2일"));
  assert.ok(privacyHtml.includes("<strong>2027년 1월 2일</strong>"));
  /* 개인정보처리방침 링크는 apply.html·index.html 에서 그대로 이어진다. */
  assert.ok(applyHtml.includes('href="privacy.html"'));
  assert.ok(indexHtml.includes('href="privacy.html"'));
});

test("Code.gs v54: buildHelperForwardMessage_ 안내문은 '보드 하단 [브라우저 알림 켜기]'", () => {
  const start = codeGs.indexOf("function buildHelperForwardMessage_(name, token)");
  const end = codeGs.indexOf("function buildHelperOnboardingMessage_", start);
  assert.ok(start > 0 && end > start);
  const fn = codeGs.slice(start, end);
  assert.ok(fn.includes("텔레그램을 안 쓰면 보드 하단 [브라우저 알림 켜기]를 누르면 돼요."), fn);
  assert.ok(!fn.includes("보드 상단"), "buildHelperForwardMessage_ 에 '보드 상단' 이 남아 있으면 안 된다");
  /* 코드(문자열 리터럴)에는 '보드 상단 [브라우저 알림 켜기]' 안내가 남아 있지 않다 — 주석의 변경 이력은 제외하고 본다. */
  const codeOnly = codeGs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\*.*$/gm, "");
  assert.ok(!codeOnly.includes("보드 상단 [브라우저 알림 켜기]"), "Code.gs 코드에 '보드 상단 [브라우저 알림 켜기]' 문구가 없다");
  assert.ok(codeOnly.includes("보드 하단 [브라우저 알림 켜기]"));
});

test("worker/index.js v54: POST /tg-webhook 라우트 · 시크릿 헤더 검증 · 즉시 200 · waitUntil 전달", () => {
  assert.ok(workerJs.includes('url.pathname === "/tg-webhook"'));
  assert.ok(workerJs.includes("X-Telegram-Bot-Api-Secret-Token"));
  assert.ok(workerJs.includes("TELEGRAM_WEBHOOK_SECRET"));
  assert.ok(workerJs.includes("function handleTelegramWebhook("));
  assert.ok(workerJs.includes("ctx.waitUntil(task)"));
  assert.ok(workerJs.includes('new Response("ok"'), "텔레그램에는 200 OK 본문 ok");
  assert.ok(workerJs.includes("tg_secret="), "Apps Script /exec 로는 tg_secret 쿼리로 전달");
});
