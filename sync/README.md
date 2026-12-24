# 구글 시트 + Apps Script 동기화 (기기 간 요청 공유)

구매자 폰에서 올린 바로구매 요청을 **구글 시트**에 저장해, 대리인 폰의 보드(`helper.html`)에서도 보이게 하는 저장소입니다. 무료(카드 등록 없음)로 동작하고, 별도 서버·계정 키가 필요 없습니다.

- 스프레드시트: **당근 바로구매 요청** — https://docs.google.com/spreadsheets/d/1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s/edit
  - 소유 계정: `faction.ami@gmail.com` (Google Workspace 연결 계정과 동일. 이 화면에서만 열립니다 — 나에게만 공개)
- Apps Script 프로젝트: **당근 바로구매 요청 — 시트 연동 API** — https://script.google.com/home/projects/1GcgLHEUOHIWw1e37_ZO7PzuX7oys9iij-kk7FxZVzCD9_yhCLBSn26tg/edit
  - 소스: 이 폴더의 `Code.gs` (시트에 바인딩된 컨테이너 스크립트, 버전 6 · v23)
- 웹 앱 URL(`/exec`, 공개 주소 · 비밀 값 아님):
  - https://script.google.com/macros/s/AKfycbxf-d6zKl625cx7qF9EIk_QzhiKH-dgArkryLzqgVWYhJPiCdXCXwBadMf57n3l5g8o/exec
  - 배포 설정: 유형 **웹 앱** · 실행 계정 **나(faction.ami@gmail.com)** · 액세스 권한 **모든 사용자**
- 프런트 설정 위치: `shared.js`의 `dgr_sync_config` (endpoint·sheetId·enabled·timeoutMs). 이 값만 바꾸면 다른 시트·웹앱으로 갈아탈 수 있습니다.

## 시트 구조 (`시트1`)

1행 헤더:

| A | B | C | D | E | F | G | H | I | J | K | L | M | N | O | P |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| id | code | createdAt | ts | status | title | price | image | link | toRegion | tip | fromRegion | source | updatedAt | deleted | reason |

- `status` ∈ `waiting`(대기) · `asking`(문의 중) · `opened`(열림 성공) · `closed`(거절·종료)
- `deleted` 가 `1`이면 삭제된 요청(대리인 보드 삭제 → 행을 지우지 않고 표시만). 목록·조회에서 빠집니다.
- `reason`(v21, P열) — 거절 사유: `무응답` · `거절` · `판매 완료` · `기타` 또는 빈 문자열. 기존 15열(A~O) 순서·데이터는 그대로 두고 맨 끝에만 붙였으며, `code`가 시트에 처음 열릴 때 P1 헤더가 없으면 스크립트가 자동으로 `reason`을 채웁니다. `status`가 `closed`일 때만 저장되고 다른 상태로 바뀌면 비워집니다.
- `createdAt`은 시트가 날짜로 인식해 Date 셀이 되므로 서버가 `M/d HH:mm` 문자열로 되돌려 줍니다.
- `title` 등 문자열이 `= + - @`로 시작하면 시트 수식 주입을 막으려고 앞에 `'`를 붙여 저장하고 읽을 때 뗍니다.

## API

> **v22 관리자 PIN 잠금**: `add`(구매자 요청 등록)만 공개이고, `list`·`status`·`delete`는 스크립트 속성 `ADMIN_PIN` 값과 일치하는 `pin`이 있어야 합니다. PIN이 없거나 틀리면 시트를 읽지도 쓰지도 않고 `{"ok":false,"error":"unauthorized"}`를 돌려줍니다.
>
> **v23 PIN 시도 제한**: 연속 5회 오답이면 5분 잠금 — `{"ok":false,"error":"too_many_attempts","retryAfterSec":300}`. 잠금 중에는 올바른 PIN도 차단하고, 성공하면 실패 카운터를 즉시 초기화합니다. GET 목록(JSONP 포함)도 같은 검증을 탑니다.

**POST — 목록 조회 (v22 주 경로, PIN이 URL에 남지 않음)**

```json
{ "action": "list", "pin": "••••" }
```

응답은 아래 GET 목록 응답과 같습니다.

**GET** `?action=list&pin=••••[&callback=fn]` (예전 호출 호환·폴백 — `pin` 없으면 `unauthorized`)

