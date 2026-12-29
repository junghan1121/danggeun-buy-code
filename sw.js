/* 당근 바로구매 대리인 보드 — 웹 푸시 Service Worker
   - push: Apps Script → Cloudflare Worker → 브라우저 푸시 서비스가 보낸
     JSON payload({ title, body, url, tag })를 폰 상단 알림으로 표시한다.
   - notificationclick: helper.html 탭이 열려 있으면 포커스, 없으면 새로 연다.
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
  let url = typeof data.url === "string" && data.url ? data.url : scopeUrl("./helper.html");
  try {
    const parsed = new URL(url, self.location.href);
    const allowed = scopeUrl("./");
    if (!parsed.href.startsWith(allowed)) url = scopeUrl("./helper.html");
  } catch (_) {
    url = scopeUrl("./helper.html");
  }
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
  let target = data.url || scopeUrl("./helper.html");
  try {
    const parsed = new URL(target, self.location.href);
    if (!parsed.href.startsWith(scopeUrl("./"))) target = scopeUrl("./helper.html");
    else target = parsed.href;
  } catch (_) {
    target = scopeUrl("./helper.html");
  }
  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clientList) {
        try {
          const cu = new URL(client.url);
          const tu = new URL(target);
          const sameHelper = cu.origin === tu.origin && /\/helper\.html$/i.test(cu.pathname);
          if (sameHelper || cu.href.split("#")[0] === tu.href.split("#")[0]) {
            await client.focus();
            return;
          }
        } catch (_) {}
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })()
  );
});
