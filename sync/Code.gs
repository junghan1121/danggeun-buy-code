/**
 * 당근 바로구매 요청 보드 — 구글 시트 저장소 웹앱 (Google Apps Script, 컨테이너 바인딩)
 *
 * 스프레드시트: https://docs.google.com/spreadsheets/d/1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s/edit
 * 배포: 웹 앱 · 실행 계정 "나" · 액세스 권한 "모든 사용자"
 *
 * GET  ?action=list&id_token=<Google ID token>[&callback=fn]  → { ok, count, items:[...], serverTime }
 *      토큰 없음·무효·만료 → { ok:false, error:"unauthorized" }
 *      권한 없음 → { ok:false, error:"forbidden_email" } (시트 데이터 미노출)
 * GET  ?action=status_one&token=<viewToken>[&callback=fn]  → { ok, code, title, toRegion, status, reason, createdAt, updatedAt }
 *      (v32 · 공개 읽기 전용 단건 조회 — token(viewToken)이 일치하는 1건만 최소 필드로. 4자리 code 조회 불가)
 * POST (Content-Type: text/plain, 본문 JSON)
 *   { action: "add",    item: { id, code, ts, createdAt, title, price, image, link, toRegion, tip, fromRegion, source, viewToken? } }
 *                                                              (공개 — 구매자 요청 등록, 토큰 불필요 · 응답 { ok:true, id, code, viewToken })
 *   { action: "status_one", token }                              (v32 · 공개 읽기 전용 단건 조회)
 *   { action: "whoami", id_token }                               → { ok:true, email, role, name, regions }
 *   { action: "list",   id_token }                               → { ok, count, items:[...], serverTime }
 *   { action: "status", id_token, id, status, reason? }   status ∈ waiting | asking | opened | closed
 *                                                reason(선택, 거절 사유) ∈ 무응답 | 거절 | 판매 완료 | 기타 | ""
 *   { action: "delete", id_token, id }                           (관리자 전용)
 *
 * v21: 새 요청(add 성공, 중복·오류 아님) 등록 직후 스크립트 속성 NOTIFY_TO 주소로 알림 메일 1통 발송(실패해도 등록은 그대로).
 *      시트 맨 끝 P열 reason(거절 사유) 추가 — 기존 15열 순서·데이터는 그대로.
 * v28: 관리자 PIN 인증 제거 — Google Sign-In ID 토큰(id_token) 검증(tokeninfo: HTTP 200 · aud · iss · email_verified · exp).
 *      GOOGLE_CLIENT_ID · NOTIFY_TO 는 스크립트 속성(PropertiesService.getScriptProperties())에만 저장하고 하드코딩하지 않는다.
 * v29: 관리자·대리인 권한 분리(RBAC)
 *      - 시트 `권한` 탭(email | role | name | regions | active | updatedAt)으로 역할·담당 지역을 관리한다.
 *        탭이 없으면 이 스크립트가 안전하게 만들어 준다(permissionSheet_ / ensurePermissionSheet).
 *      - getAuthContext(id_token): 토큰 검증 → `권한` 탭의 활성(active=1) 행으로 { email, role, name, regions } 결정.
 *        행이 없거나 비활성이어도 스크립트 속성 ADMIN_EMAILS(없으면 기존 ALLOWED_EMAILS)에 있는 이메일은
 *        관리자로 인정한다(소유자가 스스로 잠기지 않게 하는 부트스트랩 안전장치).
 *        그 밖의 이메일은 forbidden_email.
 *      - whoami → { ok:true, email, role, name, regions } (다른 사용자 행은 내려주지 않음)
 *      - list   → admin: 삭제되지 않은 전체 요청 / agent: 담당 지역과 일치하는 요청만 서버에서 필터
 *      - status → admin: 아무 요청 / agent: 담당 지역과 일치하는 요청만(아니면 forbidden_region)
 *      - delete → admin 전용 (agent 는 forbidden_role)
 *      - regions 표기: "*"(전체) 또는 쉼표로 구분한 지역 목록.
 *        예) "대구 서구", "대구 달서구, 경북 경주시", "대구"(시/도 전체), "경기 수원시 영통구"
 *        판매 지역(toRegion, 예: "대구광역시 서구 중리동")과 시/도 + 시/군/구 토큰 단위로 정확히 비교한다.
 * v32: 실시간 단건 조회 + 전용 조회 링크
 *      - 요청 시트 맨 끝 Q열 viewToken(20자 이상 추측 불가 토큰) 자동 추가 — 기존 A~P열 순서·데이터는 그대로.
 *      - add: 클라이언트가 유효한 viewToken(>=20자)을 보내면 그대로 쓰고, 없으면 서버가 Utilities.getUuid로 만든다. 응답에 viewToken 포함.
 *      - status_one (GET/POST 공개·읽기 전용): token(viewToken)이 일치하는 삭제되지 않은 요청 1건만
 *        { ok:true, code, title, toRegion, status, reason, createdAt, updatedAt } 로 돌려준다.
 *        4자리 code 만으로는 조회 불가(invalid_token) · 없으면 not_found · 다른 행·연락처·토큰 목록은 내려주지 않는다.
 *      - list 응답에는 viewToken을 담지 않는다.
 * v35: 카카오톡 '나에게 보내기' 알림 — add 성공 직후 기존 메일 알림에 이어 카카오톡 메모 1통 발송(sendKakaoMemo_).
 *      - 발송 전마다 리프레시 토큰으로 새 액세스 토큰을 발급(kakaoAccessToken_)하고, 응답에 새 refresh_token이 오면
 *        스크립트 속성 KAKAO_REFRESH_TOKEN을 자동으로 덮어써 반영구적으로 유지한다.
 *      - REST API 키·클라이언트 시크릿·리프레시 토큰은 스크립트 속성(KAKAO_REST_API_KEY · KAKAO_CLIENT_SECRET · KAKAO_REFRESH_TOKEN)에만 둔다.
 *      - 카카오 알림 실패는 try/catch로 삼켜 요청 등록·메일 알림을 절대 막지 않는다. 수동 점검은 testKakaoMemo().
 * 안전장치: 필드 길이·형식 검증, 중복 id/코드는 덮어쓰지 않음, https URL만 저장,
 *           시트 수식 주입 방지(앞에 '), 행 수 상한(2000), 10분당 신규 80건 제한, LockService 직렬화.
 * 개인정보(전화번호·카톡 ID·실명)는 받지 않는다.
 */
