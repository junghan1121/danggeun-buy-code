/**
 * 당근 바로구매 요청 보드 — 구글 시트 저장소 웹앱 (Google Apps Script, 컨테이너 바인딩)
 *
 * 스프레드시트: https://docs.google.com/spreadsheets/d/1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s/edit
 * 배포: 웹 앱 · 실행 계정 "나" · 액세스 권한 "모든 사용자"
 *
 * GET  ?action=list&pin=<ADMIN_PIN>[&callback=fn]  → { ok, count, items:[...], serverTime }
 *      PIN 없음·불일치 → { ok:false, error:"unauthorized" } (시트 데이터 미노출)
 * POST (Content-Type: text/plain, 본문 JSON)
 *   { action: "add",    item: { id, code, ts, createdAt, title, price, image, link, toRegion, tip, fromRegion, source } }
 *                                                              (공개 — 구매자 요청 등록, PIN 불필요)
 *   { action: "list",   pin }                                  → { ok, count, items:[...], serverTime }
 *   { action: "status", pin, id, status, reason? }   status ∈ waiting | asking | opened | closed
 *                                                reason(선택, 거절 사유) ∈ 무응답 | 거절 | 판매 완료 | 기타 | ""
 *   { action: "delete", pin, id }
 *
 * v21: 새 요청(add 성공, 중복·오류 아님) 등록 직후 faction.ami@gmail.com으로 알림 메일 1통 발송(실패해도 등록은 그대로).
 *      시트 맨 끝 P열 reason(거절 사유) 추가 — 기존 15열 순서·데이터는 그대로.
 * v22: 관리자 PIN 잠금. ADMIN_PIN은 스크립트 속성(PropertiesService.getScriptProperties())의 ADMIN_PIN 키에만 저장하고
 *      코드·시트·저장소에 하드코딩하지 않는다. add(구매자 등록)만 공개, list·status·delete는 PIN 검증 필수.
 *      PIN은 응답·로그에 남기지 않는다(POST 본문으로 받고, GET ?pin= 도 같은 검증으로 보호).
 * v23: PIN 오답 시도 제한 — CacheService에 pin_fail_count / pin_lock_until을 두고, 연속 5회 오답이면 5분간 잠근다
 *      ({ ok:false, error:"too_many_attempts", retryAfterSec }). 잠금 중에는 올바른 PIN이어도 차단하고,
 *      성공 시 실패 카운터를 즉시 초기화한다. GET 목록(JSONP 포함)도 같은 pinAuth_ 검증을 탄다.
 *      add의 item.ts가 now-10분보다 오래됐거나 now+1분보다 미래면 서버 시각(now)으로 강제해 레이트 리밋 우회를 막는다.
 * 안전장치: 필드 길이·형식 검증, 중복 id/코드는 덮어쓰지 않음, https URL만 저장,
 *           시트 수식 주입 방지(앞에 '), 행 수 상한(2000), 10분당 신규 80건 제한, LockService 직렬화,
 *           관리자 PIN 상수 시간 비교(길이 + 모든 문자 OR 누적).
 * 개인정보(전화번호·카톡 ID·실명)는 받지 않는다.
 */
var SPREADSHEET_ID = '1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s';
var HEADERS = ['id', 'code', 'createdAt', 'ts', 'status', 'title', 'price', 'image', 'link', 'toRegion', 'tip', 'fromRegion', 'source', 'updatedAt', 'deleted', 'reason'];
var REASONS = ['무응답', '거절', '판매 완료', '기타'];
var NOTIFY_TO = 'faction.ami@gmail.com';
var HELPER_URL = 'https://junghan1121.github.io/danggeun-buy-code/helper.html';
var STATUSES = ['waiting', 'asking', 'opened', 'closed'];
var MAX_ROWS = 2000;
var RATE_WINDOW_MS = 10 * 60 * 1000;
var RATE_MAX = 80;
/* v22: 관리자 PIN은 이 스크립트의 '프로젝트 설정 → 스크립트 속성'에 ADMIN_PIN 키로만 저장한다. */
var ADMIN_PIN_PROP = 'ADMIN_PIN';
/* v23: PIN 오답 시도 제한 (CacheService 스크립트 캐시 — 모든 요청·배포 버전이 공유) */
var PIN_MAX_FAILS = 5;
var PIN_LOCK_MS = 5 * 60 * 1000;
var PIN_FAIL_TTL_SEC = 10 * 60;
var PIN_CACHE_FAIL_KEY = 'pin_fail_count';
var PIN_CACHE_LOCK_KEY = 'pin_lock_until';

/* 스크립트 속성에서 관리자 PIN 읽기 — 비어 있으면 '' (이때는 모든 관리자 요청을 거부한다). */
function expectedPin_() {
  try {
    var v = PropertiesService.getScriptProperties().getProperty(ADMIN_PIN_PROP);
    return v == null ? '' : String(v).trim();
  } catch (e) {
    return '';
  }
}

/* 상수 시간 비교 — 길이 차이와 모든 문자 차이를 OR로 누적해 중간에 빠져나오지 않는다.
   (XOR로 누적하면 서로 다른 두 자리의 차이가 상쇄될 수 있어 OR를 쓴다.) */
