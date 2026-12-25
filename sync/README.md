# 구글 시트 + Apps Script 동기화 (기기 간 요청 공유)

구매자 폰에서 올린 바로구매 요청을 **구글 시트**에 저장해, 대리인 폰의 보드(`helper.html`)에서도 보이게 하는 저장소입니다. 무료(카드 등록 없음)로 동작하고, 별도 서버·계정 키가 필요 없습니다.

- 스프레드시트: **당근 바로구매 요청** — https://docs.google.com/spreadsheets/d/1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s/edit
  - 시트 소유 계정은 프로젝트 운영 계정의 Google 계정입니다(시트 화면에서만 열립니다).
- Apps Script 프로젝트: **당근 바로구매 요청 — 시트 연동 API** — https://script.google.com/home/projects/1GcgLHEUOHIWw1e37_ZO7PzuX7oys9iij-kk7FxZVzCD9_yhCLBSn26tg/edit
  - 소스: 이 폴더의 `Code.gs` (시트에 바인딩된 컨테이너 스크립트, v28 · 배포 버전 10)
- 웹 앱 URL(`/exec`, 공개 주소 · 비밀 값 아님):
  - https://script.google.com/macros/s/AKfycbxf-d6zKl625cx7qF9EIk_QzhiKH-dgArkryLzqgVWYhJPiCdXCXwBadMf57n3l5g8o/exec
  - 배포 설정: 유형 **웹 앱** · 실행 계정 **나** · 액세스 권한 **모든 사용자**
- 프런트 설정 위치: `shared.js`의 `dgr_sync_config` (endpoint·sheetId·googleClientId·enabled·timeoutMs). 이 값만 바꾸면 다른 시트·웹앱으로 갈아탈 수 있습니다.

## 시트 구조 (`시트1`)

1행 헤더:

| A | B | C | D | E | F | G | H | I | J | K | L | M | N | O | P |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| id | code | createdAt | ts | status | title | price | image | link | toRegion | tip | fromRegion | source | updatedAt | deleted | reason |

- `status` ∈ `waiting`(대기) · `asking`(문의 중) · `opened`(열림 성공) · `closed`(거절·종료)
- `deleted` 가 `1`이면 삭제된 요청(대리인 보드 삭제 → 행을 지우지 않고 표시만). 목록·조회에서 빠집니다.
- `reason`(v21, P열) — 거절 사유: `무응답` · `거절` · `판매 완료` · `기타` 또는 빈 문자열. `code`가 시트에 처음 열릴 때 P1 헤더가 없으면 스크립트가 자동으로 `reason`을 채웁니다. `status`가 `closed`일 때만 저장되고 다른 상태로 바뀌면 비워집니다.
- `createdAt`은 시트가 날짜로 인식해 Date 셀이 되므로 서버가 `M/d HH:mm` 문자열로 되돌려 줍니다.
- `title` 등 문자열이 `= + - @`로 시작하면 시트 수식 주입을 막으려고 앞에 `'`를 붙여 저장하고 읽을 때 뗍니다.

## 인증 — Google 로그인 + 허용 이메일 명단 (v28)