var SPREADSHEET_ID = '1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s';
var HEADERS = ['id', 'code', 'createdAt', 'ts', 'status', 'title', 'price', 'image', 'link', 'toRegion', 'tip', 'fromRegion', 'source', 'updatedAt', 'deleted', 'reason', 'viewToken'];
/* v32: 조회 링크 전용 토큰 열(17 = Q열) · 형식(20~64자 영문·숫자·-·_) */
var VIEW_TOKEN_COL = 17;
var VIEW_TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;
var REASONS = ['무응답', '거절', '판매 완료', '기타'];
var HELPER_URL = 'https://junghan1121.github.io/danggeun-buy-code/helper.html';
var STATUSES = ['waiting', 'asking', 'opened', 'closed'];
var MAX_ROWS = 2000;
var RATE_WINDOW_MS = 10 * 60 * 1000;
var RATE_MAX = 80;
/* v29: 권한 탭 */
var PERM_SHEET_NAME = '권한';
var PERM_HEADERS = ['email', 'role', 'name', 'regions', 'active', 'updatedAt'];
/* 아래 값들은 이 스크립트의 '프로젝트 설정 → 스크립트 속성'에만 저장한다. */
var NOTIFY_TO_PROP = 'NOTIFY_TO';
var GOOGLE_CLIENT_ID_PROP = 'GOOGLE_CLIENT_ID';
var ALLOWED_EMAILS_PROP = 'ALLOWED_EMAILS';   /* v28 허용 명단 — v29부터는 ADMIN_EMAILS가 비어 있을 때만 관리자 부트스트랩으로 쓴다 */
var ADMIN_EMAILS_PROP = 'ADMIN_EMAILS';       /* v29 관리자 부트스트랩 이메일(소문자, 콤마 구분) */
/* v35: 카카오톡 '나에게 보내기' 알림 (값은 스크립트 속성에만 저장) */
var KAKAO_REST_API_KEY_PROP = 'KAKAO_REST_API_KEY';
var KAKAO_CLIENT_SECRET_PROP = 'KAKAO_CLIENT_SECRET';   /* 선택 — 클라이언트 시크릿 사용 시 */
var KAKAO_REFRESH_TOKEN_PROP = 'KAKAO_REFRESH_TOKEN';
var KAKAO_TOKEN_URL = 'https://kauth.kakao.com/oauth/token';
var KAKAO_MEMO_URL = 'https://kapi.kakao.com/v2/api/talk/memo/default/send';
var GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo?id_token=';
var GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

/* 스크립트 속성 읽기 — 비어 있으면 '' (이때는 해당 기능이 안전하게 거절된다). */
function scriptProp_(key) {
  try {
    var v = PropertiesService.getScriptProperties().getProperty(key);
    return v == null ? '' : String(v).trim();
  } catch (e) {
    return '';
  }
}

function parseEmailList_(raw) {
  var parts = String(raw == null ? '' : raw).toLowerCase().split(/[\s,;]+/);
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim();
    if (p && out.indexOf(p) < 0) out.push(p);
  }
  return out;
}

/* 허용 이메일 명단(스크립트 속성 ALLOWED_EMAILS, 콤마·공백·세미콜론 구분, 소문자로 정규화). */
function allowedEmails_() {
  return parseEmailList_(scriptProp_(ALLOWED_EMAILS_PROP));
}

/* v29: 관리자 부트스트랩 명단. ADMIN_EMAILS가 비어 있으면 v28의 ALLOWED_EMAILS를 그대로 쓴다.
   어느 쪽이든 비어 있으면 부트스트랩 없음(권한 탭만으로 판단 · 잠금 실패 = 안전). */
function adminBootstrapEmails_() {
  var list = parseEmailList_(scriptProp_(ADMIN_EMAILS_PROP));
  if (!list.length) list = allowedEmails_();
  return list;
}

/* v28: 토큰 검증 실패를 실행 로그에만 짧게 남긴다(토큰·이메일 원문은 남기지 않음).
   응답에는 원인 코드(reason)만 붙인다 — 허용 명단·토큰 값은 담지 않는다. */
function tokenFail_(reason, detail) {
  try { console.error('google_token_check_failed: ' + reason + (detail ? ' · ' + String(detail).slice(0, 160) : '')); } catch (e) {}
  return { ok: false, error: 'unauthorized', reason: String(reason || '') };
}

/* v28/v29: Google Sign-In ID 토큰 검증 (토큰 자체만 확인한다).
   - 토큰 문자열 형식·length·aud·iss·email_verified·exp 를 모두 통과해야 유효한 Google 토큰이다.
   - 토큰이 없거나 무효·만료·다른 앱 대상이면 모두 unauthorized.
   - v29부터는 이메일 허용 여부를 여기서 보지 않고 getAuthContext()의 권한 탭·부트스트랩 명단으로 판단한다.
   반환: { ok:true, email } | { ok:false, error:'unauthorized' } */