function safeEqual_(a, b) {
  var x = String(a == null ? '' : a);
  var y = String(b == null ? '' : b);
  var diff = x.length ^ y.length;
  var n = Math.max(x.length, y.length);
  for (var i = 0; i < n; i++) {
    var cx = i < x.length ? x.charCodeAt(i) : 0;
    var cy = i < y.length ? y.charCodeAt(i) : 0;
    diff |= (cx ^ cy);
  }
  return diff === 0;
}

/* 관리자 PIN 검증 — ADMIN_PIN이 비어 있으면 누구도 통과하지 못한다. */
function pinOk_(pin) {
  var expected = expectedPin_();
  if (!expected) return false;
  if (typeof pin !== 'string' && typeof pin !== 'number') return false;
  var given = String(pin).replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  if (!given || given.length > 32) return false;
  return safeEqual_(given, expected);
}

/* v23: PIN 검증 + 오답 시도 제한.
   - 잠금 중(pin_lock_until > now)이면 올바른 PIN이어도 { ok:false, error:'too_many_attempts', retryAfterSec }로 차단.
   - 연속 PIN_MAX_FAILS(5)회 오답이면 5분 잠금을 걸고 too_many_attempts를 돌려준다.
   - 성공하면 실패 카운터·잠금을 즉시 지운다. 실패 카운터는 마지막 오답 후 10분이 지나면 스스로 사라진다.
   반환: { ok:true } | { ok:false, error:'unauthorized' } | { ok:false, error:'too_many_attempts', retryAfterSec } */
function pinAuth_(pin) {
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  var now = Date.now();
  if (cache) {
    var until = 0;
    try { until = Number(cache.get(PIN_CACHE_LOCK_KEY)) || 0; } catch (e2) { until = 0; }
    if (until > now) {
      return { ok: false, error: 'too_many_attempts', retryAfterSec: Math.max(1, Math.ceil((until - now) / 1000)) };
    }
  }
  if (pinOk_(pin)) {
    if (cache) {
      try { cache.remove(PIN_CACHE_FAIL_KEY); cache.remove(PIN_CACHE_LOCK_KEY); } catch (e3) {}
    }
    return { ok: true };
  }
  var fails = 0;
  if (cache) {
    try { fails = Number(cache.get(PIN_CACHE_FAIL_KEY)) || 0; } catch (e4) { fails = 0; }
  }
  fails += 1;
  if (fails >= PIN_MAX_FAILS) {
    if (cache) {
      try {
        cache.put(PIN_CACHE_LOCK_KEY, String(now + PIN_LOCK_MS), Math.ceil(PIN_LOCK_MS / 1000));
        cache.remove(PIN_CACHE_FAIL_KEY);
      } catch (e5) {}
    }
    return { ok: false, error: 'too_many_attempts', retryAfterSec: Math.ceil(PIN_LOCK_MS / 1000) };
  }
  if (cache) {
    try { cache.put(PIN_CACHE_FAIL_KEY, String(fails), PIN_FAIL_TTL_SEC); } catch (e6) {}
  }
  return { ok: false, error: 'unauthorized' };
}

/* 수동 초기화용 — 편집기에서 한 번 실행하면 PIN 실패 카운터와 5분 잠금을 즉시 지운다. */
function clearPinLock() {
  var cache = CacheService.getScriptCache();
  cache.remove(PIN_CACHE_FAIL_KEY);
  cache.remove(PIN_CACHE_LOCK_KEY);
  return 'pin_lock_cleared';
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

/* 시트 목록 응답 — 호출 전에 PIN 검증을 마친 경로에서만 부른다. */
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
    /* v22: GET 목록 조회도 PIN 필수. PIN이 없거나 틀리면 시트를 읽지 않고 unauthorized.
       v23: POST 경로와 같은 pinAuth_ 검증(오답 시도 제한)을 탄다. */
    var authGet = pinAuth_(p.pin);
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

    /* v22: 목록 조회는 POST 본문의 pin으로 받는다 — PIN이 URL·쿼리 로그에 남지 않는다.
       v23: pinAuth_로 오답 시도 제한 — 잠금 중에는 올바른 PIN도 too_many_attempts. */
    if (action === 'list') {
      var authList = pinAuth_(body.pin);
      if (!authList.ok) return json_(authList);
      return listResponse_('');
    }
    /* v22: 관리자 동작(status·delete)은 PIN 검증을 통과해야만 잠금을 잡고 시트를 읽는다. */
    if (action === 'status' || action === 'delete') {
      var authAdmin = pinAuth_(body.pin);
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
    MailApp.sendEmail({ to: NOTIFY_TO, subject: subject, body: lines.join('\n') });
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

/* 수동 확인용 — 편집기에서 한 번 실행하면 메일 권한 승인과 발송을 바로 점검할 수 있다. */
function testNotifyMail() {
  MailApp.sendEmail({
    to: NOTIFY_TO,
    subject: '[당근 바로구매] 알림 메일 테스트',
    body: '새 요청 알림 메일 테스트입니다.\n\n대리인 보드: ' + HELPER_URL
  });
}
