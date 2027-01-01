/* 당근 바로구매 요청 보드 — 구매자(index.html) · 대리인(helper.html) 공통 헬퍼 */
(function (global) {
  "use strict";

  const PREFIX = "dgr_item_";
  const DELETED_PREFIX = "dgr_del_";
  const THEME_KEY = "dgr_theme";
  /* v28: Google 로그인 ID 토큰은 sessionStorage에만 보관한다(탭을 닫으면 사라짐 · localStorage에 남기지 않음). */
  const ID_TOKEN_KEY = "dgr_google_id_token";
  /* v39: 대리인 전용 링크(?k=helperToken) 모드 — URL의 k 값을 이 페이지 메모리에만 둔다(localStorage·sessionStorage 미저장).
     값이 있으면 syncPull·pushStatus·flushPending 이 id_token 대신 helperToken 을 보낸다. */
  let helperTokenMode = "";
  function getHelperToken() { return helperTokenMode; }
  function setHelperToken(t) { helperTokenMode = String(t == null ? "" : t).trim(); return helperTokenMode; }
  function clearHelperToken() { helperTokenMode = ""; }

  const STATUS_META = {
    waiting: { label: "대기", cls: "st-waiting" },
    asking:  { label: "문의 중", cls: "st-asking" },
    opened:  { label: "열림 성공", cls: "st-opened" },
    closed:  { label: "거절·종료", cls: "st-closed" }
  };

  /* 거절 사유 — 거절됨(closed) 상태에서 1탭으로 고르는 화이트리스트. 서버(Code.gs)와 같은 목록. */
  const REJECT_REASONS = ["무응답", "거절", "판매 완료", "기타"];
  /* v41: 서버(checkListingStatusesNow)가 자동으로 기록하는 종료 사유 — 표시 전용(수동 칩 아님). */
  const AUTO_REASONS = ["당근 판매완료 자동 감지", "당근 게시글 삭제 자동 감지"];
  function normalizeReason(v) {
    const s = String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    return REJECT_REASONS.indexOf(s) >= 0 || AUTO_REASONS.indexOf(s) >= 0 ? s : "";
  }

  const SAMPLE_ITEMS = [
    {
      id: "sample_1",
      sample: true,
      code: "4827",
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
      code: "6153",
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
  function sessionGet(key) {
    try { return sessionStorage.getItem(key); } catch { return null; }
  }
  function sessionSet(key, value) {
    try { sessionStorage.setItem(key, value); return true; } catch { return false; }
  }
  function sessionRemove(key) {
    try { sessionStorage.removeItem(key); } catch {}
  }

  /* ---------- Google 로그인 (대리인 보드 잠금, v28) ----------
     ID 토큰은 서버(Apps Script)가 Google tokeninfo로 검증하고 허용 이메일 명단과 대조한다.
     여기서는 토큰을 sessionStorage에만 잠시 보관하고, 만료·이메일을 읽는 데만 쓴다. */
  function decodeJwtPayload(token) {
    try {
      const parts = String(token || "").split(".");
      if (parts.length < 2) return null;
      const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const pad = b64 + "===".slice((b64.length + 3) % 4);
      const bin = atob(pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const json = typeof TextDecoder === "function" ? new TextDecoder().decode(bytes) : decodeURIComponent(escape(bin));
      return JSON.parse(json);
    } catch { return null; }
  }
  function getIdToken() {
    const t = sessionGet(ID_TOKEN_KEY) || "";
    return typeof t === "string" ? t : "";
  }
  function setIdToken(token) {
    const t = String(token || "").trim();
    if (!t) return false;
    return sessionSet(ID_TOKEN_KEY, t);
  }
  function clearIdToken() {
    sessionRemove(ID_TOKEN_KEY);
  }
  function getTokenClaims(token) {
    return decodeJwtPayload(token !== undefined ? token : getIdToken());
  }
  function getTokenEmail(token) {
    const c = getTokenClaims(token);
    return c && typeof c.email === "string" ? c.email.toLowerCase() : "";
  }
  /* exp까지 30초 이상 남았으면 true. 만료된 토큰은 서버에 보내기 전에 먼저 로그아웃 처리한다. */
  function isTokenFresh(token, skewMs) {
    const t = token !== undefined ? token : getIdToken();
    const c = getTokenClaims(t);
    const exp = c ? Number(c.exp) : 0;
    if (!isFinite(exp) || exp <= 0) return false;
    return exp * 1000 > Date.now() + (skewMs === undefined ? 30000 : skewMs);
  }
  function whoami(idToken) {
    const t = String(idToken === undefined ? getIdToken() : idToken).trim();
    if (!t) return Promise.resolve({ ok: false, error: "unauthorized" });
    return syncPost({ action: "whoami", id_token: t }).then(res => res || { ok: false, error: "network" });
  }
  /* v39: 대리인 전용 링크 토큰으로 권한 확인 — Google 로그인 없이 whoami(helperToken). */
  function helperWhoami(helperToken) {
    const t = String(helperToken === undefined ? helperTokenMode : helperToken).trim();
    if (!t) return Promise.resolve({ ok: false, error: "unauthorized" });
    return syncPost({ action: "whoami", helperToken: t }).then(res => res || { ok: false, error: "network" });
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
  /* v31: 판매자에게 보낼 멘트 — 요청 폼을 2단계로 간소화하며 금액 추가 안내 문구를 뺏다.
     - 예전 요청(레거시 항목)에 금액 필드(tip)가 남아 있어도 멘트에는 절대 넣지 않는다.
     - v43: 제목 앞에 [예약중-{구매코드}]를 적어 달라고 요청한다(다른 사람이 먼저 결제하지 못하게 제목에 표시 · 결제 후 구매자가 당근 채팅으로 코드를 보냄).
       item.code가 비어 있으면(예외 안전망) 예약중 처리만 요청한다. */
  function buildMent(item) {
    item = item || {};
    const cleanItem = String(item.item == null ? "" : item.item).replace(/\s+/g, " ").trim();
    const cleanCode = String(item.code == null ? "" : item.code).trim();

    const lines = ["안녕하세요!"];
    if (cleanItem) lines.push(`[${cleanItem}]`);
    lines.push("바로구매(택배) 구매를 원하는 타지역 구매자분이 계셔서 연락드려요.");
    if (cleanCode) {
      lines.push("구매자분이 바로 결제하실 예정이라, 제목 앞에 [예약중-" + cleanCode + "] 적어주시고 바로구매 열어 주실 수 있을까요?");
    } else {
      lines.push("구매자분이 바로 결제하실 예정이라, 잠시 예약중 처리 후 바로구매 열어 주실 수 있을까요?");
    }
    return lines.join("\n");
  }

  /* 멘트를 화면에 그릴 때는 [ 코드 ] 가 두 줄로 갈라지지 않도록 한 덩어리(nowrap span)로 감싼다.
     복사는 줄바꿈만 있는 순수 텍스트(buildMent)를 그대로 쓴다. */
  function buildMentHtml(item) {
    const html = escapeHtml(buildMent(item));
    return html.replace(/\[[ \t]*[A-Za-z0-9]{1,12}[ \t]*\]/g, (m) => `<span class="ment-code">${m}</span>`);
  }

  /* 구매코드: 1000~9999 사이 4자리 숫자.
     일부 은행 앱이 맨 앞 0을 떼어 버리는 일을 막으려고 1,000 이상만 쓴다.
     이미 저장된 요청(레거시 영문 코드 포함)과 겹치지 않게 최대 재시도 루프를 돈다. */
  function genCode(existingCodes) {
    const used = new Set();
    if (existingCodes instanceof Set) {
      existingCodes.forEach(c => { if (c != null && c !== "") used.add(String(c)); });
    } else if (Array.isArray(existingCodes)) {
      existingCodes.forEach(c => { if (c != null && c !== "") used.add(String(c)); });
    }
    const pick = () => String(Math.floor(1000 + Math.random() * 9000));
    for (let i = 0; i < 200; i++) {
      const c = pick();
      if (!used.has(c)) return c;
    }
    // 무작위로 빈 번호를 못 찾으면 1000~9999 전체를 한 번씩 훑는다. (최대 9,000개)
    const start = Math.floor(Math.random() * 9000);
    for (let i = 0; i < 9000; i++) {
      const c = String(1000 + ((start + i) % 9000));
      if (!used.has(c)) return c;
    }
    return pick();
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

  /* ---------- 지역 태그 (칩) — "대구광역시 북구 침산동" → [대구] > [북구] > [침산동] ---------- */
  const SIDO_SHORT = {
    "서울특별시": "서울", "부산광역시": "부산", "대구광역시": "대구", "인천광역시": "인천",
    "대전광역시": "대전", "울산광역시": "울산", "세종특별자치시": "세종",
    "경기도": "경기", "강원특별자치도": "강원", "강원도": "강원",
    "충청북도": "충북", "충청남도": "충남",
    "전북특별자치도": "전북", "전라북도": "전북",
    "전남광주통합특별시": "전남광주", "광주광역시": "광주", "전라남도": "전남",
    "경상북도": "경북", "경상남도": "경남",
    "제주특별자치도": "제주", "제주도": "제주"
  };
  const SIDO_SUFFIX_RE = /(?:특별자치시|특별자치도|특별시|광역시|도)$/;
  const SIDO_SHORT_VALUES = new Set(Object.keys(SIDO_SHORT).map(k => SIDO_SHORT[k]).concat(["광주전남"]));

  function shortSido(name) {
    const s = String(name == null ? "" : name).replace(/\s+/g, " ").trim();
    if (!s) return "";
    if (Object.prototype.hasOwnProperty.call(SIDO_SHORT, s)) return SIDO_SHORT[s];
    const m = s.match(/^(.{2,5}?)(?:특별자치시|특별자치도|특별시|광역시|도)$/);
    if (m && m[1]) return m[1];
    return s;
  }

  function looksLikeSido(token) {
    const t = String(token == null ? "" : token).trim();
    if (!t) return false;
    return Object.prototype.hasOwnProperty.call(SIDO_SHORT, t)
      || SIDO_SHORT_VALUES.has(t)
      || SIDO_SUFFIX_RE.test(t);
  }

  /* "대구광역시 북구 침산동" → { parts: ["대구", "북구", "침산동"] }
     "경기도 수원시 영통구 매탄동" → { parts: ["경기", "수원시 영통구", "매탄동"] }
     빈 값/미분류 문자열은 있는 그대로 1개 태그로 돌려준다. */
  function parseRegionParts(regionStr) {
    const raw = String(regionStr == null ? "" : regionStr).replace(/\s+/g, " ").trim();
    if (!raw) return { parts: [], raw: "" };
    const tokens = raw.split(" ");
    if (tokens.length === 1) return { parts: [shortSido(tokens[0])], raw };
    if (!looksLikeSido(tokens[0])) return { parts: [raw], raw };
    const first = shortSido(tokens[0]);
    const rest = tokens.slice(1);
    if (rest.length === 1) return { parts: [first, rest[0]], raw };
    const emd = rest[rest.length - 1];
    const sgg = rest.slice(0, -1).join(" ");
    return { parts: [first, sgg, emd], raw };
  }

  /* variant: "buyer"(차분한 슬레이트·블루) | "seller"(당근 오렌지 강조). 값은 escapeHtml로 안전하게 넣는다. */  function regionTagsHtml(regionStr, variant) {
    const kind = variant === "seller" ? "seller" : "buyer";
    const parsed = parseRegionParts(regionStr);
    const list = parsed.parts.length ? parsed.parts : [parsed.raw || "미분류"];
    let html = "";
    list.forEach((p, i) => {
      if (i > 0) html += '<span class="rtag-sep" aria-hidden="true">&gt;</span>';
      html += `<span class="rtag">${escapeHtml(p)}</span>`;
    });
    return `<span class="rtag-group rtag-${kind}">${html}</span>`;
  }

  /* ---------- v29: 담당 지역 매칭 (서버 Code.gs matchesAgentRegions 와 같은 규칙의 화면용 사본) ----------
     보안 경계는 서버(list·status)다. 여기는 이 기기 localStorage 에 남아 있는 다른 지역 요청까지
     대리인 화면에서 한 번 더 걸러 보여 주기 위한 표시용 필터다. */
  const SIDO_CANON = {
    "서울특별시": "서울", "서울": "서울", "서울시": "서울",
    "부산광역시": "부산", "부산": "부산", "부산시": "부산",
    "대구광역시": "대구", "대구": "대구", "대구시": "대구",
    "인천광역시": "인천", "인천": "인천", "인천시": "인천",
    "대전광역시": "대전", "대전": "대전", "대전시": "대전",
    "울산광역시": "울산", "울산": "울산", "울산시": "울산",
    "세종특별자치시": "세종", "세종시": "세종", "세종": "세종",
    "경기도": "경기", "경기": "경기",
    "강원특별자치도": "강원", "강원도": "강원", "강원": "강원",
    "충청북도": "충북", "충북": "충북",
    "충청남도": "충남", "충남": "충남",
    "전북특별자치도": "전북", "전라북도": "전북", "전북": "전북",
    "전남광주통합특별시": "전남광주", "전남광주": "전남광주", "광주전남": "전남광주",
    "광주광역시": "전남광주", "광주": "전남광주", "전라남도": "전남광주", "전남": "전남광주",
    "경상북도": "경북", "경북": "경북",
    "경상남도": "경남", "경남": "경남",
    "제주특별자치도": "제주", "제주도": "제주", "제주": "제주"
  };
  function normRegionText(s) {
    let t = String(s == null ? "" : s);
    try { t = t.normalize("NFC"); } catch {}
    return t.replace(/[>\u203A\u3009\uFF1E\/\\|·•,]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function sidoCanon(token) {
    const t = normRegionText(token);
    return t && Object.prototype.hasOwnProperty.call(SIDO_CANON, t) ? SIDO_CANON[t] : "";
  }
  function parseRegionList(agentRegions) {
    const out = [];
    const push = (raw) => {
      const s = String(raw == null ? "" : raw).trim();
      if (!s) return;
      if (s === "*") { if (out.indexOf("*") < 0) out.push("*"); return; }
      const t = normRegionText(s);
      if (t && out.indexOf(t) < 0) out.push(t);
    };
    if (Array.isArray(agentRegions)) agentRegions.forEach(push);
    else String(agentRegions == null ? "" : agentRegions).split(/[,;\n\r]+/).forEach(push);
    return out;
  }
  function parseItemRegion(regionStr) {
    const text = normRegionText(regionStr);
    if (!text) return null;
    const tokens = text.split(" ");
    const sido = sidoCanon(tokens[0]);
    return sido ? { sido, rest: tokens.slice(1) } : { sido: "", rest: tokens };
  }
  function parseAgentRegion(text) {
    const tokens = normRegionText(text).split(" ");
    if (!tokens.length || !tokens[0]) return null;
    const sido = sidoCanon(tokens[0]);
    return sido ? { sido, rest: tokens.slice(1) } : { sido: "", rest: tokens };
  }
  function isTokenPrefix(prefix, tokens) {
    if (prefix.length > tokens.length) return false;
    for (let i = 0; i < prefix.length; i++) if (prefix[i] !== tokens[i]) return false;
    return true;
  }
  /* ---------- v37: 동네 최대 2곳 + 반경 8km 직선거리 자동 배정 (당근 기준) ----------
     외부 지도 API 호출 0 · 주요 시/도 + 구/군/시 중심 좌표(위도, 경도)만으로 Haversine 직선거리를 계산한다.
     키 규칙: "시/도 약칭 + 구/군/시" (예: "대구 북구", "서울 강남구", "경북 경주")
     - 구는 그대로("강남구"), 시·군은 접미사를 뗀다("수원시"→"수원", "칠곡군"→"칠곡").
     - 세종·제주시는 시/도 키 하나("세종", "제주"). */
  const REGION_COORDS = {
    /* 서울 25개 구 */
    "서울 종로구": [37.5729, 126.9794], "서울 중구": [37.5636, 126.9975], "서울 용산구": [37.5324, 126.9904],
    "서울 성동구": [37.5509, 127.0410], "서울 광진구": [37.5384, 127.0823], "서울 동대문구": [37.5744, 127.0400],
    "서울 중랑구": [37.6063, 127.0930], "서울 성북구": [37.5891, 127.0167], "서울 강북구": [37.6396, 127.0257],
    "서울 도봉구": [37.6688, 127.0471], "서울 노원구": [37.6540, 127.0568], "서울 은평구": [37.6176, 126.9227],
    "서울 서대문구": [37.5791, 126.9368], "서울 마포구": [37.5663, 126.9019], "서울 양천구": [37.5169, 126.8664],
    "서울 강서구": [37.5509, 126.8495], "서울 구로구": [37.4954, 126.8874], "서울 금천구": [37.4569, 126.8956],
    "서울 영등포구": [37.5264, 126.8963], "서울 동작구": [37.5124, 126.9393], "서울 관악구": [37.4784, 126.9516],
    "서울 서초구": [37.4837, 127.0324], "서울 강남구": [37.5172, 127.0473], "서울 송파구": [37.5145, 127.1050],
    "서울 강동구": [37.5301, 127.1238],
    /* 부산 16개 구/군 */
    "부산 중구": [35.1064, 129.0324], "부산 서구": [35.0979, 129.0243], "부산 동구": [35.1294, 129.0453],
    "부산 영도구": [35.0912, 129.0679], "부산 부산진구": [35.1629, 129.0533], "부산 동래구": [35.1958, 129.0858],
    "부산 남구": [35.1366, 129.0844], "부산 북구": [35.1972, 129.0056], "부산 해운대구": [35.1631, 129.1638],
    "부산 사하구": [35.1046, 128.9748], "부산 금정구": [35.2431, 129.0896], "부산 강서구": [35.2121, 128.9806],
    "부산 연제구": [35.1762, 129.0797], "부산 수영구": [35.1456, 129.1131], "부산 사상구": [35.1525, 128.9912],
    "부산 기장군": [35.2446, 129.2224],
    /* 대구 9개 구/군 */
    "대구 중구": [35.8694, 128.6068], "대구 동구": [35.8866, 128.6355], "대구 서구": [35.8717, 128.5591],
    "대구 남구": [35.8464, 128.5977], "대구 북구": [35.8859, 128.5829], "대구 수성구": [35.8582, 128.6305],
    "대구 달서구": [35.8299, 128.5326], "대구 달성군": [35.7747, 128.4310], "대구 군위군": [36.2429, 128.5728],
    /* 인천 10개 구/군 */
    "인천 중구": [37.4738, 126.6216], "인천 동구": [37.4738, 126.6432], "인천 미추홀구": [37.4637, 126.6505],
    "인천 연수구": [37.4102, 126.6787], "인천 남동구": [37.4473, 126.7319], "인천 부평구": [37.5080, 126.7218],
    "인천 계양구": [37.5374, 126.7378], "인천 서구": [37.5454, 126.6758], "인천 강화군": [37.7472, 126.4878],
    "인천 옹진군": [37.4467, 126.6369],
    /* 대전 5개 구 */
    "대전 동구": [36.3466, 127.4548], "대전 중구": [36.3255, 127.4214], "대전 서구": [36.3554, 127.3838],
    "대전 유성구": [36.3623, 127.3566], "대전 대덕구": [36.3465, 127.4156],
    /* 광주 5개 구 */
    "광주 동구": [35.1459, 126.9237], "광주 서구": [35.1517, 126.8895], "광주 남구": [35.1330, 126.9019],
    "광주 북구": [35.1740, 126.9118], "광주 광산구": [35.1395, 126.7936],
    /* 울산 5개 구/군 */
    "울산 중구": [35.5697, 129.3321], "울산 남구": [35.5440, 129.3301], "울산 동구": [35.5048, 129.4166],
    "울산 북구": [35.5824, 129.3609], "울산 울주군": [35.5223, 129.2425],
    /* 세종 */
    "세종": [36.4800, 127.2890],
    /* 경기도 주요 시 24곳 */
    "경기 수원": [37.2636, 127.0286], "경기 용인": [37.2411, 127.1776], "경기 성남": [37.4200, 127.1267],
    "경기 고양": [37.6584, 126.8320], "경기 화성": [37.1995, 126.8317], "경기 부천": [37.5034, 126.7660],
    "경기 남양주": [37.6360, 127.2165], "경기 안산": [37.3219, 126.8309], "경기 평택": [36.9921, 127.1129],
    "경기 안양": [37.3943, 126.9568], "경기 시흥": [37.3800, 126.8029], "경기 파주": [37.7599, 126.7802],
    "경기 김포": [37.6153, 126.7157], "경기 의정부": [37.7381, 127.0338], "경기 광주": [37.4294, 127.2551],
    "경기 하남": [37.5393, 127.2148], "경기 광명": [37.4786, 126.8644], "경기 군포": [37.3616, 126.9351],
    "경기 오산": [37.1499, 127.0773], "경기 구리": [37.5943, 127.1296], "경기 이천": [37.2720, 127.4350],
    "경기 안성": [37.0080, 127.2797], "경기 포천": [37.8949, 127.2003], "경기 양주": [37.7853, 127.0457],
    /* 강원·충북·충남 */
    "강원 춘천": [37.8813, 127.7300], "강원 원주": [37.3422, 127.9202], "강원 강릉": [37.7519, 128.8761],
    "충북 청주": [36.6424, 127.4890], "충북 충주": [36.9910, 127.9259], "충북 제천": [37.1326, 128.1910],
    "충남 천안": [36.8151, 127.1139], "충남 아산": [36.7898, 127.0018], "충남 서산": [36.7849, 126.4503],
    /* 전북·전남 */
    "전북 전주": [35.8242, 127.1480], "전북 익산": [35.9483, 126.9576], "전북 군산": [35.9677, 126.7366],
    "전남 여수": [34.7604, 127.6622], "전남 순천": [34.9506, 127.4872], "전남 목포": [34.8118, 126.3922],
    /* 경북 */
    "경북 경주": [35.8562, 129.2247], "경북 포항": [36.0190, 129.3435], "경북 구미": [36.1195, 128.3446],
    "경북 경산": [35.8251, 128.7414], "경북 안동": [36.5684, 128.7294], "경북 김천": [36.1398, 128.1136],
    "경북 칠곡": [35.9953, 128.4014],
    /* 경남 */
    "경남 창원": [35.2280, 128.6811], "경남 김해": [35.2342, 128.8894], "경남 진주": [35.1800, 128.1076],
    "경남 양산": [35.3350, 129.0373], "경남 거제": [34.8806, 128.6211], "경남 통영": [34.8544, 128.4330],
    /* 제주 */
    "제주": [33.4996, 126.5312], "제주 서귀포": [33.2541, 126.5601]
  };
  /* 시/도 전체 이름·약칭 → 좌표 키의 시/도 약칭. */
  const COORD_SIDO = {
    "서울특별시": "서울", "서울": "서울", "서울시": "서울",
    "부산광역시": "부산", "부산": "부산", "부산시": "부산",
    "대구광역시": "대구", "대구": "대구", "대구시": "대구",
    "인천광역시": "인천", "인천": "인천", "인천시": "인천",
    "대전광역시": "대전", "대전": "대전", "대전시": "대전",
    "울산광역시": "울산", "울산": "울산", "울산시": "울산",
    "세종특별자치시": "세종", "세종시": "세종", "세종": "세종",
    "경기도": "경기", "경기": "경기",
    "강원특별자치도": "강원", "강원도": "강원", "강원": "강원",
    "충청북도": "충북", "충북": "충북", "충북도": "충북",
    "충청남도": "충남", "충남": "충남", "충남도": "충남",
    "전북특별자치도": "전북", "전라북도": "전북", "전북": "전북", "전북도": "전북",
    "광주광역시": "광주", "광주": "광주",
    "전라남도": "전남", "전남": "전남", "전남도": "전남",
    "경상북도": "경북", "경북": "경북", "경북도": "경북",
    "경상남도": "경남", "경남": "경남", "경남도": "경남",
    "제주특별자치도": "제주", "제주도": "제주", "제주": "제주"
  };
  const COORD_SIDO_PREFIXES = Object.keys(COORD_SIDO).sort((a, b) => b.length - a.length);
  const COORD_RADIUS_DEFAULT = 8;

  function coordNormRegion(v) {
    let s = String(v == null ? "" : v);
    try { s = s.normalize("NFC"); } catch {}
    return s.replace(/[>\u203A\u3009\uFF1E\/\\|·•,]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function findRegionCoord(regionStr) {
    const text = coordNormRegion(regionStr);
    if (!text) return null;
    const tokens = text.split(" ");
    const first = tokens[0];
    let sido = "";
    let rest = tokens.slice(1);
    if (first === "광주시") {
      /* "광주시" 단독은 광주광역시가 아니라 경기도 광주시. */
      sido = "경기"; rest = [first].concat(rest);
    } else if (Object.prototype.hasOwnProperty.call(COORD_SIDO, first)) {
      sido = COORD_SIDO[first];
    } else {
      for (const name of COORD_SIDO_PREFIXES) {
        if (first.length > name.length && first.indexOf(name) === 0) {
          sido = COORD_SIDO[name];
          rest = [first.slice(name.length)].concat(rest);
          break;
        }
      }
    }
    if (!sido) return null;
    if (sido === "세종") return REGION_COORDS["세종"] || null;
    let sgg = "";
    for (const tok of rest) {
      if (tok.length >= 2 && /[구군시]$/.test(tok)) { sgg = tok; break; }
    }
    if (sgg) {
      let base = sgg;
      if (/[시군]$/.test(sgg)) base = sgg.slice(0, -1);
      if (base && base !== sido) {
        const key = sido + " " + base;
        if (Object.prototype.hasOwnProperty.call(REGION_COORDS, key)) return REGION_COORDS[key];
      }
    }
    if (Object.prototype.hasOwnProperty.call(REGION_COORDS, sido)) return REGION_COORDS[sido];
    return null;
  }
  function coordPair(p) {
    if (!p) return null;
    if (Array.isArray(p) && p.length >= 2) return [Number(p[0]), Number(p[1])];
    if (typeof p === "object" && p.lat !== undefined && p.lng !== undefined) return [Number(p.lat), Number(p.lng)];
    return null;
  }
  /* Haversine 직선거리(km). 지구 반지름 6371km. 좌표는 [위도, 경도] 또는 { lat, lng }. */
  function haversineKm(a, b) {
    const pa = coordPair(a);
    const pb = coordPair(b);
    if (!pa || !pb || !isFinite(pa[0]) || !isFinite(pa[1]) || !isFinite(pb[0]) || !isFinite(pb[1])) return NaN;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(pb[0] - pa[0]);
    const dLng = toRad(pb[1] - pa[1]);
    const s = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(toRad(pa[0])) * Math.cos(toRad(pb[0])) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 6371 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  }
  function normalizeRadiusKm(v) {
    if (v === null || v === undefined || String(v).trim() === "") return COORD_RADIUS_DEFAULT;
    const n = Number(v);
    return (isFinite(n) && n >= 0) ? n : COORD_RADIUS_DEFAULT;
  }

  /* v42: 서버(list · 관리자 전용)가 함께 내려준 대리인 목록에서 화면에 쓸 최소 필드만 추린다.
     서버가 email·helperToken 을 보내지 않지만, 클라이언트에서도 그런 필드는 절대 들고 오지 않는다.
     반환: [{ name, role, regions: [문자열], radiusKm, active }] */
  function sanitizeServerAgents(raw) {
    const out = [];
    const list = Array.isArray(raw) ? raw : [];
    for (const a of list) {
      if (!a || typeof a !== "object") continue;
      const name = String(a.name == null ? "" : a.name).replace(/\s+/g, " ").trim().slice(0, 40);
      if (!name) continue;
      out.push({
        name: name,
        role: String(a.role == null ? "" : a.role).trim().toLowerCase() || "helper",
        regions: parseRegionList(a.regions),
        radiusKm: normalizeRadiusKm(a.radiusKm),
        active: a.active !== false
      });
    }
    return out;
  }

  /* 판매 지역이 담당 지역 목록(문자열 "대구 수성구, 경북 경주시" 또는 배열)에 들어가는지. '*' 는 전체.
     v37: 기존 문자열 매칭에 더해, 두 지역 좌표가 radiusKm(기본 8km) 이내면 일치로 본다. */
  function matchesRegions(regionStr, agentRegions, radiusKm) {
    const regions = parseRegionList(agentRegions);
    if (!regions.length) return false;
    if (regions.indexOf("*") >= 0) return true;
    const item = parseItemRegion(regionStr);
    if (!item) return false;
    for (const r of regions) {
      const entry = parseAgentRegion(r);
      if (!entry) continue;
      if (entry.sido) {
        if (item.sido !== entry.sido) continue;
        if (!entry.rest.length) return true;
        if (isTokenPrefix(entry.rest, item.rest)) return true;
      } else if (entry.rest.length >= 2) {
        if (isTokenPrefix(entry.rest, item.rest)) return true;
      }
    }
    const radius = normalizeRadiusKm(radiusKm);
    const itemCoord = findRegionCoord(regionStr);
    if (!itemCoord) return false;
    for (const r of regions) {
      const rc = findRegionCoord(r);
      if (!rc) continue;
      if (haversineKm(itemCoord, rc) <= radius) return true;
    }
    return false;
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
    /* v32: 긴 안내(예: 바로구매 열림)는 읽을 수 있게 조금 더 오래 보여 준다. */
    const len = String(msg == null ? "" : msg).length;
    const ms = len > 24 ? Math.min(6000, Math.max(2600, len * 80)) : 1800;
    showToast._timer = setTimeout(() => t.classList.remove("show"), ms);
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

  /* ---------- 기기 간 요청 공유 (구글 시트 + Apps Script 웹앱) ----------
     구매자 폰에서 올린 요청을 구글 시트에 저장해, 대리인 폰 보드에서도 보이게 한다.
     엔드포인트는 공개 웹앱 주소라 비밀 값이 아니다(검증·중복 방지는 시트 스크립트가 한다). */
  const dgr_sync_config = {
    sheetId: "1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s",
    endpoint: "https://script.google.com/macros/s/AKfycbxf-d6zKl625cx7qF9EIk_QzhiKH-dgArkryLzqgVWYhJPiCdXCXwBadMf57n3l5g8o/exec",
    /* v28: Google OAuth 웹 클라이언트 ID — 공개 식별자(비밀 값 아님). 승인된 JavaScript 원본: https://junghan1121.github.io */
    googleClientId: "106350668822-v5vn1rff9cbed27f2rh0df5p8uab8pmi.apps.googleusercontent.com",
    enabled: true,
    timeoutMs: 9000,
    /* v45: 빠른 접수 — Cloudflare Worker POST /submit. 검증 뒤 202 { ok:true, queued:true } 로 바로 응답하고
       구글 시트 쓰기·알림은 ctx.waitUntil 로 이어 간다. 실패(3초 타임아웃·네트워크·CORS·4xx/5xx)하면 아래 endpoint 로 직접 폴백. */
    workerSubmitEndpoint: "https://danggeun-meta-proxy.faction-ami.workers.dev/submit",
    workerTimeoutMs: 3000,
    /* v45: queued 접수 확인 시점(ms) — 이 두 번 모두 not_found 면 시트에 안 들어간 것으로 보고 직접 경로로 재전송한다. */
    queuedConfirmDelaysMs: [4000, 10000]
  };
  const PENDING_DEL_PREFIX = "dgr_pend_del_";
  /* v45: 페이지가 다시 열렸을 때 flushPending 이 직접 재전송을 판단하는 최소 경과 시간. */
  const QUEUED_FLUSH_CHECK_MS = 8000;
  /* v45: 지금 confirmQueuedAdd 가 확인 중인 요청 id — flushPending 과 동시에 재전송하지 않게. */
  const queuedConfirmInFlight = new Set();

  /* ---------- v32: 조회 링크 전용 토큰(viewToken) · 실시간 단건 상태 조회(status_one) ----------
     - viewToken은 서버 시트 Q열에 저장되는 20자 이상 추측 불가 토큰. 4자리 구매코드로는 조회할 수 없다.
     - ?t=<viewToken> 링크로 어느 기기에서든 그 요청 1건의 상태만 받아 볼 수 있다.
     - 응답은 { ok, code, title, toRegion, status, reason, createdAt, updatedAt } 최소 필드뿐이다. */
  const VIEW_TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

  function isValidViewToken(token) {
    const t = String(token == null ? "" : token).trim();
    return VIEW_TOKEN_RE.test(t) ? t : "";
  }

  /* crypto.getRandomValues 로 24~32자 base62 토큰을 만든다(추측 불가). */
  function generateViewToken(len) {
    const n = Math.max(24, Math.min(32, Number(len) || 32));
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const out = [];
    let buf = null;
    try {
      if (typeof crypto !== "undefined" && crypto && typeof crypto.getRandomValues === "function") {
        buf = new Uint8Array(256);
        crypto.getRandomValues(buf);
      }
    } catch { buf = null; }
    let pos = 0;
    const nextByte = () => {
      if (!buf) return Math.floor(Math.random() * 256);
      if (pos >= buf.length) { crypto.getRandomValues(buf); pos = 0; }
      return buf[pos++];
    };
    while (out.length < n) {
      const b = nextByte();
      if (b >= 248) continue; /* 62*4=248 — 248~255는 버려 모듈로 편향 제거 */
      out.push(chars[b % 62]);
    }
    return out.join("");
  }

  /* 이 페이지 주소에서 쿼리·해시를 뗀 기준으로 ?t=<viewToken> 전용 조회 링크를 만든다. */
  function lookupUrlFor(viewToken) {
    const token = isValidViewToken(viewToken);
    let base = "https://junghan1121.github.io/danggeun-buy-code/";
    try {
      if (location.protocol !== "file:") base = location.origin + location.pathname;
    } catch {}
    base = base.replace(/index\.html$/i, "");
    if (!base.endsWith("/")) base += "/";
    return base + (token ? "?t=" + encodeURIComponent(token) : "");
  }

  /* v32: 공개 단건 상태 조회(POST → 안 되면 GET 예비 경로). 로그인·ID 토큰 불필요. */
  async function fetchStatusOne(viewToken) {
    const token = isValidViewToken(viewToken);
    if (!token) return { ok: false, error: "invalid_token" };
    if (!dgr_sync_config.enabled || !dgr_sync_config.endpoint) return { ok: false, error: "disabled" };
    const clean = (d) => {
      if (!d || d.ok !== true) return { ok: false, error: String((d && d.error) || "bad_payload") };
      return {
        ok: true,
        code: String(d.code == null ? "" : d.code),
        title: String(d.title == null ? "" : d.title),
        toRegion: String(d.toRegion == null ? "" : d.toRegion),
        status: STATUS_META[d.status] ? d.status : "waiting",
        reason: normalizeReason(d.reason),
        createdAt: String(d.createdAt == null ? "" : d.createdAt),
        updatedAt: Number(d.updatedAt) || 0
      };
    };
    try {
      const res = await syncFetchJson(dgr_sync_config.endpoint, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "status_one", token }),
        redirect: "follow",
        credentials: "omit"
      });
      if (res && res.ok) {
        let data;
        try { data = await res.json(); } catch { return { ok: false, error: "bad_payload" }; }
        return clean(data);
      }
    } catch {
      /* 아래 GET 예비 경로로 */
    }
    try {
      const res2 = await syncFetchJson(dgr_sync_config.endpoint + "?action=status_one&token=" + encodeURIComponent(token), {
        method: "GET",
        redirect: "follow",
        credentials: "omit"
      });
      if (!res2 || !res2.ok) return { ok: false, error: "http_" + (res2 ? res2.status : 0) };
      let data2;
      try { data2 = await res2.json(); } catch { return { ok: false, error: "bad_payload" }; }
      return clean(data2);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  function getItem(id) {
    try {
      const raw = storageGet(PREFIX + id);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  /* 시트에서 받은 행(서버 형식) → 화면에서 쓰는 요청 객체 */
  function fromServerItem(s) {
    return {
      id: String(s.id),
      ts: Number(s.ts) || 0,
      code: String(s.code || ""),
      item: s.title || "당근 상품 바로구매 요청",
      url: s.link || "",
      fromRegion: s.fromRegion || "",
      toRegion: s.toRegion || "",
      tip: Number(s.tip) || 0,
      status: STATUS_META[s.status] ? s.status : "waiting",
      createdAt: s.createdAt || "",
      price: s.price || "",
      image: s.image || "",
      source: s.source || "buyer",
      reason: normalizeReason(s.reason),
      serverUpdatedAt: Number(s.updatedAt) || 0,
      fromSync: true
    };
  }

  /* 서버 목록을 localStorage와 합친다.
     - 이 기기에 없던 항목은 fromSync:true 로 저장(대리인 보드에서 '다른 기기' 배지).
     - 이 기기에 이미 있는 항목은 서버가 더 최신이고 이 기기에 못 보낸 변경(pendingSync)이 없을 때만 갱신한다.
       (구매자가 자기 폰에서 올린 요청은 fromSync가 없으므로 '내 요청'에 그대로 남는다.)
     - 서버에서 사라진 항목 중 fromSync 사본만 정리한다. */
  function mergeServerItems(serverItems) {
    const list = Array.isArray(serverItems) ? serverItems : [];
    const seen = new Set();
    let added = 0, updated = 0;
    for (const s of list) {
      if (!s || !s.id) continue;
      const id = String(s.id);
      if (!/^[A-Za-z0-9_-]{4,48}$/.test(id)) continue;
      seen.add(id);
      const remote = fromServerItem(s);
      const local = getItem(id);
      if (!local) {
        if (storageGet(DELETED_PREFIX + id)) continue; // 이 기기에서 지운 요청은 되살리지 않는다
        saveItem(remote);
        added++;
        continue;
      }
      const localUpdated = Number(local.serverUpdatedAt) || 0;
      const remoteUpdated = remote.serverUpdatedAt || 0;
      if (local.pendingSync) continue;
      if (remoteUpdated > localUpdated) {
        let changed = false;
        if (remote.status && local.status !== remote.status) { local.status = remote.status; changed = true; }
        if ((local.reason || "") !== (remote.reason || "")) { local.reason = remote.reason || ""; changed = true; }
        if (remote.item && local.item !== remote.item) { local.item = remote.item; changed = true; }
        if (remote.url && local.url !== remote.url) { local.url = remote.url; changed = true; }
        if (remote.price && local.price !== remote.price) { local.price = remote.price; changed = true; }
        if (remote.image && local.image !== remote.image) { local.image = remote.image; changed = true; }
        if (remote.toRegion && local.toRegion !== remote.toRegion) { local.toRegion = remote.toRegion; changed = true; }
        if (local.tip !== remote.tip) { local.tip = remote.tip; changed = true; }
        local.serverUpdatedAt = remoteUpdated;
        saveItem(local);
        if (changed) updated++;
      } else if (!localUpdated) {
        local.serverUpdatedAt = remoteUpdated;
        saveItem(local);
      }
    }
    for (const k of storageKeys()) {
      if (!k.startsWith(PREFIX)) continue;
      const id = k.slice(PREFIX.length);
      if (seen.has(id)) continue;
      const obj = getItem(id);
      if (obj && obj.fromSync) storageRemove(k);
    }
    return { added, updated, total: list.length };
  }

  async function syncFetchJson(url, opts) {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), (opts && opts.timeoutMs) || dgr_sync_config.timeoutMs) : null;
    try {
      const res = await fetch(url, Object.assign({ signal: ctrl ? ctrl.signal : undefined, cache: "no-store" }, opts || {}));
      return res;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* 시트 목록 받아오기 → localStorage에 합침 (v28: Google ID 토큰 필수, POST 본문으로 전송 · v39: 전용 링크 모드는 helperToken) */
  async function syncPull(idToken) {
    if (!dgr_sync_config.enabled || !dgr_sync_config.endpoint) return { ok: false, error: "disabled" };
    let cred;
    if (helperTokenMode && idToken === undefined) {
      cred = { helperToken: helperTokenMode };
    } else {
      const token = String(idToken !== undefined ? idToken : getIdToken()).trim();
      if (!token) return { ok: false, error: "unauthorized" };
      if (!isTokenFresh(token)) return { ok: false, error: "unauthorized" };
      cred = { id_token: token };
    }
    try {
      const res = await syncFetchJson(dgr_sync_config.endpoint, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({ action: "list" }, cred)),
        redirect: "follow",
        credentials: "omit"
      });
      if (!res || !res.ok) return { ok: false, error: "http_" + (res ? res.status : 0) };
      let data;
      try { data = await res.json(); } catch { return { ok: false, error: "bad_payload" }; }
      /* v28: unauthorized·forbidden_email 같은 서버 거절을 그대로 돌려준다. */
      if (data && data.ok === false && data.error) {
        const out = { ok: false, error: String(data.error) };
        if (data.retryAfterSec != null) out.retryAfterSec = Number(data.retryAfterSec) || 0;
        return out;
      }
      if (!data || !data.ok || !Array.isArray(data.items)) return { ok: false, error: "bad_payload" };
      const merged = mergeServerItems(data.items);
      const out = { ok: true, added: merged.added, updated: merged.updated, total: merged.total };
      /* v42: 관리자 응답에만 들어 오는 활성 대리인 목록(권한 탭 helper) — 없으면 아예 담지 않는다. */
      if (Array.isArray(data.agents)) out.agents = sanitizeServerAgents(data.agents);
      return out;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  /* 시트로 쓰기(POST). Apps Script는 preflight를 처리하지 못해 text/plain으로 보낸다.
     CORS가 막히면 no-cors로 한 번 더 보낸다(응답은 못 읽어도 등록은 된다). */
  async function syncPost(payload) {
    if (!dgr_sync_config.enabled || !dgr_sync_config.endpoint) return { ok: false, error: "disabled" };
    const body = JSON.stringify(payload);
    async function send(mode) {
      try {
        const res = await syncFetchJson(dgr_sync_config.endpoint, {
          method: "POST",
          mode,
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body,
          redirect: "follow",
          credentials: "omit"
        });
        if (mode === "no-cors") return { ok: true, opaque: true };
        if (!res || !res.ok) return { ok: false, error: "http_" + (res ? res.status : 0) };
        const text = await res.text();
        try { return JSON.parse(text); } catch { return { ok: true, opaque: true }; }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    }
    const first = await send("cors");
    if (first && first.ok) return first;
    /* v22: 서버가 JSON으로 대답한 거절(unauthorized·invalid_item·http_4xx/5xx 등)은 응답을 잃지 않게 그대로 돌려준다.
       no-cors 폴백은 CORS에 막혀 응답을 못 읽은 네트워크 오류일 때만 쓴다. */
    const SERVER_ERRORS = ["unauthorized", "forbidden_email", "forbidden_role", "forbidden_region", "invalid_item", "invalid_token", "not_found", "duplicate_code", "full", "rate_limited", "busy", "unknown_action", "server_error"];
    const errText = String((first && first.error) || "");
    if (SERVER_ERRORS.indexOf(errText) >= 0 || /^http_[1-9]/.test(errText)) return first;
    const second = await send("no-cors");
    return second && second.ok ? second : first;
  }

  /* v45: Worker POST /submit — { action:"add", item } 를 보내고 202 { ok:true, queued:true, id, code, viewToken } 를 받는다.
     타임아웃 3초 · 네트워크 오류 · CORS · HTTP 4xx/5xx · {ok:false} · 형식 오류면 null → 호출부가 기존 직접 경로로 폴백한다. */
  async function submitViaWorker(payload) {
    const endpoint = dgr_sync_config.workerSubmitEndpoint;
    if (!dgr_sync_config.enabled || !endpoint) return null;
    try {
      const res = await syncFetchJson(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        redirect: "follow",
        credentials: "omit",
        timeoutMs: dgr_sync_config.workerTimeoutMs
      });
      if (!res || !res.ok) return null;
      let data;
      try { data = await res.json(); } catch { return null; }
      if (!data || data.ok !== true || data.queued !== true) return null;
      return {
        ok: true,
        queued: true,
        id: String(data.id || ""),
        code: String(data.code || ""),
        viewToken: isValidViewToken(data.viewToken)
      };
    } catch {
      return null;
    }
  }

  /* v45: add 한 건 전송 — Worker 우선(direct=false), 실패하거나 직접 모드(direct=true)면 기존 Apps Script /exec POST. */
  async function submitAddPayload(payload, direct) {
    if (!direct) {
      const queued = await submitViaWorker(payload);
      if (queued && queued.ok) return queued;
    }
    return syncPost(payload);
  }

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
  }

  /* v45: Worker 가 queued:true 로 받은 요청이 실제로 시트에 들어갔는지 잠시 뒤 status_one 으로 확인한다.
     - 두 번 확인해도 not_found/invalid_token 이면(waitUntil 전달 실패·duplicate_code 등) 기존 직접 경로로 다시 보낸다.
       Apps Script add_ 는 같은 id + 같은 viewToken 재전송을 중복 행 없이 성공(duplicate)으로 돌려주므로 먼저 들어갔어도 안전하다.
     - 확인 응답 자체를 못 받으면 pendingSync 로 남겨 다음 flushPending 기회에 다시 보낸다. */
  async function confirmQueuedAdd(id, onCodeChange) {
    if (queuedConfirmInFlight.has(id)) return { ok: false, error: "in_flight" };
    queuedConfirmInFlight.add(id);
    try {
      const delays = Array.isArray(dgr_sync_config.queuedConfirmDelaysMs) ? dgr_sync_config.queuedConfirmDelaysMs : [4000, 10000];
      let prev = 0;
      let absent = 0;
      for (const delay of delays) {
        await sleepMs(delay - prev);
        prev = delay;
        const it = getItem(id);
        if (!it || !it.queuedAt) return { ok: true, skipped: true };
        const st = await fetchStatusOne(it.viewToken);
        if (st && st.ok) {
          const fresh = getItem(id) || it;
          if (fresh.queuedAt) { delete fresh.queuedAt; saveItem(fresh); }
          return { ok: true, confirmed: true };
        }
        if (st && (st.error === "not_found" || st.error === "invalid_token")) absent++;
      }
      const cur = getItem(id);
      if (!cur) return { ok: false, error: "not_found" };
      if (absent < delays.length) {
        cur.pendingSync = true;
        cur.pendingAction = "add";
        saveItem(cur);
        return { ok: false, error: "unconfirmed" };
      }
      delete cur.queuedAt;
      cur.pendingSync = true;
      cur.pendingAction = "add";
      saveItem(cur);
      return sendAdd(cur, onCodeChange, true);
    } finally {
      queuedConfirmInFlight.delete(id);
    }
  }

  /* v29: 다시 보내도 결과가 같은 거절(권한·지역·없는 요청) — 밀린 변경 표시를 지워 무한 재시도를 막는다. */
  const PERMANENT_ERRORS = ["forbidden_email", "forbidden_role", "forbidden_region", "invalid_item", "not_found"];

  function itemToPayload(item) {
    return {
      id: item.id,
      code: item.code,
      ts: item.ts,
      createdAt: item.createdAt || "",
      title: item.item || "",
      price: item.price || "",
      image: item.image || "",
      link: item.url || "",
      toRegion: item.toRegion || "",
      // v31: 요청 폼 간소화 — 시트 tip 열 스키마 호환용으로 항상 0을 보낸다.
      tip: 0,
      fromRegion: item.fromRegion || "",
      source: item.source || "buyer",
      // v32: 조회 링크 전용 토큰 — 있으면 서버가 그대로 저장(없거나 형식이 틀리면 서버가 생성).
      viewToken: item.viewToken || ""
    };
  }

  /* v23: duplicate_code 자동 재발급 — 코드가 겹치면 기존·실패 코드를 뺀 다른 4자리 코드로 최대 3회 다시 보낸다. */
  const MAX_CODE_REISSUE = 3;

  function reissueCode(tried) {
    const used = new Set();
    if (tried) tried.forEach(c => used.add(String(c)));
    for (const it of loadAllItems()) {
      if (it && it.code != null && it.code !== "") used.add(String(it.code));
    }
    return String(genCode(used));
  }

  /* add 전송. duplicate_code면 새 코드로 바꿔 최대 MAX_CODE_REISSUE회까지 재전송한다.
     - 코드가 바뀌면 localStorage 항목도 새 코드로 저장한다.
     - 재발급까지 모두 duplicate_code면 pendingSync를 내려 멈춘다(영구 헛돌기 방지) + 결과에 gaveUp:true.
     v45: Worker /submit 우선(빠른 접수) → 실패하면 직접 Apps Script 경로로 폴백. 한 번 폴백하면 이 전송의 재시도도 직접 경로로 간다.
     queued:true 로 성공하면 queuedAt 을 남기고 confirmQueuedAdd 로 실제 시트 반영을 뒤에서 확인한다. */
  async function sendAdd(item, onCodeChange, direct) {
    const cur = item;
    const oldCode = String(cur.code == null ? "" : cur.code);
    const tried = new Set();
    if (oldCode) tried.add(oldCode);
    let reissued = 0;
    let useDirect = !!direct;
    let res = await submitAddPayload({ action: "add", item: itemToPayload(cur) }, useDirect);
    if (!useDirect && !(res && res.queued)) useDirect = true;
    while (res && !res.ok && res.error === "duplicate_code" && reissued < MAX_CODE_REISSUE) {
      const next = reissueCode(tried);
      tried.add(next);
      cur.code = next;
      cur.pendingSync = true;
      cur.pendingAction = "add";
      saveItem(cur);
      reissued++;
      res = await submitAddPayload({ action: "add", item: itemToPayload(cur) }, useDirect);
    }
    if (reissued > 0 && typeof onCodeChange === "function") {
      try { onCodeChange(cur.code, oldCode); } catch {}
    }
    const out = Object.assign({ ok: false, error: "network" }, res || {});
    out.code = cur.code;
    out.oldCode = oldCode;
    out.reissued = reissued;
    if (out.ok) {
      cur.pendingSync = false;
      cur.pendingAction = "";
      cur.serverUpdatedAt = Date.now();
      /* v32: 서버가 다른 viewToken을 내려주면(서버 생성·충돌 재발급) 그것으로 맞춘다. */
      const srvToken = isValidViewToken(out.viewToken);
      if (srvToken && cur.viewToken !== srvToken) cur.viewToken = srvToken;
      if (out.queued) {
        /* v45: Worker 접수 직후 status_one 이 잠깐 not_found 를 줘도 삭제로 보지 않도록 queuedAt 을 남기고,
           실제 시트 반영을 뒤에서 확인한다(안 됐으면 직접 경로로 재전송). */
        cur.queuedAt = Date.now();
        saveItem(cur);
        confirmQueuedAdd(cur.id, onCodeChange).catch(() => {});
      } else {
        if (cur.queuedAt) delete cur.queuedAt;
        saveItem(cur);
      }
    } else if (out.error === "duplicate_code") {
      cur.pendingSync = false;
      cur.pendingAction = "";
      saveItem(cur);
      out.gaveUp = true;
    }
    out.viewToken = cur.viewToken || "";
    return out;
  }

  /* 구매자: 요청 등록. 실패하면 pendingSync로 남겨 두고 다음 방문 때 다시 보낸다.
     v23: duplicate_code면 새 코드로 최대 3회 자동 재발급·재전송하고, 그래도 겹치면 멈춘다. */
  async function pushAdd(item, options) {
    const opts = options || {};
    const cur = getItem(item.id) || item;
    cur.pendingSync = true;
    cur.pendingAction = "add";
    saveItem(cur);
    return sendAdd(cur, opts.onCodeChange);
  }

  /* 대리인: 상태 변경 (+ 거절됨일 때 선택한 사유 reason) — v28: Google ID 토큰 필요 · v39: 전용 링크 모드는 helperToken */
  async function pushStatus(item, idToken) {
    const useLink = !!helperTokenMode && idToken === undefined;
    const token = String(idToken !== undefined ? idToken : getIdToken()).trim();
    if (!useLink && !token) return { ok: false, error: "unauthorized" };
    const cur = getItem(item.id) || item;
    cur.status = item.status;
    cur.reason = item.status === "closed" ? normalizeReason(item.reason) : "";
    cur.pendingSync = true;
    cur.pendingAction = "status";
    saveItem(cur);
    const cred = useLink ? { helperToken: helperTokenMode } : { id_token: token };
    const res = await syncPost(Object.assign({ action: "status", id: item.id, status: item.status, reason: cur.reason }, cred));
    if (res && res.ok) {
      const after = getItem(item.id) || cur;
      after.pendingSync = false;
      after.pendingAction = "";
      after.serverUpdatedAt = Date.now();
      saveItem(after);
    } else if (res && PERMANENT_ERRORS.indexOf(String(res.error)) >= 0) {
      /* v29: 권한·지역 거절 등은 다시 보내도 같으므로 밀린 변경 표시를 지운다. */
      const after = getItem(item.id) || cur;
      after.pendingSync = false;
      after.pendingAction = "";
      saveItem(after);
    }
    return res;
  }

  /* 대리인: 삭제 — v28: Google ID 토큰 필요 (v29: 서버는 관리자만 허용 — agent 는 forbidden_role) · v39: 전용 링크 모드는 삭제 불가 */
  async function pushDelete(id, idToken) {
    if (helperTokenMode && idToken === undefined) return { ok: false, error: "forbidden_role" };
    const token = String(idToken !== undefined ? idToken : getIdToken()).trim();
    if (!token) return { ok: false, error: "unauthorized" };
    storageSet(PENDING_DEL_PREFIX + id, "1");
    const res = await syncPost({ action: "delete", id_token: token, id });
    if (res && res.ok) storageRemove(PENDING_DEL_PREFIX + id);
    else if (res && PERMANENT_ERRORS.indexOf(String(res.error)) >= 0) storageRemove(PENDING_DEL_PREFIX + id);
    return res;
  }

  /* 이 기기에 못 보낸 변경을 다시 보낸다 (페이지 열릴 때 한 번).
     v28: add는 공개, status·delete는 유효한 Google ID 토큰이 있을 때만 보낸다(없으면 pending으로 남겨 둔다).
     v39: 전용 링크 모드(helperToken)에서는 status 만 helperToken 으로 보낸다(delete 는 skip). */
  async function flushPending() {
    let done = 0;
    const token = getIdToken();
    const useLink = !!helperTokenMode;
    const canAdmin = useLink || (!!token && isTokenFresh(token));
    const cred = useLink ? { helperToken: helperTokenMode } : { id_token: token };
    for (const k of storageKeys()) {
      if (k.startsWith(PENDING_DEL_PREFIX)) {
        if (!canAdmin || useLink) continue;
        const id = k.slice(PENDING_DEL_PREFIX.length);
        const res = await syncPost({ action: "delete", id_token: token, id });
        if (res && res.ok) { storageRemove(k); done++; }
        else if (res && PERMANENT_ERRORS.indexOf(String(res.error)) >= 0) storageRemove(k);
        continue;
      }
      if (!k.startsWith(PREFIX)) continue;
      const it = getItem(k.slice(PREFIX.length));
      if (!it) continue;
      if (!it.pendingSync) {
        /* v45: Worker 접수 확인(confirmQueuedAdd)이 끝나지 않은 채 페이지가 다시 열린 요청 —
           시트에 아직 없고 접수한 지 충분히 지났으면 직접 경로로 다시 보낸다(같은 id 는 add_ 가 중복 행 없이 성공). */
        if (it.queuedAt && !queuedConfirmInFlight.has(it.id) && Date.now() - Number(it.queuedAt) >= QUEUED_FLUSH_CHECK_MS) {
          const st = await fetchStatusOne(it.viewToken);
          if (st && st.ok) {
            delete it.queuedAt;
            saveItem(it);
          } else if (st && (st.error === "not_found" || st.error === "invalid_token")) {
            delete it.queuedAt;
            it.pendingSync = true;
            it.pendingAction = "add";
            saveItem(it);
            const res = await sendAdd(it, null, true);
            if (res && res.ok) done++;
          }
        }
        continue;
      }
      if (it.pendingAction === "add") {
        const res = await sendAdd(it, null);
        if (res && res.ok) done++;
      } else if (it.pendingAction === "status") {
        if (!canAdmin) continue;
        const res = await syncPost(Object.assign({ action: "status", id: it.id, status: it.status, reason: it.status === "closed" ? normalizeReason(it.reason) : "" }, cred));
        if (res && res.ok) { it.pendingSync = false; it.pendingAction = ""; it.serverUpdatedAt = Date.now(); saveItem(it); done++; }
        else if (res && PERMANENT_ERRORS.indexOf(String(res.error)) >= 0) { it.pendingSync = false; it.pendingAction = ""; saveItem(it); }
      }
    }
    return done;
  }

  /* ---------- 당근 상품 URL → 상품명 자동 추출 ----------
     GitHub Pages는 정적 호스팅이고 daangn.com은 브라우저 fetch를 403/CORS로 막기 때문에
     HTML을 긁지 않고, URL에 들어 있는 슬러그만으로 상품명을 읽습니다.
     예: /kr/buy-sell/<encoded-slug>-<id>  →  decode → 끝의 짧은 ID 토큰 제거 → '-'를 공백으로 */

  function isDaangnHost(hostname) {
    const host = String(hostname || "").toLowerCase().replace(/^www\./, "");
    return host === "daangn.com" || host.endsWith(".daangn.com");
  }

  /* v44: 텔레그램 '멘트 복사 · 상품 열기' 브리지 페이지(open.html)용 검증 —
     https:// 이고 호스트가 daangn.com 또는 그 하위 도메인일 때만 정규화된 URL을 돌려준다.
     http · javascript: · 다른 도메인 · userinfo(@) · 500자 초과 · 공백/제어문자는 모두 "" (오픈 리다이렉트 차단). */
  function strictDaangnUrl(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s || s.length > 500) return "";
    if (/[\s\u0000-\u001f\u007f]/.test(s)) return "";
    if (!/^https:\/\//i.test(s)) return "";
    let u;
    try {
      u = new URL(s);
    } catch {
      return "";
    }
    if (u.protocol !== "https:") return "";
    if (u.username || u.password || u.port) return "";
    const host = String(u.hostname || "").toLowerCase();
    if (host === "daangn.com" || host.endsWith(".daangn.com")) return u.href;
    return "";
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
    PENDING_DEL_PREFIX,
    THEME_KEY,
    ID_TOKEN_KEY,
    getIdToken,
    setIdToken,
    clearIdToken,
    getTokenClaims,
    getTokenEmail,
    isTokenFresh,
    whoami,
    getHelperToken,
    setHelperToken,
    clearHelperToken,
    helperWhoami,
    SYNC_CONFIG: dgr_sync_config,
    MAX_CODE_REISSUE,
    VIEW_TOKEN_RE,
    isValidViewToken,
    generateViewToken,
    lookupUrlFor,
    fetchStatusOne,
    STATUS_META,
    REJECT_REASONS,
    AUTO_REASONS,
    normalizeReason,
    SAMPLE_ITEMS,
    getItem,
    syncPull,
    syncPost,
    pushAdd,
    pushStatus,
    pushDelete,
    flushPending,
    mergeServerItems,
    storageGet,
    storageSet,
    storageRemove,
    storageKeys,
    loadAllItems,
    saveItem,
    deleteItem,
    buildMent,
    buildMentHtml,
    genCode,
    safeUrl,
    escapeHtml,
    shortSido,
    parseRegionParts,
    regionTagsHtml,
    REGION_COORDS,
    findRegionCoord,
    haversineKm,
    normalizeRadiusKm,
    sanitizeServerAgents,
    matchesRegions,
    copyPlain,
    copyWithToast,
    showToast,
    initTheme,
    extractDanggeunUrl,
    parseDanggeunUrl,
    strictDaangnUrl
  };
})(window);