function verifyGoogleIdToken_(idToken) {
  var token = typeof idToken === 'string' ? idToken.trim() : '';
  if (!token || token.length > 4096) return tokenFail_('bad_token_input');
  var clientId = scriptProp_(GOOGLE_CLIENT_ID_PROP);
  if (!clientId) return tokenFail_('client_id_missing');
  var resp;
  try {
    resp = UrlFetchApp.fetch(GOOGLE_TOKENINFO_URL + encodeURIComponent(token), {
      method: 'get',
      muteHttpExceptions: true
    });
  } catch (e) {
    return tokenFail_('fetch_error', String((e && e.message) || e));
  }
  if (!resp || resp.getResponseCode() !== 200) return tokenFail_('tokeninfo_http', resp ? resp.getResponseCode() : 'no_response');
  var info;
  try {
    info = JSON.parse(resp.getContentText());
  } catch (e2) {
    return tokenFail_('tokeninfo_parse');
  }
  if (!info || typeof info !== 'object') return tokenFail_('tokeninfo_empty');
  if (String(info.aud || '') !== clientId) return tokenFail_('aud_mismatch', String(info.aud || ''));
  if (GOOGLE_ISSUERS.indexOf(String(info.iss || '')) < 0) return tokenFail_('iss_mismatch', String(info.iss || ''));
  var verified = info.email_verified === true || String(info.email_verified).toLowerCase() === 'true';
  if (!verified) return tokenFail_('email_not_verified');
  var exp = Number(info.exp);
  if (!isFinite(exp) || exp * 1000 <= Date.now()) return tokenFail_('expired');
  var email = normEmail_(info.email);
  if (!email) return tokenFail_('email_missing');
  return { ok: true, email: email };
}

/* =====================================================================
   v29: RBAC — 권한 탭 · 지역 매칭 (순수 함수는 여기 모아 두어 로컬 Node 테스트로 검증한다)
   ===================================================================== */

function normEmail_(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}

/* v29: 권한 탭 active 값 — '1' · true · 'true' · 1 · 'y' · 'yes' · 'on' · '활성' 이면 활성. 그 밖은 비활성. */
function isActiveFlag_(v) {
  if (v === true || v === 1) return true;
  var s = String(v == null ? '' : v).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'y' || s === 'yes' || s === 'on' || s === '활성';
}

/* v29: 시/도 이름 정규화 표 — 전체 이름·약칭·흔한 별칭을 하나의 키로 모은다. */
var SIDO_CANON_ = {
  '서울특별시': '서울', '서울': '서울', '서울시': '서울',
  '부산광역시': '부산', '부산': '부산', '부산시': '부산',
  '대구광역시': '대구', '대구': '대구', '대구시': '대구',
  '인천광역시': '인천', '인천': '인천', '인천시': '인천',
  '대전광역시': '대전', '대전': '대전', '대전시': '대전',
  '울산광역시': '울산', '울산': '울산', '울산시': '울산',
  '세종특별자치시': '세종', '세종시': '세종', '세종': '세종',
  '경기도': '경기', '경기': '경기',
  '강원특별자치도': '강원', '강원도': '강원', '강원': '강원',
  '충청북도': '충북', '충북': '충북',
  '충청남도': '충남', '충남': '충남',
  '전북특별자치도': '전북', '전라북도': '전북', '전북': '전북',
  '전남광주통합특별시': '전남광주', '전남광주': '전남광주', '광주전남': '전남광주',
  '광주광역시': '전남광주', '광주': '전남광주', '전라남도': '전남광주', '전남': '전남광주',
  '경상북도': '경북', '경북': '경북',
  '경상남도': '경남', '경남': '경남',
  '제주특별자치도': '제주', '제주도': '제주', '제주': '제주'
};

