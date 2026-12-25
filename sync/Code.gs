/**
 * 당근 바로구매 요청 보드 — 구글 시트 저장소 웹앱 (Google Apps Script, 컨테이너 바인딩)
 *
 * 스프레드시트: https://docs.google.com/spreadsheets/d/1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s/edit
 * 배포: 웹 앱 · 실행 계정 "나" · 액세스 권한 "모든 사용자"
 *
 * GET  ?action=list&id_token=<Google ID token>[&callback=fn]  → { ok, count, items:[...], serverTime }
 *      토큰 없음·무효·만료·허용 이메일 아님 → { ok:false, error:"unauthorized" | "forbidden_email" } (시트 데이터 미노출)
 * POST (Content-Type: text/plain, 본문 JSON)
 *   { action: "add",    item: { id, code, ts, createdAt, title, price, image, link, toRegion, tip, fromRegion, source } }
 *                                                              (공개 — 구매자 요청 등록, 토큰 불필요)
 *   { action: "whoami", id_token }                               → { ok:true, email }
 *   { action: "list",   id_token }                               → { ok, count, items:[...], serverTime }
 *   { action: "status", id_token, id, status, reason? }   status ∈ waiting | asking | opened | closed
 *                                                reason(선택, 거절 사유) ∈ 무응답 | 거절 | 판매 완료 | 기타 | ""
 *   { action: "delete", id_token, id }
 *
 * v21: 새 요청(add 성공, 중복·오류 아님) 등록 직후 스크립트 속성 NOTIFY_TO 주소로 알림 메일 1통 발송(실패해도 등록은 그대로).
 *      시트 맨 끝 P열 reason(거절 사유) 추가 — 기존 15열 순서·데이터는 그대로.
 * v22~v23: (이력) 관리자 PIN 잠금·오답 시도 제한 — v28에서 PIN 인증을 완전히 제거했다.
 *      add의 item.ts가 now-10분보다 오래됐거나 now+1분보다 미래면 서버 시각(now)으로 강제해 레이트 리밋 우회를 막는다.
 * v28: 관리자 PIN 인증 제거 — list·whoami·status·delete는 Google Sign-In ID 토큰(id_token) 검증 + 허용 이메일 명단으로만 허용한다.
 *      GOOGLE_CLIENT_ID · ALLOWED_EMAILS · NOTIFY_TO 는 스크립트 속성(PropertiesService.getScriptProperties())에만 저장하고
 *      코드·시트·저장소에 하드코딩하지 않는다. PIN 파라미터는 더 이상 받지 않는다(약한 PIN 우회 경로 없음).
 *      id_token 검증: https://oauth2.googleapis.com/tokeninfo → HTTP 200 · aud === GOOGLE_CLIENT_ID · iss 허용 ·
 *      email_verified 참 · exp 미경과 · 이메일이 ALLOWED_EMAILS(소문자 콤마 목록)에 포함.
 *      허용되지 않은 이메일의 유효한 Google 토큰만 forbidden_email, 그 밖의 토큰 문제는 모두 unauthorized.
 * 안전장치: 필드 길이·형식 검증, 중복 id/코드는 덮어쓰지 않음, https URL만 저장,
 *           시트 수식 주입 방지(앞에 '), 행 수 상한(2000), 10분당 신규 80건 제한, LockService 직렬화.
 * 개인정보(전화번호·카톡 ID·실명)는 받지 않는다.
 */
var SPREADSHEET_ID = '1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s';
var HEADERS = ['id', 'code', 'createdAt', 'ts', 'status', 'title', 'price', 'image', 'link', 'toRegion', 'tip', 'fromRegion', 'source', 'updatedAt', 'deleted', 'reason'];
var REASONS = ['무응답', '거절', '판매 완료', '기타'];
var HELPER_URL = 'https://junghan1121.github.io/danggeun-buy-code/helper.html';
var STATUSES = ['waiting', 'asking', 'opened', 'closed'];
var MAX_ROWS = 2000;
var RATE_WINDOW_MS = 10 * 60 * 1000;
var RATE_MAX = 80;
/* v28: 아래 값들은 이 스크립트의 '프로젝트 설정 → 스크립트 속성'에만 저장한다. */
var NOTIFY_TO_PROP = 'NOTIFY_TO';
var GOOGLE_CLIENT_ID_PROP = 'GOOGLE_CLIENT_ID';
var ALLOWED_EMAILS_PROP = 'ALLOWED_EMAILS';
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

/* 허용 이메일 명단(스크립트 속성 ALLOWED_EMAILS, 콤마·공백·세미콜론 구분, 소문자로 정규화). */
function allowedEmails_() {
  var raw = scriptProp_(ALLOWED_EMAILS_PROP).toLowerCase();
  var out = [];
  var parts = raw.split(/[\s,;]+/);
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] && out.indexOf(parts[i]) < 0) out.push(parts[i]);
  }
  return out;
}

/* v28: 토큰 검증 실패를 실행 로그에만 짧게 남긴다(토큰·이메일 원문은 남기지 않음).
   응답에는 원인 코드(reason)만 붙인다 — 허용 명단·토큰 값은 담지 않는다. */
function tokenFail_(reason, detail) {
  try { console.error('google_token_check_failed: ' + reason + (detail ? ' · ' + String(detail).slice(0, 160) : '')); } catch (e) {}
  return { ok: false, error: 'unauthorized', reason: String(reason || '') };
}