```json
{ "ok": true, "count": 1, "items": [ { "id": "req_…", "code": "4827", "createdAt": "12/24 18:50", "ts": 1798105600000, "status": "waiting", "title": "…", "price": "25,000원", "image": "", "link": "https://…", "toRegion": "전북특별자치도 군산시 나운동", "tip": 3000, "fromRegion": "", "source": "buyer", "updatedAt": 1798105590538 } ], "serverTime": 1798105581743 }
```

- `callback=함수명`을 붙이면 JSONP(`fn({...});`)로도 응답합니다. (CORS가 막히는 환경용 예비 경로)
- 응답 헤더에 `Access-Control-Allow-Origin: *` 가 붙어 GitHub Pages에서 바로 `fetch` 가능합니다.

**POST** — `Content-Type: text/plain;charset=utf-8` + 본문 JSON (preflight를 피하려고 text/plain 사용)

```json
{ "action": "add",    "item": { "id": "req_…", "code": "4827", "ts": 1798105600000, "createdAt": "12/24 18:50", "title": "…", "price": "25,000원", "image": "", "link": "https://…", "toRegion": "…", "tip": 3000, "fromRegion": "", "source": "buyer" } }
{ "action": "status", "pin": "••••", "id": "req_…", "status": "closed", "reason": "무응답" }
{ "action": "delete", "pin": "••••", "id": "req_…" }
```

- `status`·`delete`는 `pin`이 필요합니다. `pin`을 뺀 요청은 `unauthorized`로 거절되고 시트는 바뀌지 않습니다.
- `status` 요청의 `reason`은 선택 필드입니다. `무응답` · `거절` · `판매 완료` · `기타` 또는 `""`(해제)만 허용하고, 그 밖의 값은 `invalid_item`으로 거절합니다. `reason`을 생략하면 `closed`일 때 기존 값을 유지합니다.
- 목록 응답의 각 item에는 `reason`(없으면 `""`)이 함께 옵니다.

응답: `{"ok":true,…}` / `{"ok":false,"error":"unauthorized|too_many_attempts|invalid_item|duplicate_code|not_found|full|rate_limited|busy|unknown_action|server_error"}` / `{"ok":true,"duplicate":true}` (이미 같은 id가 있으면 덮어쓰지 않음)

## 관리자 PIN 잠금 (v22)

- PIN 값은 **이 프로젝트의 스크립트 속성(프로젝트 설정 → 스크립트 속성) `ADMIN_PIN`** 에만 저장합니다. `Code.gs`·`shared.js`·`index.html`·`helper.html`·시트 어디에도 하드코딩하지 않습니다.
- `ADMIN_PIN`이 비어 있으면 `list`·`status`·`delete`는 모두 `unauthorized`입니다(잠금 실패 = 안전).
- 비교는 길이와 모든 문자를 끝까지 훑는 OR 누적 상수 시간 비교(`safeEqual_`)입니다.
- `add`(구매자 요청 등록)는 PIN 없이 공개 유지 — 이메일 알림·중복 방지·상한·레이트 리밋도 그대로입니다.
- 구매자 페이지(`index.html`)는 더 이상 `action:"list"`를 부르지 않습니다. `내 요청`은 이 기기 `localStorage`에 있는 요청만 표시합니다.
- 대리인 보드(`helper.html`)는 저장된 PIN이 없으면 **관리자 PIN 잠금 화면**(`🔒 대리인 보드` / `관리자 PIN을 입력해 주세요.` / `잠금 해제` / `이 기기에서 기억`)을 먼저 보여 주고, 해제 전에는 요청 카드·시트 데이터를 그리지 않습니다. 헤더의 `잠금` 버튼은 저장된 PIN을 지우고 잠금 화면으로 돌아갑니다. `이 기기에서 기억`을 켜면 `localStorage`(`dgr_admin_pin`), 끄면 `sessionStorage`(`dgr_admin_pin_session`)에 보관합니다. 시트가 `unauthorized`를 주면 저장된 PIN을 비우고 자동으로 잠금 화면으로 돌아갑니다.
- PIN은 페이지 주소·DOM·로그·스크린샷에 남기지 않습니다(`<input type="password">`, POST 본문 전송).