- `add`(구매자 요청 등록)만 공개입니다. `whoami`·`list`·`status`·`delete`는 **Google Sign-In ID 토큰(`id_token`)** 이 필요합니다.
- 토큰 검증(`verifyGoogleIdToken_`): `https://oauth2.googleapis.com/tokeninfo?id_token=…` 호출 → HTTP 200, `aud === GOOGLE_CLIENT_ID`, `iss`가 `accounts.google.com`/`https://accounts.google.com`, `email_verified` 참, `exp`(초) 미경과, 이메일(소문자)이 `ALLOWED_EMAILS`에 포함. 모두 통과해야 허용합니다.
- 답: 토큰 없음·무효·만료·다른 앱 대상 → `{"ok":false,"error":"unauthorized"}`. 유효한 Google 토큰이지만 허용 명단에 없는 이메일만 `{"ok":false,"error":"forbidden_email"}`(허용 이메일 목록은 응답에 담지 않습니다).
- **PIN 인증은 v28에서 완전히 제거**했습니다. 예전 `pin` 파라미터를 보내도 `unauthorized`입니다(약한 PIN 우회 경로 없음).
- 설정 값은 모두 **Apps Script 프로젝트 설정 → 스크립트 속성**에만 둡니다(코드·HTML·저장소에 하드코딩 없음):
  - `GOOGLE_CLIENT_ID` — Google Cloud OAuth 2.0 **웹 클라이언트 ID**(공개 식별자). 승인된 JavaScript 원본: `https://junghan1121.github.io`. 클라이언트 보안 비밀번호는 쓰지 않습니다(GIS ID 토큰 흐름에는 필요 없음).
  - `ALLOWED_EMAILS` — 허용 이메일 목록(소문자, 콤마 구분). 예: `someone@gmail.com,other@gmail.com`. 비어 있으면 아무도 통과하지 못합니다(잠금 실패 = 안전).
  - `NOTIFY_TO` — 새 요청 알림 메일을 받을 주소. 비어 있으면 메일을 보내지 않습니다(등록은 그대로).
- **허용 이메일 추가·삭제 방법**
  1. Apps Script → 프로젝트 설정 → 스크립트 속성에서 `ALLOWED_EMAILS`에 이메일을 콤마로 추가하거나 지웁니다.
  2. Google Cloud 콘솔 → **Google 인증 플랫폼 → 대상(테스트 사용자)** 에도 그 이메일을 추가/삭제합니다. 앱이 `테스트 중` 상태인 동안에는 테스트 사용자만 Google 로그인 화면을 통과할 수 있습니다.
  3. 시트에 저장된 토큰·세션은 없으므로 위 변경이 다음 요청부터 바로 적용됩니다(허용 명단에서 빠진 이메일은 즉시 `forbidden_email`).
- 공개 `helper.html`/`shared.js`에는 **OAuth 웹 클라이언트 ID**(공개 식별자)만 들어 있습니다. 클라이언트 보안 비밀번호·허용 이메일·개인 메일 주소는 저장소에 넣지 않습니다.

## API

**POST** — `Content-Type: text/plain;charset=utf-8` + 본문 JSON (preflight를 피하려고 text/plain 사용)

```json
{ "action": "whoami", "id_token": "<Google ID token>" }
→ { "ok": true, "email": "user@example.com" }   (허용 이메일만 · 실패 시 unauthorized / forbidden_email)

{ "action": "list", "id_token": "<Google ID token>" }
→ { "ok": true, "count": 1, "items": [ { "id": "req_…", "code": "4827", "createdAt": "12/24 18:50", "ts": 1798105600000, "status": "waiting", "title": "…", "price": "25,000원", "image": "", "link": "https://…", "toRegion": "전북특별자치도 군산시 나운동", "tip": 3000, "fromRegion": "", "source": "buyer", "updatedAt": 1798105590538, "reason": "" } ], "serverTime": 1798105581743 }

{ "action": "add",    "item": { "id": "req_…", "code": "4827", "ts": 1798105600000, "createdAt": "12/24 18:50", "title": "…", "price": "25,000원", "image": "", "link": "https://…", "toRegion": "…", "tip": 3000, "fromRegion": "", "source": "buyer" } }
{ "action": "status", "id_token": "<Google ID token>", "id": "req_…", "status": "closed", "reason": "무응답" }
{ "action": "delete", "id_token": "<Google ID token>", "id": "req_…" }
```

**GET** `?action=list&id_token=…[&callback=fn]` (예전 호출 호환·JSONP 폴백 — `id_token` 없으면 `unauthorized`)

- `callback=함수명`을 붙이면 JSONP(`fn({...});`)로도 응답합니다. (CORS가 막히는 환경용 예비 경로)
- 응답 헤더에 `Access-Control-Allow-Origin: *` 가 붙어 GitHub Pages에서 바로 `fetch` 가능합니다.