/* 구분자(> · / · | · · · 쉼표)와 연속 공백을 하나의 공백으로 정규화한다. */
function normRegionText_(v) {
  var s = String(v == null ? '' : v);
  try { s = s.normalize('NFC'); } catch (e) {}
  return s
    .replace(/[>\u203A\u3009\uFF1E\/\\|·•,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sidoCanon_(token) {
  var t = normRegionText_(token);
  if (!t) return '';
  return Object.prototype.hasOwnProperty.call(SIDO_CANON_, t) ? SIDO_CANON_[t] : '';
}

/* 권한 탭 regions 칸(문자열 "대구 서구, 경북 경주시" 또는 배열) → 정규화된 지역 목록. '*'는 그대로 둔다. */
function parseRegionList_(agentRegions) {
  var out = [];
  function push(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return;
    if (s === '*') { if (out.indexOf('*') < 0) out.push('*'); return; }
    var t = normRegionText_(s);
    if (t && out.indexOf(t) < 0) out.push(t);
  }
  if (Object.prototype.toString.call(agentRegions) === '[object Array]') {
    for (var i = 0; i < agentRegions.length; i++) push(agentRegions[i]);
  } else {
    var parts = String(agentRegions == null ? '' : agentRegions).split(/[,;\n\r]+/);
    for (var j = 0; j < parts.length; j++) push(parts[j]);
  }
  return out;
}

/* 판매 지역(예: "대구광역시 서구 중리동") → { sido: "대구", rest: ["서구","중리동"] } */
function parseItemRegion_(itemRegion) {
  var text = normRegionText_(itemRegion);
  if (!text) return null;
  var tokens = text.split(' ');
  var sido = sidoCanon_(tokens[0]);
  if (sido) return { sido: sido, rest: tokens.slice(1) };
  return { sido: '', rest: tokens };
}

/* 담당 지역 한 항목(예: "대구 서구", "대구", "경기 수원시 영통구") → { sido, rest } */
function parseAgentRegion_(text) {
  var tokens = normRegionText_(text).split(' ');
  if (!tokens.length || !tokens[0]) return null;
  var sido = sidoCanon_(tokens[0]);
  if (sido) return { sido: sido, rest: tokens.slice(1) };
  return { sido: '', rest: tokens };
}

/* 앞에서부터 토큰이 정확히 같은지 (부분 문자열 비교가 아니다 — "수성"은 "수성구"와 다르다) */
function isTokenPrefix_(prefix, tokens) {
  if (prefix.length > tokens.length) return false;
  for (var i = 0; i < prefix.length; i++) {
    if (prefix[i] !== tokens[i]) return false;
  }
  return true;
}

/* v29: 판매 지역이 대리인 담당 지역(목록)에 들어가는지.
   - '*' 는 모든 지역에 일치.
   - 시/도가 있는 담당 지역: 시/도가 같고, 시/군/구가 있으면 판매 지역 앞 토큰과 정확히 같아야 한다.
     (시/도만 있으면 그 시/도 전체)
   - 시/도 없이 시/군/구만 적은 담당 지역(예: "수원시 영통구"): 두 토큰 이상일 때만 판매 지역 앞 토큰과 비교한다.
     단일 토큰("수성구" 등)은 다른 시/도 동명 구와 헷갈리므로 일치하지 않는다.
   - 빈 판매 지역은 '*' 외에는 일치하지 않는다. */
function matchesAgentRegions(itemRegion, agentRegions) {
  var regions = parseRegionList_(agentRegions);
  if (!regions.length) return false;
  if (regions.indexOf('*') >= 0) return true;
  var item = parseItemRegion_(itemRegion);
  if (!item) return false;
  for (var i = 0; i < regions.length; i++) {
    var entry = parseAgentRegion_(regions[i]);
    if (!entry) continue;
    if (entry.sido) {
      if (item.sido !== entry.sido) continue;
      if (!entry.rest.length) return true;
      if (isTokenPrefix_(entry.rest, item.rest)) return true;
    } else if (entry.rest.length >= 2) {
      if (isTokenPrefix_(entry.rest, item.rest)) return true;
    }
  }
  return false;
}

/* 권한 탭 한 행 → 권한 문맥(활성 여부 포함). role 은 admin 이 아니면 agent(최소 권한). */
function permissionRowToAuth_(email, row) {
  if (!row) return null;
  var roleRaw = String(row[1] == null ? '' : row[1]).trim().toLowerCase();
  var role = roleRaw === 'admin' ? 'admin' : 'agent';
  var name = text_(row[2], 40) || (role === 'admin' ? '관리자' : '대리인');
  var regions = role === 'admin' ? ['*'] : parseRegionList_(row[3]);
  return { ok: true, email: normEmail_(email), role: role, name: name, regions: regions, active: isActiveFlag_(row[4]) };
}

/* v29: (순수) 이메일 + 권한 행 + 부트스트랩 명단 → 권한 문맥.
   - 활성 행이 있으면 그 행의 role/name/regions.
   - 행이 없거나 비활성이면: 부트스트랩 명단의 이메일은 관리자, 그 밖은 forbidden_email. */
function resolveAuth_(email, permRow, bootstrapEmails) {
  var em = normEmail_(email);
  if (!em) return { ok: false, error: 'unauthorized' };
  var boot = bootstrapEmails || [];
  var inBoot = boot.indexOf(em) >= 0;
  if (permRow) {
    var a = permissionRowToAuth_(em, permRow);
    if (a.active) return { ok: true, email: em, role: a.role, name: a.name, regions: a.regions };
    if (inBoot) return { ok: true, email: em, role: 'admin', name: '관리자', regions: ['*'] };
    return { ok: false, error: 'forbidden_email' };
  }
  if (inBoot) return { ok: true, email: em, role: 'admin', name: '관리자', regions: ['*'] };
  return { ok: false, error: 'forbidden_email' };
}

/* v29: 이 권한으로 그 요청을 볼 수 있는지 — admin 은 전체, agent 는 담당 지역 일치만. */
function canSeeItem_(auth, item) {
  if (!auth || !auth.ok) return false;
  if (auth.role === 'admin') return true;
  return matchesAgentRegions(item && item.toRegion, auth.regions);
}

/* v29: 상태 변경 권한 — 볼 수 있는 요청과 같다(admin 전체 / agent 담당 지역). */
function canStatusItem_(auth, item) {
  return canSeeItem_(auth, item);
}

/* v29: 삭제 권한 — admin 전용. */
function canDeleteItem_(auth) {
  return !!(auth && auth.ok && auth.role === 'admin');
}

/* 요청 시트 — `권한` 탭이 아닌 첫 시트(보통 `시트1`). */
function sheet_() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sheets = ss.getSheets();
  var sh = null;
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getName() !== PERM_SHEET_NAME) { sh = sheets[i]; break; }
  }
  if (!sh) sh = sheets[0];
  if (sh.getLastRow() === 0 || String(sh.getRange(1, 1).getValue()) !== 'id') {
    if (sh.getMaxColumns() < HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), HEADERS.length - sh.getMaxColumns());
    }
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sh.setFrozenRows(1);
  } else {
    /* v21/v32: 기존 열(A~O) 순서는 건드리지 않고 맨 끝 P열 reason · Q열 viewToken 헤더만 보장한다. */
    if (sh.getMaxColumns() < HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), HEADERS.length - sh.getMaxColumns());
    }
    var tail = sh.getRange(1, HEADERS.length - 1, 1, 2).getValues()[0];
    if (String(tail[0]) !== 'reason') sh.getRange(1, HEADERS.length - 1).setValue('reason');
    if (String(tail[1]) !== 'viewToken') sh.getRange(1, HEADERS.length).setValue('viewToken');
  }
  return sh;
}

/* v29: `권한` 탭 — 없으면 만들고 헤더(email | role | name | regions | active | updatedAt)를 보장한다. */
function permissionSheet_(createIfMissing) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sh = ss.getSheetByName(PERM_SHEET_NAME);
  if (!sh) {
    if (!createIfMissing) return null;
    sh = ss.insertSheet(PERM_SHEET_NAME);
  }
  var first = sh.getLastRow() >= 1 ? String(sh.getRange(1, 1).getValue()) : '';
  if (first !== 'email') {
    if (sh.getMaxColumns() < PERM_HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), PERM_HEADERS.length - sh.getMaxColumns());
    }
    sh.getRange(1, 1, 1, PERM_HEADERS.length).setValues([PERM_HEADERS]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/* 편집기에서 한 번 실행해 `권한` 탭 자동 생성을 점검·보장하는 수동 헬퍼. */
function ensurePermissionSheet() {
  var sh = permissionSheet_(true);
  return sh.getName();
}

/* 권한 탭의 데이터 행(2행부터). 읽기 실패는 [] — 부트스트랩 관리자만 통과하고 나머지는 잠긴다(안전). */
function readPermissionRows_() {
  try {
    var sh = permissionSheet_(true);
    var last = sh.getLastRow();
    if (last < 2) return [];
    return sh.getRange(2, 1, last - 1, PERM_HEADERS.length).getValues();
  } catch (e) {
    try { console.error('permission_sheet_read_failed: ' + String((e && e.message) || e)); } catch (e2) {}
    return [];
  }
}

/* 이메일로 권한 행 찾기. 같은 이메일이 여러 행이면 활성 행을 먼저, 없으면 첫 행을 돌려준다. */
function findPermissionRow_(email) {
  var em = normEmail_(email);
  if (!em) return null;
  var rows = readPermissionRows_();
  var fallback = null;
  for (var i = 0; i < rows.length; i++) {
    if (normEmail_(rows[i][0]) !== em) continue;
    if (isActiveFlag_(rows[i][4])) return rows[i];
    if (!fallback) fallback = rows[i];
  }
  return fallback;
}

/* v29: Google ID 토큰 → { ok:true, email, role, name, regions } | { ok:false, error } */
function getAuthContext(idToken) {
  var v = verifyGoogleIdToken_(idToken);
  if (!v.ok) return v;
  var email = normEmail_(v.email);
  var row = findPermissionRow_(email);
  return resolveAuth_(email, row, adminBootstrapEmails_());
}

function text_(v, max) {
  var s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) : s;
}