### PIN 오답 시도 제한 · ts 보정 (v23)

- `CacheService.getScriptCache()`에 `pin_fail_count`(실패 횟수, TTL 10분)와 `pin_lock_until`(잠금 만료 epoch ms, TTL 5분)을 둡니다. 스크립트 캐시라 모든 요청·배포 버전이 공유합니다.
- 연속 **5회** 오답(1~4회째 `unauthorized`, 5회째부터 잠금)이면 **5분 잠금**을 걸고 `{"ok":false,"error":"too_many_attempts","retryAfterSec":300}`를 돌려줍니다. 잠금 중에는 **올바른 PIN이어도** `too_many_attempts`로 차단합니다. 잠금이 끝나면 새로 5회 기회가 생깁니다(실패 카운터 초기화).
- 올바른 PIN으로 통과하면 실패 카운터·잠금을 즉시 지웁니다.
- `doPost`의 `list`·`status`·`delete`와 `doGet ?action=list&pin=`(JSONP 포함) 모두 같은 `pinAuth_()` 검증을 탑니다.
- 테스트·수동 초기화용 `clearPinLock()` 함수 — Apps Script 편집기에서 실행하면 실패 카운터와 잠금을 즉시 지웁니다.
- `add`의 `item.ts`가 `now - 10분`보다 오래됐거나 `now + 1분`보다 미래면 서버 시각(`now`)으로 강제합니다(오래된 ts로 10분당 80건 레이트 리밋을 우회하지 못하게).
- 대리인 보드(`helper.html`)는 저장된 PIN이 있어도 서버 확인(`ok:true`)이 끝나기 전에는 보드를 열지 않습니다 — 확인 중에는 잠금 화면에 `확인 중…`만 표시하고, `unauthorized`면 저장 PIN 삭제 + 잠금 화면 유지, `too_many_attempts`면 `시도 횟수를 초과했어요. 잠시 후 다시 입력해 주세요.` 안내, 네트워크·서버 장애로 확인 자체를 못 한 경우에만 이 기기 저장분만 보여 줍니다.

## 새 요청 이메일 알림 (v21)

`action:"add"`가 **새 요청으로 성공**한 직후(중복 `duplicate:true`·각종 오류 시에는 보내지 않음) `faction.ami@gmail.com`으로 알림 메일 1통을 보냅니다.

- 제목: `[당근 바로구매] 새 요청 {code} · {toRegion} · {title}`
- 본문: 구매코드 · 상품명 · 가격 · 판매 지역 · 수고비 · 요청 시각 · 당근 링크 · 대리인 보드 링크(`https://junghan1121.github.io/danggeun-buy-code/helper.html`)
- `try { MailApp.sendEmail(...) } catch (e) {}`로 감싸 메일 권한·일일 쿼터 실패가 **요청 등록을 막지 않습니다**.
- `MailApp` 사용 권한 때문에 스크립트를 새 버전으로 배포할 때 `faction.ami@gmail.com` 계정으로 OAuth 재승인이 한 번 필요합니다. 무료 개인 계정 메일 쿼터는 하루 약 100통입니다.

## 안전장치 (Code.gs)

- 필드 길이·형식 검증: `id` `^[A-Za-z0-9_-]{4,48}$`, `code` `^[A-Za-z0-9]{2,12}$`, 상태 화이트리스트, `tip` 0~100000, `title` 120자·`toRegion` 60자·URL 500자 제한, URL·이미지는 `https://`만.
- 중복: 같은 `id` 재전송은 `duplicate:true`로 무시(덮어쓰지 않음), 같은 `code`의 다른 요청은 `duplicate_code`로 거절.
- 남용: 살아 있는 행 2,000개 상한, 10분당 신규 80건 제한, `LockService`로 쓰기 직렬화.
- 개인정보(전화번호·카톡 ID·실명)는 받지 않는 현재 설계 그대로. 저장되는 것은 상품·지역·수수료 정보뿐입니다.
- 공개 엔드포인트이므로 누구나 `add`로 요청을 등록할 수 있습니다(목록 조회·상태 변경·삭제는 v22 관리자 PIN 필요). 민감 정보를 넣지 말고, 이상 요청이 보이면 시트에서 해당 행의 `deleted`를 `1`로 바꾸면 목록에서 사라집니다.