- `status` 요청의 `reason`은 선택 필드입니다. `무응답` · `거절` · `판매 완료` · `기타` 또는 `""`(해제)만 허용하고, 그 밖의 값은 `invalid_item`으로 거절합니다. `reason`을 생략하면 `closed`일 때 기존 값을 유지합니다.
- 목록 응답의 각 item에는 `reason`(없으면 `""`)이 함께 옵니다.

응답: `{"ok":true,…}` / `{"ok":false,"error":"unauthorized|forbidden_email|invalid_item|duplicate_code|not_found|full|rate_limited|busy|unknown_action|server_error"}` / `{"ok":true,"duplicate":true}` (이미 같은 id가 있으면 덮어쓰지 않음)

## 새 요청 이메일 알림 (v21)

`action:"add"`가 **새 요청으로 성공**한 직후(중복 `duplicate:true`·각종 오류 시에는 보내지 않음) 스크립트 속성 `NOTIFY_TO` 주소로 알림 메일 1통을 보냅니다.

- 제목: `[당근 바로구매] 새 요청 {code} · {toRegion} · {title}`
- 본문: 구매코드 · 상품명 · 가격 · 판매 지역 · 수고비 · 요청 시각 · 당근 링크 · 대리인 보드 링크(`https://junghan1121.github.io/danggeun-buy-code/helper.html`)
- `try { MailApp.sendEmail(...) } catch (e) {}`로 감싸 메일 권한·일일 쿼터 실패가 **요청 등록을 막지 않습니다**.
- `MailApp`·`UrlFetchApp` 사용 권한 때문에 스크립트를 새 버전으로 배포할 때 운영 계정으로 OAuth 재승인이 한 번 필요합니다. 무료 개인 계정 메일 쿼터는 하루 약 100통입니다.

## 안전장치 (Code.gs)

- 필드 길이·형식 검증: `id` `^[A-Za-z0-9_-]{4,48}$`, `code` `^[A-Za-z0-9]{2,12}$`, 상태 화이트리스트, `tip` 0~100000, `title` 120자·`toRegion` 60자·URL 500자 제한, URL·이미지는 `https://`만.
- 중복: 같은 `id` 재전송은 `duplicate:true`로 무시(덮어쓰지 않음), 같은 `code`의 다른 요청은 `duplicate_code`로 거절.
- 남용: 살아 있는 행 2,000개 상한, 10분당 신규 80건 제한, `LockService`로 쓰기 직렬화. `add`의 `item.ts`가 `now - 10분`보다 오래됐거나 `now + 1분`보다 미래면 서버 시각으로 강제.
- 개인정보(전화번호·카톡 ID·실명)는 받지 않는 현재 설계 그대로. 저장되는 것은 상품·지역·수수료 정보뿐입니다.
- 공개 엔드포인트이므로 누구나 `add`로 요청을 등록할 수 있습니다(목록 조회·상태 변경·삭제는 v28 Google 로그인 허용 명단 필요). 민감 정보를 넣지 말고, 이상 요청이 보이면 시트에서 해당 행의 `deleted`를 `1`로 바꾸면 목록에서 사라집니다.

## 프런트 동작 (`shared.js` · `index.html` · `helper.html`)