/* 시트 수식 주입 방지: = + - @ 로 시작하는 글자는 앞에 ' 를 붙여 저장하고 읽을 때 떼어 낸다. */
function cell_(s) {
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function plain_(s) {
  return String(s == null ? '' : s).replace(/^'/, '');
}

function url_(v) {
  var s = text_(v, 500);
  return /^https:\/\/[^\s]+$/i.test(s) ? s : '';
}
function safeCode_(v) {
  var s = text_(v, 12);
  return /^[A-Za-z0-9]{2,12}$/.test(s) ? s : '';
}
function safeId_(v) {
  var s = text_(v, 48);
  return /^[A-Za-z0-9_-]{4,48}$/.test(s) ? s : '';
}
function safeStatus_(v) {
  var s = text_(v, 12);
  return STATUSES.indexOf(s) >= 0 ? s : '';
}
function safeReason_(v) {
  var s = text_(v, 12);
  return REASONS.indexOf(s) >= 0 ? s : '';
}
/* 보낸 reason 값 자체가 화이트리스트 밖이면 거절한다. 빈 문자열·누락은 허용(해제). */
function isValidReason_(v) {
  var s = text_(v, 12);
  return s === '' || REASONS.indexOf(s) >= 0;
}

function readRows_(sh) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
}

function isDeleted_(r) {
  var d = r[14];
  return d === 1 || d === true || String(d) === '1' || String(d).toLowerCase() === 'true' || String(d).toUpperCase() === 'Y';
}

function rowToItem_(r) {
  return {
    id: plain_(r[0]),
    code: String(r[1] == null ? '' : r[1]),
    createdAt: (r[2] instanceof Date) ? Utilities.formatDate(r[2], 'Asia/Seoul', 'M/d HH:mm') : plain_(r[2]),
    ts: Number(r[3]) || 0,
    status: safeStatus_(r[4]) || 'waiting',
    title: plain_(r[5]),
    price: plain_(r[6]),
    image: String(r[7] == null ? '' : r[7]),
    link: plain_(r[8]),
    toRegion: plain_(r[9]),
    tip: Number(r[10]) || 0,
    fromRegion: plain_(r[11]),
    source: plain_(r[12]),
    updatedAt: Number(r[13]) || 0,
    reason: safeReason_(r[15])
  };
}

function json_(obj, cb) {
  var body = JSON.stringify(obj);
  if (cb) {
    return ContentService.createTextOutput(cb + '(' + body + ');').setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

function callback_(e) {
  var cb = e && e.parameter && e.parameter.callback ? String(e.parameter.callback) : '';
  return /^[A-Za-z_$][A-Za-z0-9_$]{0,40}$/.test(cb) ? cb : '';
}

/* 시트 목록 응답 — 호출 전에 getAuthContext()로 권한 확인을 마친 경로에서만 부른다.
   v29: admin 은 삭제되지 않은 전체, agent 는 담당 지역과 일치하는 요청만 내려준다(서버 필터). */
function listResponse_(cb, auth) {
  var sh = sheet_();
  var rows = readRows_(sh);
  var items = [];
  for (var i = 0; i < rows.length; i++) {
    if (isDeleted_(rows[i])) continue;
    var it = rowToItem_(rows[i]);
    if (it.id && canSeeItem_(auth, it)) items.push(it);
  }
  items.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
  return json_({ ok: true, count: items.length, items: items, serverTime: Date.now() }, cb);
}

/* v32: 조회 링크 전용 토큰 — 20~64자 영문·숫자·-·_. 형식이 안 맞으면 '' (4자리 code·짧은 토큰은 거절). */
function viewToken_(v) {
  var s = String(v == null ? '' : v).trim();
  return VIEW_TOKEN_RE.test(s) ? s : '';
}

/* v32: 추측 불가 토큰 생성 — UUID(하이픈 제거) 32자 hex. */
function newViewToken_() {
  var t = '';
  for (var i = 0; i < 5; i++) {
    t = String(Utilities.getUuid()).replace(/-/g, '');
    if (VIEW_TOKEN_RE.test(t)) return t;
  }
  return t;
}

/* v32: 시트 행에서 viewToken 열(17열 = Q열) 값 */
function rowViewToken_(r) {
  return String(r && r[VIEW_TOKEN_COL - 1] != null ? r[VIEW_TOKEN_COL - 1] : '').trim();
}

/* v32: 삭제되지 않은 행 중 viewToken이 같은 요청 1건(여러 개면 가장 최근 ts). 없으면 null. */
function findByViewToken_(rows, token) {
  var hit = null;
  for (var i = 0; i < rows.length; i++) {
    if (isDeleted_(rows[i])) continue;
    if (rowViewToken_(rows[i]) !== token) continue;
    var it = rowToItem_(rows[i]);
    if (!it.id) continue;
    if (!hit || (it.ts || 0) > (hit.ts || 0)) hit = it;
  }
  return hit;
}

/* v32: 공개 읽기 전용 단건 상태 조회 — token(viewToken)이 일치하는 요청 1건만 최소 필드로 돌려준다.
   - 4자리 code·짧은/잘못된 토큰 → invalid_token · 없거나 삭제됨 → not_found.
   - 다른 행·이메일·관리/대리인 정보·viewToken 목록은 절대 내려주지 않는다. */
function statusOne_(rawToken, cb) {
  var token = viewToken_(rawToken);
  if (!token) return json_({ ok: false, error: 'invalid_token' }, cb);
  var sh = sheet_();
  var rows = readRows_(sh);
  var it = findByViewToken_(rows, token);
  if (!it) return json_({ ok: false, error: 'not_found' }, cb);
  return json_({
    ok: true,
    code: it.code,
    title: it.title,
    toRegion: it.toRegion,
    status: it.status,
    reason: it.reason,
    createdAt: it.createdAt,
    updatedAt: it.updatedAt
  }, cb);
}

function doGet(e) {
  var cb = callback_(e);
  try {
    var p = (e && e.parameter) || {};
    var action = p.action || 'list';
    /* v32: 공개 읽기 전용 단건 조회. action 이 status_one 이면 로그인 없이 viewToken으로 1건만. */
    if (action === 'status_one') return statusOne_(p.token, cb);
    if (action !== 'list') return json_({ ok: false, error: 'unknown_action' }, cb);
    /* v28/v29: GET 목록 조회도 Google ID 토큰 + 권한 확인 필수. 토큰이 없거나 무효면 시트를 읽지 않고 unauthorized. */
    var authGet = getAuthContext(p.id_token);
    if (!authGet.ok) return json_(authGet, cb);
    return listResponse_(cb, authGet);
  } catch (err) {
    return json_({ ok: false, error: 'server_error', message: String((err && err.message) || err) }, cb);
  }
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '';
    var body = raw ? JSON.parse(raw) : {};
    var action = String(body.action || '');

    /* v32: 공개 읽기 전용 단건 상태 조회 — viewToken(token)이 일치하는 요청 1건만 최소 필드로. 로그인 불필요. */
    if (action === 'status_one') return statusOne_(body.token);

    /* v29: whoami — 로그인한 계정의 권한 문맥만 돌려준다(다른 사용자 행·권한 명단은 내려주지 않음). */
    if (action === 'whoami') {
      var authWho = getAuthContext(body.id_token);
      if (!authWho.ok) return json_(authWho);
      return json_({ ok: true, email: authWho.email, role: authWho.role, name: authWho.name, regions: authWho.regions });
    }
    /* v29: 목록 조회 — admin 전체 / agent 담당 지역만 서버 필터. */
    if (action === 'list') {
      var authList = getAuthContext(body.id_token);
      if (!authList.ok) return json_(authList);
      return listResponse_('', authList);
    }
    /* v29: status 는 역할·지역을 실행 안에서 확인하고, delete 는 관리자만이다.
       PIN 파라미터는 받지 않는다(id_token 이 없으면 unauthorized). */
    var auth = null;
    if (action === 'status' || action === 'delete') {
      auth = getAuthContext(body.id_token);
      if (!auth.ok) return json_(auth);
      if (action === 'delete' && !canDeleteItem_(auth)) return json_({ ok: false, error: 'forbidden_role' });
    } else if (action !== 'add') {
      return json_({ ok: false, error: 'unknown_action' });
    }

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
    try {
      var sh = sheet_();
      var rows = readRows_(sh);
      var now = Date.now();
      if (action === 'add') return add_(sh, rows, body.item || {}, now);
      if (action === 'status') return setStatus_(sh, rows, body, now, auth);
      if (action === 'delete') return remove_(sh, rows, body, now);
      return json_({ ok: false, error: 'unknown_action' });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: 'server_error', message: String((err && err.message) || err) });
  }
}

/* 살아 있는(삭제 표시 없음) 행 중 id가 같은 시트 행 번호(2부터) */
function findRow_(rows, id) {
  for (var i = 0; i < rows.length; i++) {
    if (!isDeleted_(rows[i]) && plain_(rows[i][0]) === id) return i + 2;
  }
  return -1;
}

function add_(sh, rows, src, now) {
  var id = safeId_(src.id);
  var code = safeCode_(src.code);
  if (!id || !code) return json_({ ok: false, error: 'invalid_item' });
  /* v32: 클라이언트가 20자 이상 유효한 viewToken을 보내면 그대로 쓰고, 없으면 서버가 생성한다. */
  var viewToken = viewToken_(src.viewToken);

  var live = 0;
  var recent = 0;
  var dupCode = false;
  for (var i = 0; i < rows.length; i++) {
    if (isDeleted_(rows[i])) continue;
    live++;
    if (plain_(rows[i][0]) === id) {
      /* v23/v32: 같은 id 재전송은 덮어쓰지 않는다. 보낸 viewToken이 저장된 토큰과 같을 때만 그대로 돌려준다(추측 id로 토큰이 새지 않게). */
      var dupOut = { ok: true, duplicate: true, id: id, code: String(rows[i][1]) };
      if (viewToken && rowViewToken_(rows[i]) === viewToken) dupOut.viewToken = viewToken;
      return json_(dupOut);
    }
    if (String(rows[i][1]) === code) dupCode = true;
    if ((Number(rows[i][3]) || 0) > now - RATE_WINDOW_MS) recent++;
  }
  if (dupCode) return json_({ ok: false, error: 'duplicate_code' });
  if (live >= MAX_ROWS) return json_({ ok: false, error: 'full' });
  if (recent >= RATE_MAX) return json_({ ok: false, error: 'rate_limited' });

  /* v32: 토큰이 없거나 다른 행(삭제 행 포함)과 겹치면 새로 만는다. */
  function tokenTaken_(t) {
    for (var j = 0; j < rows.length; j++) {
      if (rowViewToken_(rows[j]) === t) return true;
    }
    return false;
  }
  if (!viewToken || tokenTaken_(viewToken)) {
    for (var k = 0; k < 5; k++) {
      viewToken = newViewToken_();
      if (!tokenTaken_(viewToken)) break;
    }
  }

  var ts = Number(src.ts);
  /* v23: 10분보다 오래됐거나 1분보다 미래인 ts는 서버 시각으로 강제(오래된 ts로 add 레이트 리밋 우회 방지). */
  if (!isFinite(ts) || ts < now - RATE_WINDOW_MS || ts > now + 60000) ts = now;
  var tip = Number(src.tip);
  if (!isFinite(tip) || tip < 0 || tip > 100000) tip = 0;
  tip = Math.floor(tip);

  var row = [
    id,
    code,
    cell_(text_(src.createdAt, 30)),
    ts,
    'waiting',
    cell_(text_(src.title, 120)) || '당근 상품 바로구매 요청',
    cell_(text_(src.price, 30)),
    url_(src.image),
    url_(src.link),
    cell_(text_(src.toRegion, 60)),
    tip,
    cell_(text_(src.fromRegion, 60)),
    text_(src.source, 20) || 'buyer',
    now,
    '',
    '',
    viewToken
  ];
  sh.appendRow(row);
  notifyNew_(row);
  /* v35: 카카오톡 '나에게 보내기' 알림 — 내부 try/catch로 실패해도 등록 응답은 그대로 나간다. */
  sendKakaoMemo_(row);
  return json_({ ok: true, id: id, code: code, viewToken: viewToken });
}

function setStatus_(sh, rows, body, now, auth) {
  var id = safeId_(body.id);
  var status = safeStatus_(body.status);
  if (!id || !status) return json_({ ok: false, error: 'invalid_item' });
  var hasReason = Object.prototype.hasOwnProperty.call(body, 'reason');
  if (hasReason && !isValidReason_(body.reason)) return json_({ ok: false, error: 'invalid_item' });
  var r = findRow_(rows, id);
  if (r < 0) return json_({ ok: false, error: 'not_found' });
  /* v29: 대리인은 담당 지역과 일치하는 요청만 상태를 바꿀 수 있다. */
  var item = rowToItem_(rows[r - 2]);
  if (!canStatusItem_(auth, item)) return json_({ ok: false, error: 'forbidden_region' });
  sh.getRange(r, 5).setValue(status);
  /* 거절 사유는 'closed'일 때만 저장한다. 다른 상태로 바뀌면 비운다. */
  var curReason = rows[r - 2] ? safeReason_(rows[r - 2][15]) : '';
  var reason = '';
  if (status === 'closed') reason = hasReason ? safeReason_(body.reason) : curReason;
  sh.getRange(r, 16).setValue(reason);
  sh.getRange(r, 14).setValue(now);
  return json_({ ok: true, id: id, status: status, reason: reason });
}

/* 새 요청 알림 메일 — add 성공(중복·오류 아님) 직후 1통. 실패해도 등록은 절대 막지 않는다. */
function notifyNew_(row) {
  try {
    var code = String(row[1] == null ? '' : row[1]);
    var createdAt = plain_(row[2]);
    var title = plain_(row[5]) || '당근 상품 바로구매 요청';
    var price = plain_(row[6]);
    var link = String(row[8] == null ? '' : row[8]);
    var toRegion = plain_(row[9]);
    var subject = '[당근 바로구매] 새 요청 ' + code + ' · ' + (toRegion || '지역 미상') + ' · ' + title;
    subject = subject.replace(/\s+/g, ' ').slice(0, 150);
    var lines = [
      '새 바로구매 요청이 등록되었어요.',
      '',
      '구매코드: ' + code,
      '상품명: ' + title,
      '가격: ' + (price || '미입력'),
      '판매 지역: ' + (toRegion || '미입력'),
      '요청 시각: ' + createdAt,
      '당근 링크: ' + (link || '없음'),
      '',
      '대리인 보드: ' + HELPER_URL
    ];
    var to = scriptProp_(NOTIFY_TO_PROP);
    if (!to) return;
    MailApp.sendEmail({ to: to, subject: subject, body: lines.join('\n') });
  } catch (e) {
    /* 메일 권한·쿼터 실패는 요청 등록을 막지 않는다. 진단용으로만 실행 로그에 남긴다. */
    try { console.error('mail_notify_failed: ' + String((e && e.message) || e)); } catch (ignore) {}
  }
}

/* =====================================================================
   v35: 카카오톡 '나에게 보내기' 알림
   - kakaoAccessToken_: 매번 리프레시 토큰으로 새 액세스 토큰 발급 + 새 refresh_token 자동 저장
   - kakaoSendTextMemo_: 텍스트 템플릿 1통 발송 → { ok, http, result_code }
   - sendKakaoMemo_(row): add 직후 호출(실패해도 등록을 막지 않음)
   - testKakaoMemo(): 편집기 수동 테스트 함수
   ===================================================================== */

/* v35: 리프레시 토큰 → 액세스 토큰. 응답에 새 refresh_token이 오면 스크립트 속성을 자동 덮어쓰기.
   반환: { ok:true, accessToken } | { ok:false, error } — 토큰·시크릿 값은 로그·반환값에 담지 않는다. */
function kakaoAccessToken_() {
  var restKey = scriptProp_(KAKAO_REST_API_KEY_PROP);
  var refresh = scriptProp_(KAKAO_REFRESH_TOKEN_PROP);
  if (!restKey || !refresh) return { ok: false, error: 'kakao_not_configured' };
  var payload = {
    grant_type: 'refresh_token',
    client_id: restKey,
    refresh_token: refresh
  };
  var secret = scriptProp_(KAKAO_CLIENT_SECRET_PROP);
  if (secret) payload.client_secret = secret;
  var resp;
  try {
    resp = UrlFetchApp.fetch(KAKAO_TOKEN_URL, {
      method: 'post',
      contentType: 'application/x-www-form-urlencoded;charset=utf-8',
      payload: payload,
      muteHttpExceptions: true
    });
  } catch (e) {
    try { console.error('kakao_token_fetch_error: ' + String((e && e.message) || e)); } catch (ignore) {}
    return { ok: false, error: 'kakao_token_fetch_error' };
  }
  var http = resp ? resp.getResponseCode() : 0;
  var j = null;
  try { j = JSON.parse(resp.getContentText()); } catch (e2) {}
  if (http !== 200 || !j || !j.access_token) {
    /* 오류 코드(error)만 짧게 실행 로그에 남긴다 — 토큰·시크릿은 남기지 않는다. */
    var errCode = (j && j.error) ? String(j.error).slice(0, 60) : ('http_' + http);
    try { console.error('kakao_token_failed: ' + errCode); } catch (ignore2) {}
    return { ok: false, error: 'kakao_token_failed:' + errCode };
  }
  /* 만료 1개월 전부터 재갱신 시 새 refresh_token이 내려온다 → 자동으로 덮어써 유지한다. */
  if (j.refresh_token) {
    try { PropertiesService.getScriptProperties().setProperty(KAKAO_REFRESH_TOKEN_PROP, String(j.refresh_token)); } catch (ignore3) {}
  }
  return { ok: true, accessToken: String(j.access_token) };
}

/* v35: 카카오톡 '나에게 보내기' 기본(텍스트) 템플릿 1통 발송.
   반환: { ok, http, result_code, error? } — 토큰·시크릿은 담지 않는다. */
function kakaoSendTextMemo_(text) {
  var tok = kakaoAccessToken_();
  if (!tok.ok) return { ok: false, http: 0, result_code: -1, error: tok.error };
  var bodyText = String(text == null ? '' : text);
  if (bodyText.length > 200) bodyText = bodyText.slice(0, 199) + '…';
  var template = {
    object_type: 'text',
    text: bodyText,
    link: { web_url: HELPER_URL, mobile_web_url: HELPER_URL },
    button_title: '대리인 보드 열기'
  };
  var resp;
  try {
    resp = UrlFetchApp.fetch(KAKAO_MEMO_URL, {
      method: 'post',
      contentType: 'application/x-www-form-urlencoded;charset=utf-8',
      headers: { Authorization: 'Bearer ' + tok.accessToken },
      payload: { template_object: JSON.stringify(template) },
      muteHttpExceptions: true
    });
  } catch (e) {
    try { console.error('kakao_memo_fetch_error: ' + String((e && e.message) || e)); } catch (ignore) {}
    return { ok: false, http: 0, result_code: -1, error: 'kakao_memo_fetch_error' };
  }
  var http = resp ? resp.getResponseCode() : 0;
  var j = null;
  try { j = JSON.parse(resp.getContentText()); } catch (e2) {}
  var rc = (j && typeof j.result_code !== 'undefined') ? Number(j.result_code) : -1;
  if (http === 200 && rc === 0) return { ok: true, http: http, result_code: rc };
  var detail = '';
  if (j) detail = String(j.msg || j.error_description || j.error || '').slice(0, 120);
  try { console.error('kakao_memo_failed: http=' + http + ' rc=' + rc + (detail ? ' msg=' + detail : '')); } catch (ignore4) {}
  return { ok: false, http: http, result_code: rc, error: detail || ('http_' + http) };
}

/* v35: 새 요청 카카오톡 알림 — add 성공(중복·오류 아님) 직후 1통. 실패해도 요청 등록은 절대 막지 않는다. */
function sendKakaoMemo_(row) {
  try {
    var code = String(row[1] == null ? '' : row[1]);
    var title = plain_(row[5]) || '당근 상품 바로구매 요청';
    if (title.length > 60) title = title.slice(0, 59) + '…';
    var price = plain_(row[6]) || '미입력';
    var region = plain_(row[9]) || '미입력';
    var text = '[당근 바로구매] 새 요청\n코드: ' + code + '\n상품: ' + title + '\n가격: ' + price + '\n지역: ' + region + '\n\n대리인 보드: ' + HELPER_URL;
    var r = kakaoSendTextMemo_(text);
    if (!r.ok) { try { console.error('kakao_notify_failed: ' + (r.error || 'unknown')); } catch (ignore) {} }
  } catch (err) {
    /* 카카오 알림 오류는 요청 등록·메일 알림을 막지 않는다. 진단용으로만 실행 로그에 남긴다. */
    try { console.error('kakao_notify_failed: ' + String((err && err.message) || err)); } catch (ignore2) {}
  }
}

/* 수동 확인용 — 편집기에서 한 번 실행하면 리프레시 토큰 갱신·카카오톡 메모 발송 결과(HTTP·result_code)를 실행 로그에 남긴다. */
function testKakaoMemo() {
  var text = '[당근 바로구매] 새 요청 (테스트)\n코드: 0000\n상품: 카카오톡 알림 연동 테스트\n가격: 0원\n지역: 대구광역시 서구 중리동\n\n대리인 보드: ' + HELPER_URL;
  var r = kakaoSendTextMemo_(text);
  var line = 'testKakaoMemo: ' + JSON.stringify(r);
  try { Logger.log(line); } catch (e) {}
  return line;
}

/* 삭제는 관리자만(doPost 에서 canDeleteItem_ 로 먼저 확인). */
function remove_(sh, rows, body, now) {
  var id = safeId_(body.id);
  if (!id) return json_({ ok: false, error: 'invalid_item' });
  var r = findRow_(rows, id);
  if (r < 0) return json_({ ok: true, missing: true });
  sh.getRange(r, 15).setValue('1');
  sh.getRange(r, 14).setValue(now);
  return json_({ ok: true, id: id, deleted: true });
}

/* 수동 확인용 — 편집기에서 한 번 실행하면 UrlFetchApp 권한 승인과 tokeninfo 호출을 점검할 수 있다. */
function testUrlFetch() {
  var resp = UrlFetchApp.fetch(GOOGLE_TOKENINFO_URL + 'invalid', { method: 'get', muteHttpExceptions: true });
  return 'tokeninfo_http_' + resp.getResponseCode();
}

/* 수동 확인용 — 편집기에서 한 번 실행하면 메일 권한 승인과 발송을 바로 점검할 수 있다. */
function testNotifyMail() {
  var to = scriptProp_(NOTIFY_TO_PROP);
  if (!to) return 'notify_to_missing';
  MailApp.sendEmail({
    to: to,
    subject: '[당근 바로구매] 알림 메일 테스트',
    body: '새 요청 알림 메일 테스트입니다.\n\n대리인 보드: ' + HELPER_URL
  });
}