## 프런트 동작 (`shared.js` · `index.html` · `helper.html`)

- 구매자: `바로구매 요청하기` → 로컬 저장(`dgr_item_<id>`) 후 `Dgr.pushAdd()`가 시트로 POST. 실패해도 로컬 발급·안내는 그대로 동작하고, `pendingSync`로 남아 다음 방문 때 `flushPending()`이 다시 보냅니다. (v22: 구매자 페이지는 `action:"list"`를 부르지 않습니다.)
- **v23 중복 코드 자동 재발급**: `add`가 `duplicate_code`를 돌려받으면 기존·실패 코드를 뺀 다른 4자리 코드(`1000~9999`)로 **최대 3회** 자동 재발급·재전송하고, 성공하면 발급 배너(코드·1/2/3단계)·멘트·`localStorage` 항목을 새 코드로 갱신하며 `코드 중복으로 새 코드로 발급되었어요` 토스트를 띄웁니다. 3회 재발급까지 모두 겹치면 `pendingSync=false`로 멈추고 `코드가 계속 겹쳐 시트에 등록하지 못했어요. 잠시 후 다시 요청해 주세요.` 안내를 표시합니다(영구 재시도 없음).
- 대리인: 관리자 PIN을 입력해 잠금을 해제한 뒤 페이지를 열거나 `새로고침` 버튼·화면 복귀 시 `Dgr.syncPull()`이 `{action:"list", pin}` POST로 시트 목록을 받아 `localStorage`와 합칩니다.
  - 다른 기기에서 온 항목은 `fromSync: true`로 저장되어 카드에 **`다른 기기`** 배지가 붙습니다.
  - 상태 변경·삭제는 로컬에 먼저 반영하고 `pushStatus()`·`pushDelete()`가 `pin`과 함께 시트에도 반영합니다.
  - 시트에 연결하지 못하면 "시트에 연결하지 못했어요 · 이 기기 저장만 보여요" 안내와 함께 로컬 데이터만으로 동작합니다.
- 구매자 페이지의 `내 요청`은 이 기기에서 올린 요청만 보여 줍니다(다른 기기/다른 사람 요청의 코드가 새어 보이지 않게 `fromSync` 항목 제외). v22부터 구매자 페이지는 시트 목록을 받지 않으므로 상태는 이 기기 저장 기준으로 표시됩니다.

## 수정·재배포 방법

1. Apps Script 편집기에서 `Code.gs`를 고치고 **Ctrl+S**(저장).
2. **배포 → 배포 관리 → 연필(수정) → 버전: `새 버전` → 배포**. (같은 배포이므로 `/exec` URL은 그대로)
3. `shared.js`의 `dgr_sync_config.endpoint`를 바꾸면 새 배포 URL로 바로 전환됩니다.
4. 프런트(`shared.js`·`index.html`·`helper.html`)를 고치면 두 HTML의 `shared.js?v=…` 캐시버스터도 함께 올립니다.

## 한계 / 주의

- 익명 공개 쓰기(`add`)입니다. 스크립트 검증·상한·관리자 PIN(v22: list·status·delete)으로 보호하지만 계정 인증은 없습니다.
- Apps Script 무료 계정 쿼터: 스크립트 실행 시간 90분/일, 트리거 20개/일, `MailApp` 메일 약 100통/일. 요청 수십~수백 건 규모의 테스트용에는 충분합니다.
- Apps Script 응답은 평균 0.5~2초 걸립니다(첫 요청은 더 느릴 수 있음). 그래서 구매자 화면은 시트 응답을 기다리지 않고 로컬 발급을 먼저 합니다.
- 코드 4자리(`1000~9999`)는 무작위 발급 후 서버가 중복 코드를 거절합니다. v23부터 `duplicate_code`면 구매자 화면이 다른 코드로 최대 3회 자동 재발급해 다시 보내고, 그래도 겹치면 자동 재시도를 멈추고 수동 재시도 안내를 보여 줍니다.
- 시트를 직접 손볼 때는 `시트1`의 헤더 행을 지우거나 열 순서를 바꾸지 마세요. `Code.gs`의 `HEADERS`와 순서가 같아야 합니다.