- 구매자: `바로구매 요청하기` → 로컬 저장(`dgr_item_<id>`) 후 `Dgr.pushAdd()`가 시트로 POST. 실패해도 로컬 발급·안내는 그대로 동작하고, `pendingSync`로 남아 다음 방문 때 `flushPending()`이 다시 보냅니다. 구매자 페이지는 `action:"list"`를 부르지 않습니다.
- **v23 중복 코드 자동 재발급**: `add`가 `duplicate_code`를 돌려받으면 기존·실패 코드를 뺀 다른 4자리 코드(`1000~9999`)로 **최대 3회** 자동 재발급·재전송하고, 성공하면 발급 배너(코드·1/2/3단계)·멘트·`localStorage` 항목을 새 코드로 갱신하며 `코드 중복으로 새 코드로 발급되었어요` 토스트를 띄웁니다. 3회 재발급까지 모두 겹치면 `pendingSync=false`로 멈추고 `코드가 계속 겹쳐 시트에 등록하지 못했어요. 잠시 후 다시 요청해 주세요.` 안내를 표시합니다(영구 재시도 없음).
- 대리인(v28): Google Identity Services(`https://accounts.google.com/gsi/client`)의 `Google 계정으로 로그인` 버튼으로 로그인하고, 받은 ID 토큰을 `whoami` → `list`로 서버 확인한 뒤에만 보드를 엽니다. 확인 전에는 요청 카드·시트 데이터를 그리지 않습니다. ID 토큰은 `sessionStorage`(`dgr_google_id_token`)에만 보관하며(탭을 닫으면 사라짐) 만료되면 `로그인이 만료됐어요. 다시 로그인해 주세요.` 안내와 함께 잠금 화면으로 돌아갑니다. `forbidden_email`이면 `접근 권한이 없는 계정입니다. 관리자에게 이메일 등록을 요청해 주세요.` + `다른 계정으로 로그인` 버튼, 헤더의 계정 버튼(`로컬파트 · 로그아웃`)으로 로그아웃합니다.
  - 다른 기기에서 온 항목은 `fromSync: true`로 저장되어 카드에 **`다른 기기`** 배지가 붙습니다.
  - 상태 변경·삭제는 로컬에 먼저 반영하고 `pushStatus()`·`pushDelete()`가 `id_token`과 함께 시트에도 반영합니다.
  - 시트에 연결하지 못하면 `시트에 연결하지 못했어요 · 이 기기 저장만 보여요` 안내와 함께 로컬 데이터만으로 동작합니다.
- 구매자 페이지의 `내 요청`은 이 기기에서 올린 요청만 보여 줍니다(다른 기기/다른 사람 요청의 코드가 새어 보이지 않게 `fromSync` 항목 제외).

## 수정·재배포 방법

1. Apps Script 편집기에서 `Code.gs`를 고치고 **Ctrl+S**(저장).
2. **배포 → 배포 관리 → 연필(수정) → 버전: `새 버전` → 배포**. (같은 배포이므로 `/exec` URL은 그대로)
3. `shared.js`의 `dgr_sync_config.endpoint`를 바꾸면 새 배포 URL로 바로 전환됩니다.
4. 프런트(`shared.js`·`index.html`·`helper.html`)를 고치면 두 HTML의 `shared.js?v=…` 캐시버스터도 함께 올립니다.

## 한계 / 주의

- 익명 공개 쓰기(`add`)입니다. 스크립트 검증·상한·Google 로그인 허용 명단(v28: list·status·delete·whoami)으로 보호하지만 구매자 등록에는 계정 인증이 없습니다.
- Apps Script 무료 계정 쿼터: 스크립트 실행 시간 90분/일, 트리거 20개/일, `MailApp` 메일 약 100통/일, `UrlFetchApp` 호출 약 2만 회/일. 요청 수십~수백 건 규모의 테스트용에는 충분합니다.
- Apps Script 응답은 평균 0.5~2초 걸립니다(첫 요청은 더 느릴 수 있음 · 토큰 검증 1회 호출 포함). 그래서 구매자 화면은 시트 응답을 기다리지 않고 로컬 발급을 먼저 합니다.
- 코드 4자리(`1000~9999`)는 무작위 발급 후 서버가 중복 코드를 거절합니다. v23부터 `duplicate_code`면 구매자 화면이 다른 코드로 최대 3회 자동 재발급해 다시 보내고, 그래도 겹치면 자동 재시도를 멈추고 수동 재시도 안내를 보여 줍니다.
- 시트를 직접 손볼 때는 `시트1`의 헤더 행을 지우거나 열 순서를 바꾸지 마세요. `Code.gs`의 `HEADERS`와 순서가 같아야 합니다.
- Google OAuth 앱이 `테스트 중`이면 테스트 사용자(최대 100명)만 로그인할 수 있습니다. 외부 사용자를 늘리려면 Google Cloud 콘솔의 대상/브랜딩 설정과 게시(검증) 절차가 필요합니다.
