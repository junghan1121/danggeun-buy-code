/* 당근 바로구매 요청 보드 — 구매자(index.html) · 대리인(helper.html) 공통 헬퍼 */
(function (global) {
  "use strict";

  const PREFIX = "dgr_item_";
  const DELETED_PREFIX = "dgr_del_";
  const THEME_KEY = "dgr_theme";

  const STATUS_META = {
    waiting: { label: "대기", cls: "st-waiting" },
    asking:  { label: "문의 중", cls: "st-asking" },
    opened:  { label: "열림 성공", cls: "st-opened" },
    closed:  { label: "거절·종료", cls: "st-closed" }
  };

  const SAMPLE_ITEMS = [
    {
      id: "sample_1",
      sample: true,
      code: "K48",
      item: "쿠쿠 3인용 에그 밥솥 (화이트)",
      url: "https://www.daangn.com/kr/search/buy-sell/",
      fromRegion: "대구광역시 북구 침산동",
      toRegion: "전북특별자치도 군산시 나운동",
      tip: 3000,
      status: "waiting",
      createdAt: "예시 · 대기 중"
    },
    {
      id: "sample_2",
      sample: true,
      code: "M27",
      item: "순정 에어컨 필터·소모품 세트",
      url: "https://www.daangn.com/kr/search/buy-sell/",
      fromRegion: "경상북도 경주시 황성동",
      toRegion: "서울특별시 강남구 역삼동",
      tip: 5000,
      status: "opened",
      createdAt: "예시 · 바로구매 열림"
    }
  ];

  /* ---------- safe storage ---------- */
  function storageGet(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function storageSet(key, value) {
    try { localStorage.setItem(key, value); return true; } catch { return false; }
  }
  function storageRemove(key) {
    try { localStorage.removeItem(key); } catch {}
  }
  function storageKeys() {
    const keys = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) keys.push(k);
      }
    } catch {}
    return keys;
  }

  function loadAllItems() {
    const map = new Map();
    const deleted = new Set();
    const keys = storageKeys();
    for (const k of keys) {
      if (k.startsWith(DELETED_PREFIX)) deleted.add(k.slice(DELETED_PREFIX.length));
    }
    for (const s of SAMPLE_ITEMS) {
      if (!deleted.has(s.id)) map.set(s.id, s);
    }
    for (const k of keys) {
      if (!k.startsWith(PREFIX)) continue;
      const id = k.slice(PREFIX.length);
      if (deleted.has(id)) continue;
      try {
        const parsed = JSON.parse(storageGet(k));
        if (parsed && parsed.id) map.set(parsed.id, parsed);
      } catch {}
    }
    return Array.from(map.values()).sort((a, b) => {
      if (!!a.sample !== !!b.sample) return a.sample ? 1 : -1;
      return (b.ts || 0) - (a.ts || 0);
    });
  }

  function saveItem(item) {
    return storageSet(PREFIX + item.id, JSON.stringify(item));
  }

  function deleteItem(id) {
    storageRemove(PREFIX + id);
    storageSet(DELETED_PREFIX + id, "1");
  }

  /* ---------- ment / code / url ---------- */
  function buildMent(item) {
    item = item || {};
    const cleanItem = String(item.item == null ? "" : item.item).replace(/\s+/g, " ").trim();
    const code = String(item.code == null ? "" : item.code).trim();
    const tip = Number(item.tip) || 0;

    const lines = ["안녕하세요!"];
    if (cleanItem) lines.push(`[${cleanItem}]`);
    lines.push("바로구매(택배) 구매를 원하는 타지역 구매자분이 계셔서 연락드려요.");
    if (tip > 0) {
      lines.push(`택배·포장 수고비로 +${tip.toLocaleString("ko-KR")}원을 추가해 드릴게요.`);
    }
    const codePart = code
      ? `결제 후 구매코드 [ ${code} ] 로 인사드릴 예정입니다.`
      : "결제 후 구매코드(발급 후 자동 입력)로 인사드릴 예정입니다.";
    lines.push(`혹시 바로구매 열어 주실 수 있을까요? ${codePart}`);
    return lines.join("\n");
  }

  function genCode(existingCodes) {
    const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    for (let i = 0; i < 80; i++) {
      const c = letters[Math.floor(Math.random() * letters.length)] +
                String(Math.floor(10 + Math.random() * 90));
      if (!existingCodes.has(c)) return c;
    }
    return "P" + String(Date.now()).slice(-3);
  }

  function safeUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const extracted = extractDanggeunUrl(s);
    if (extracted) return extracted;
    if (/^https?:\/\//i.test(s)) return s;
    return "https://" + s;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
    }[c]));
  }

  /* ---------- clipboard (navigator.clipboard → execCommand fallback) ---------- */
  async function copyPlain(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "0";
      ta.style.left = "-9999px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, text.length); } catch {}
      let ok = false;
      try { ok = document.execCommand("copy"); } catch {}
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  /* ---------- toast ---------- */
  function showToast(msg) {
    const t = document.getElementById("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.remove("show"), 1800);
  }

  async function copyWithToast(text, okMsg) {
    const ok = await copyPlain(text);
    showToast(ok ? okMsg : "복사가 막혔어요. 내용을 길게 눌러 직접 복사해 주세요");
    return ok;
  }

  /* ---------- theme (system default + manual toggle, shared across pages) ---------- */
  const mq = typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

  function effectiveTheme() {
    const explicit = document.documentElement.getAttribute("data-theme");
    if (explicit === "dark" || explicit === "light") return explicit;
    return mq && mq.matches ? "dark" : "light";
  }

  function syncThemeButton() {
    const btn = document.getElementById("theme-toggle");
    const label = document.getElementById("theme-label");
    if (!btn) return;
    const cur = effectiveTheme();
    btn.setAttribute("aria-label", cur === "dark" ? "라이트 모드로 전환" : "다크 모드로 전환");
    if (label) label.textContent = cur === "dark" ? "라이트 모드" : "다크 모드";
  }

  function initTheme() {
    const btn = document.getElementById("theme-toggle");
    if (btn) {
      btn.addEventListener("click", () => {
        const next = effectiveTheme() === "dark" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", next);
        storageSet(THEME_KEY, next);
        syncThemeButton();
      });
    }
    if (mq) {
      const onChange = () => {
        if (!document.documentElement.getAttribute("data-theme")) syncThemeButton();
      };
      if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
      else if (typeof mq.addListener === "function") mq.addListener(onChange);
    }
    syncThemeButton();
  }

  /* ---------- 당근 상품 URL → 상품명 자동 추출 ----------
     GitHub Pages는 정적 호스팅이고 daangn.com은 브라우저 fetch를 403/CORS로 막기 때문에
     HTML을 긁지 않고, URL에 들어 있는 슬러그만으로 상품명을 읽습니다.
     예: /kr/buy-sell/<encoded-slug>-<id>  →  decode → 끝의 짧은 ID 토큰 제거 → '-'를 공백으로 */

  function isDaangnHost(hostname) {
    const host = String(hostname || "").toLowerCase().replace(/^www\./, "");
    return host === "daangn.com" || host.endsWith(".daangn.com");
  }

  function cleanExtractedUrl(candidate) {
    let s = String(candidate || "").replace(/[.,;:!?)\]}>'"」』）]+$/u, "");
    if (!s) return "";
    if (/^http:\/\//i.test(s)) s = "https://" + s.slice(7);
    return s;
  }

  /* 당근 앱의 "링크 복사"는 "당근에서 이 글을 확인해보세요!\nhttps://www.daangn.com/..."
     처럼 문구가 앞에 붙은 공유 텍스트를 만든다. 그 안에서 당근 URL 하나만 뽑는다. */
  function extractDanggeunUrl(raw) {
    const text = String(raw == null ? "" : raw).replace(/\u00a0/g, " ");
    if (!text.trim()) return "";
    const urlRe = /https?:\/\/[^\s<>"{}|\\^`]+/gi;
    let m;
    while ((m = urlRe.exec(text)) !== null) {
      const cand = cleanExtractedUrl(m[0]);
      if (!cand) continue;
      try {
        if (isDaangnHost(new URL(cand).hostname)) return cand;
      } catch {}
    }
    // 스킴이 빠진 "www.daangn.com/kr/buy-sell/..." 형태도 허용
    const bare = text.match(/(?:^|\s)((?:www\.)?daangn\.com\/[^\s<>"{}|\\^`]+)/i);
    if (bare) {
      const cand = cleanExtractedUrl("https://" + bare[1]);
      try {
        if (isDaangnHost(new URL(cand).hostname)) return cand;
      } catch {}
    }
    return "";
  }

  function parseDanggeunUrl(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return { status: "empty" };

    const extracted = extractDanggeunUrl(s);
    if (!extracted) {
      if (/https?:\/\/[^\s<>"{}|\\^`]+/i.test(s)) return { status: "other-domain" };
      return { status: "invalid" };
    }

    let u;
    try {
      u = new URL(extracted);
    } catch {
      return { status: "invalid" };
    }

    if (!isDaangnHost(u.hostname)) return { status: "other-domain" };

    const path = u.pathname || "";

    // https://www.daangn.com/kr/buy-sell/<encoded-slug>-<id> (optional trailing slash / query / hash)
    const m = path.match(/^(?:\/[a-zA-Z]{2})?\/buy-sell\/([^/]+)\/?$/);
    if (m) {
      let slug = m[1];
      try { slug = decodeURIComponent(slug); } catch {}
      // 끝의 짧은 영숫자 ID 토큰(8~16자, 예: dg748wauxdm2) 제거
      const idMatch = slug.match(/^(.*)-([a-z0-9]{8,16})$/);
      if (idMatch && idMatch[1].trim()) slug = idMatch[1];
      const title = slug.replace(/-+/g, " ").replace(/\s+/g, " ").trim();
      if (title) return { status: "ok", title, url: extracted };
      return { status: "none", url: extracted };
    }

    // https://www.daangn.com/articles/123456789  (숫자만 있는 짧은 링크 — 상품명 없음)
    if (/^(?:\/[a-zA-Z]{2})?\/articles\/\d+\/?$/i.test(path)) {
      return { status: "short", url: extracted };
    }

    return { status: "none", url: extracted };
  }

  global.Dgr = {
    PREFIX,
    DELETED_PREFIX,
    THEME_KEY,
    STATUS_META,
    SAMPLE_ITEMS,
    storageGet,
    storageSet,
    storageRemove,
    storageKeys,
    loadAllItems,
    saveItem,
    deleteItem,
    buildMent,
    genCode,
    safeUrl,
    escapeHtml,
    copyPlain,
    copyWithToast,
    showToast,
    initTheme,
    extractDanggeunUrl,
    parseDanggeunUrl
  };
})(window);
