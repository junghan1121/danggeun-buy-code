/* 당근 바로구매 — 웹 푸시 Service Worker (대리인 보드 + 구매자 결과 알림)
   - push: Apps Script → Cloudflare Worker → 브라우저 푸시 서비스가 보낸
     JSON payload({ title, body, url, tag })를 폰 상단 알림으로 표시한다.
   - v50: url 은 같은 사이트 경로(helper.html, ?t=<viewToken> 조회 링크 등) 또는
     https 당근 상품 URL(daangn.com · daangn.co.kr · karrotmarket.com)만 허용한다.
   - notificationclick: 같은 주소의 탭이 열려 있으면 포커스, 없으면 새로 연다.
     (대리인 보드 알림은 열려 있는 helper.html 탭을 우선 포커스한다.)
   - 캐시/오프라인 fetch 핸들러는 두지 않는다(항상 네트워크 최신본 사용). */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function scopeUrl(path) {
  try {
    return new URL(path, self.location.href).href;
  } catch (_) {
    return self.location.href;
  }
}

/* v50: 알림 클릭으로 열 주소 — 앱 경로(같은 scope) 또는 https 당근 상품 URL만 허용.
   그 밖의 주소(외부 피싱 링크 등)는 빈 문자열을 돌려 기본 helper.html로 대체한다. */
function allowedPushUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const parsed = new URL(raw.trim(), self.location.href);
    if (parsed.protocol !== "https:") return "";
    if (parsed.href.startsWith(scopeUrl("./"))) return parsed.href;
    const host = String(parsed.hostname || "").toLowerCase();
    if (/(^|\.)daangn\.(com|co\.kr)$/.test(host) || /(^|\.)karrotmarket\.com$/.test(host)) return parsed.href;
    return "";
  } catch (_) {
    return "";
  }
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    if (event.data) data = event.data.json();
  } catch (_) {
    try {
      data = { body: event.data ? event.data.text() : "" };
    } catch (__) {
      data = {};
    }
  }
  if (!data || typeof data !== "object") data = {};
  const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : "당근 대리인 보드";
  const body = typeof data.body === "string" ? data.body : "";
  const url = allowedPushUrl(data.url) || scopeUrl("./helper.html");
  const tag = typeof data.tag === "string" && data.tag ? data.tag.slice(0, 64) : "dgr-new-request";
  const options = {
    body: body.slice(0, 400),
    icon: scopeUrl("./assets/bunny-carrot-box.png"),
    badge: scopeUrl("./assets/bunny-carrot-box.png"),
    tag: tag,
    renotify: true,
    timestamp: Date.now(),
    data: { url: url }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = allowedPushUrl(data.url) || scopeUrl("./helper.html");
  event.waitUntil(
    (async () => {
      let tu = null;
      try { tu = new URL(target); } catch (_) { tu = null; }
      const appOrigin = new URL(scopeUrl("./")).origin;
      const isHelperTarget = !!tu && tu.origin === appOrigin && /\/helper\.html$/i.test(tu.pathname);
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clientList) {
        try {
          const cu = new URL(client.url);
          /* 같은 주소(?t= 조회 링크 포함)의 탭이 있으면 그 탭을 포커스 */
          if (tu && cu.href.split("#")[0] === tu.href.split("#")[0]) {
            await client.focus();
            return;
          }
          /* 대리인 보드 알림은 기존처럼 열려 있는 helper.html 탭을 우선 포커스 */
          if (isHelperTarget && cu.origin === tu.origin && /\/helper\.html$/i.test(cu.pathname)) {
            await client.focus();
            return;
          }
        } catch (_) {}
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })()
  );
});