/* v28: Google Sign-In ID 토큰 검증.
   - 토큰 문자열 형식·length·aud·iss·email_verified·exp 를 모두 통과해야 유효한 Google 토큰이다.
   - 유효한 Google 토큰이지만 이메일이 ALLOWED_EMAILS 에 없으면 forbidden_email,
     토큰이 없거나 무효·만료·다른 앱 대상이면 모두 unauthorized.
   - 허용 이메일 목록은 응답에 절대 담지 않는다.
   반환: { ok:true, email } | { ok:false, error:'unauthorized' } | { ok:false, error:'forbidden_email' } */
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
  var email = String(info.email || '').trim().toLowerCase();
  if (!email) return tokenFail_('email_missing');
  if (allowedEmails_().indexOf(email) < 0) {
    try { console.error('google_token_check_failed: email_not_in_allowlist'); } catch (e3) {}
    return { ok: false, error: 'forbidden_email' };
  }
  return { ok: true, email: email };
}

function sheet_() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sh = ss.getSheets()[0];
  if (sh.getLastRow() === 0 || String(sh.getRange(1, 1).getValue()) !== 'id') {
    if (sh.getMaxColumns() < HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), HEADERS.length - sh.getMaxColumns());
    }
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sh.setFrozenRows(1);
  } else {
    /* v21: 기존 15열(A~O) 시트는 순서를 건드리지 않고 맨 끝 P열에 reason 헤더만 보탠다. */
    if (sh.getMaxColumns() < HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), HEADERS.length - sh.getMaxColumns());
    }
    if (String(sh.getRange(1, HEADERS.length).getValue()) !== 'reason') {
      sh.getRange(1, HEADERS.length).setValue('reason');
    }
  }
  return sh;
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
  return d === 1 || d === true || String(d).toLowerCase() === 'true' || String(d).toUpperCase() === 'Y';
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

/* 시트 목록 응답 — 호출 전에 Google ID 토큰 검증을 마친 경로에서만 부른다. */
function listResponse_(cb) {
  var sh = sheet_();
  var rows = readRows_(sh);
  var items = [];
  for (var i = 0; i < rows.length; i++) {
    if (isDeleted_(rows[i])) continue;
    var it = rowToItem_(rows[i]);
    if (it.id) items.push(it);
  }
  items.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
  return json_({ ok: true, count: items.length, items: items, serverTime: Date.now() }, cb);
}

function doGet(e) {
  var cb = callback_(e);
  try {
    var p = (e && e.parameter) || {};
    var action = p.action || 'list';
    if (action !== 'list') return json_({ ok: false, error: 'unknown_action' }, cb);
    /* v28: GET 목록 조회도 Google ID 토큰 필수. 토큰이 없거나 무효면 시트를 읽지 않고 unauthorized. */
    var authGet = verifyGoogleIdToken_(p.id_token);
    if (!authGet.ok) return json_(authGet, cb);
    return listResponse_(cb);
  } catch (err) {
    return json_({ ok: false, error: 'server_error', message: String((err && err.message) || err) }, cb);
  }
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '';
    var body = raw ? JSON.parse(raw) : {};
    var action = String(body.action || '');

    /* v28: whoami는 로그인한 Google 계정을 돌려준다(보드 진입 전 서버 확인용). */
    if (action === 'whoami') {
      var authWho = verifyGoogleIdToken_(body.id_token);
      if (!authWho.ok) return json_(authWho);
      return json_({ ok: true, email: authWho.email });
    }
    /* v28: 목록 조회·관리 동작(status·delete)은 Google ID 토큰 검증을 통과해야만 시트를 읽거나 쓴다.
       PIN 파라미터는 받지 않는다(약한 PIN 우회 경로 없음). */
    if (action === 'list') {
      var authList = verifyGoogleIdToken_(body.id_token);
      if (!authList.ok) return json_(authList);
      return listResponse_('');
    }
    if (action === 'status' || action === 'delete') {
      var authAdmin = verifyGoogleIdToken_(body.id_token);
      if (!authAdmin.ok) return json_(authAdmin);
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
      if (action === 'status') return setStatus_(sh, rows, body, now);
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

  var live = 0;
  var recent = 0;
  var dupCode = false;
  for (var i = 0; i < rows.length; i++) {
    if (isDeleted_(rows[i])) continue;
    live++;
    if (plain_(rows[i][0]) === id) return json_({ ok: true, duplicate: true, id: id });
    if (String(rows[i][1]) === code) dupCode = true;
    if ((Number(rows[i][3]) || 0) > now - RATE_WINDOW_MS) recent++;
  }
  if (dupCode) return json_({ ok: false, error: 'duplicate_code' });
  if (live >= MAX_ROWS) return json_({ ok: false, error: 'full' });
  if (recent >= RATE_MAX) return json_({ ok: false, error: 'rate_limited' });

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
    ''
  ];
  sh.appendRow(row);
  notifyNew_(row);
  return json_({ ok: true, id: id, code: code });
}

function setStatus_(sh, rows, body, now) {
  var id = safeId_(body.id);
  var status = safeStatus_(body.status);
  if (!id || !status) return json_({ ok: false, error: 'invalid_item' });
  var hasReason = Object.prototype.hasOwnProperty.call(body, 'reason');
  if (hasReason && !isValidReason_(body.reason)) return json_({ ok: false, error: 'invalid_item' });
  var r = findRow_(rows, id);
  if (r < 0) return json_({ ok: false, error: 'not_found' });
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
    var tip = Number(row[10]) || 0;
    var tipText = tip > 0 ? '+' + String(tip).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원' : '없음';
    var subject = '[당근 바로구매] 새 요청 ' + code + ' · ' + (toRegion || '지역 미상') + ' · ' + title;
    subject = subject.replace(/\s+/g, ' ').slice(0, 150);
    var lines = [
      '새 바로구매 요청이 등록되었어요.',
      '',
      '구매코드: ' + code,
      '상품명: ' + title,
      '가격: ' + (price || '미입력'),
      '판매 지역: ' + (toRegion || '미입력'),
      '수고비: ' + tipText,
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
