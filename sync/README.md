# 구글 시트 + Apps Script 동기화 (기기 간 요청 공유)

구매자 폰에서 올린 바로구매 요청을 **구글 시트**에 저장해, 대리인 폰의 보드(`helper.html`)에서도 보이게 하는 저장소입니다. 무료(카드 등록 없음)로 동작하고, 별도 서버·계정 키가 필요 없습니다.

- 스프레드시트: **당근 바로구매 요청** — https://docs.google.com/spreadsheets/d/1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s/edit
  - 시트 소유 계정은 프로젝트 운영 계정의 Google 계정입니다(시트 화면에서만 열립니다).
- Apps Script 프로젝트: **당근 바로구매 요청 — 시트 연동 API** — https://script.google.com/home/projects/1GcgLHEUOHIWw1e37_ZO7PzuX7oys9iij-kk7FxZVzCD9_yhCLBSn26tg/edit
  - 소스: 이 폴더의 `Code.gs` (시트에 바인딩된 컨테이너 스크립트, v32 · 배포 버전 12)
- 웹 앱 URL(`/exec`, 공개 주소 · 비밀 값 아님):
  - https://script.google.com/macros/s/AKfycbxf-d6zKl625cx7qF9EIk_QzhiKH-dgArkryLzqgVWYhJPiCdXCXwBadMf57n3l5g8o/exec
  - 배포 설정: 유형 **웹 앱** · 실행 계정 **나** · 액세스 권한 **모든 사용자**
- 프런트 설정 위치: `shared.js`의 `dgr_sync_config` (endpoint·sheetId·googleClientId·enabled·timeoutMs). 이 값만 바꾸면 다른 시트·웹앱으로 갈아탈 수 있습니다.

## 시트 구조 (`시트1`)

1행 헤더:

| A | B | C | D | E | F | G | H | I | J | K | L | M | N | O | P | Q |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| id | code | createdAt | ts | status | title | price | image | link | toRegion | tip | fromRegion | source | updatedAt | deleted | reason | viewToken |

- `status` ∈ `waiting`(대기) · `asking`(문의 중) · `opened`(열림 성공) · `closed`(거절·종료)
- `deleted` 가 `1`이면 삭제된 요청(관리자 보드 삭제 → 행을 지우지 않고 표시만). 목록·조회에서 빠집니다.
- `reason`(v21, P열) — 거절 사유: `무응답` · `거절` · `판매 완료` · `기타` 또는 빈 문자열. `code`가 시트에 처음 열릴 때 P1 헤더가 없으면 스크립트가 자동으로 `reason`을 채웁니다. `status`가 `closed`일 때만 저장되고 다른 상태로 바뀌면 비워집니다.
- `viewToken`(v32, Q열) — `?t=<viewToken>` 전용 조회 링크와 `status_one` 단건 조회에 쓰는 20~64자 추측 불가 토큰(영문·숫자·`-`·`_`). `code`가 시트에 처음 열릴 때 Q1 헤더가 없으면 스크립트가 자동으로 채웁니다(기존 A~P열 순서·데이터는 그대로). 4자리 `code`는 조회 키가 아닙니다. `list` 응답에는 담지 않습니다.
- `createdAt`은 시트가 날짜로 인식해 Date 셀이 되므로 서버가 `M/d HH:mm` 문자열로 되돌려 줍니다.
- `title` 등 문자열이 `= + - @`로 시작하면 시트 수식 주입을 막으려고 앞에 `'`를 붙여 저장하고 읽을 때 뗍니다.
- 요청 시트는 `권한` 탭이 아닌 첫 번째 시트를 씁니다(보통 `시트1`). `시트1`의 헤더 행을 지우거나 열 순서를 바꾸지 마세요.

## 권한 탭 (`권한`) — 관리자·대리인 권한 분리 (v29)

같은 스프레드시트의 **`권한`** 탭이 대리인 보드에 들어올 수 있는 계정과 역할을 정합니다. 탭이 없으면 스크립트가 헤더와 함께 자동으로 만듭니다(수동 헬퍼 `ensurePermissionSheet`).

| A | B | C | D | E | F |
| --- | --- | --- | --- | --- | --- |
| email | role | name | regions | active | updatedAt |

- `email` — Google 계정 이메일(대소문자 구분 없음).
- `role` — `admin`(관리자: 전체 요청 조회·상태 변경·삭제·대리인 관리) 또는 `agent`(대리인: 담당 지역 요청만 조회·상태 변경, 삭제 불가). 대소문자 구분 없음. `admin`이 아닌 값은 최소 권한 `agent`로 취급합니다.
- `name` — 화면 표시용 이름(비어 있으면 `관리자`/`대리인`).
- `regions` — 담당 지역. `*`는 전체. 여러 개는 **쉼표**로 구분합니다. 예: `대구 서구`, `대구 달서구, 경북 경주시`, `대구`(대구 전체), `경기 수원시 영통구`.
  - 판매 지역(`toRegion`, 예: `대구광역시 서구 중리동`)과 **시/도 + 시/군/구 토큰 단위**로 정확히 비교합니다(부분 문자열 비교 아님 — `수성`은 `수성구`와 일치하지 않음). `>` · `/` 구분자와 시/도 전체 이름·약칭(`대구광역시`/`대구`)은 같게 정규화합니다.
  - 시/도 없이 시/군/구만 적은 값(`수원시 영통구`)은 토큰이 2개 이상일 때만 일치합니다. 단일 토큰(`수성구` 등)은 다른 시/도의 동명 구와 헷갈리므로 일치하지 않습니다.
- `active` — `1`(또는 `true`)이면 활성. `0`·빈 칸이면 그 계정은 로그인해도 `forbidden_email`로 막힙니다(행을 지우지 않고 잠시 끌 수 있음).
- `updatedAt` — 사람이 알아보기 위한 메모(ISO 시각). 서버는 판단에 쓰지 않습니다.

**대리인 추가 방법 (개인 이메일을 저장소·코드·문서에 적지 않습니다)**

1. 시트의 `권한` 탭에 새 행을 추가합니다: `email`=그 사람 Google 계정, `role`=`agent`, `name`=표시 이름, `regions`=`대구 서구, 경북 경주시` 같은 담당 지역(또는 `*`), `active`=`1`.
2. Google Cloud 콘솔 → **Google 인증 플랫폼 → 대상(테스트 사용자)** 에도 그 이메일을 추가합니다. OAuth 앱이 `테스트 중`인 동안에는 테스트 사용자만 Google 로그인 화면을 통과할 수 있습니다(최대 100명).
3. 저장은 즉시 반영됩니다(토큰·권한 캐시 없음). 잠시 막으려면 `active`만 `0`으로 바꿉니다.

**관리자 부트스트랩 안전장치**: 권한 탭에 행이 없거나 비활성이어도 스크립트 속성 `ADMIN_EMAILS`(소유자 이메일만 소문자 콤마 목록)에 있는 이메일은 항상 `admin`으로 인정합니다. `ADMIN_EMAILS`가 비어 있으면 v28의 `ALLOWED_EMAILS`를 대신 씁니다. 둘 다 비어 있으면 권한 탭만으로 판단합니다. 소유자가 자기 행을 잘못 고쳐도 잠기지 않게 하려는 장치이니, 운영 계정 이메일은 `ADMIN_EMAILS`에만 남겨 두세요(공개 문서·코드·저장소에 적지 않음).

## 인증 — Google 로그인 + 서버 RBAC (v28·v29)

- `add`(구매자 요청 등록)만 공개입니다. `whoami`·`list`·`status`·`delete`는 **Google Sign-In ID 토큰(`id_token`)** 이 필요합니다.
- 토큰 검증(`verifyGoogleIdToken_`): `https://oauth2.googleapis.com/tokeninfo?id_token=…` 호출 → HTTP 200, `aud === GOOGLE_CLIENT_ID`, `iss`가 `accounts.google.com`/`https://accounts.google.com`, `email_verified` 참, `exp`(초) 미경과. 모두 통과해야 유효한 Google 토큰입니다. 토큰이 없거나 무효·만료·다른 앱 대상 → `{"ok":false,"error":"unauthorized"}`.
- 권한 판정(`getAuthContext`): 토큰의 이메일(소문자)로 `권한` 탭의 활성 행을 찾아 `{ email, role, name, regions }`를 만듭니다. 활성 행이 없거나 비활성이면 `ADMIN_EMAILS` 부트스트랩 관리자만 통과하고, 그 밖은 `{"ok":false,"error":"forbidden_email"}`(권한 명단·다른 사용자 행은 응답에 담지 않습니다).
- **PIN 인증은 v28에서 완전히 제거**했습니다. 예전 `pin` 파라미터를 보내도 `unauthorized`입니다(`id_token`이 없으므로 약한 PIN 우회 경로 없음).
- 설정 값은 모두 **Apps Script 프로젝트 설정 → 스크립트 속성**에만 둡니다(코드·HTML·저장소에 하드코딩 없음):
  - `GOOGLE_CLIENT_ID` — Google Cloud OAuth 2.0 **웹 클라이언트 ID**(공개 식별자). 승인된 JavaScript 원본: `https://junghan1121.github.io`. 클라이언트 보안 비밀번호는 쓰지 않습니다(GIS ID 토큰 흐름에는 필요 없음).
  - `ADMIN_EMAILS` — v29 관리자 부트스트랩 이메일(소문자 콤마 목록). 비어 있으면 `ALLOWED_EMAILS`를 대신 씁니다.
  - `ALLOWED_EMAILS` — v28 허용 명단. v29부터는 `ADMIN_EMAILS`가 비어 있을 때만 관리자 부트스트랩으로 쓰입니다(대리인은 `권한` 탭에 넣습니다).
  - `NOTIFY_TO` — 새 요청 알림 메일을 받을 주소. 비어 있으면 메일을 보내지 않습니다(등록은 그대로).
  - `KAKAO_REST_API_KEY` · `KAKAO_CLIENT_SECRET` · `KAKAO_REFRESH_TOKEN` — v35 카카오톡 '나에게 보내기' 알림용. 카카오 디벨로퍼스 앱 「당근 바로구매 알림」의 REST API 키 · 카카오 로그인 클라이언트 시크릿 · 리프레시 토큰. `KAKAO_CLIENT_SECRET`은 클라이언트 시크릿을 켠 경우에만 씁니다. 비어 있으면 카카오 알림만 건너뜁니다(등록·메일은 그대로).
- 공개 `helper.html`/`shared.js`에는 **OAuth 웹 클라이언트 ID**(공개 식별자)만 들어 있습니다. 클라이언트 보안 비밀번호·허용 이메일·개인 메일 주소는 저장소에 넣지 않습니다.

## API

**POST** — `Content-Type: text/plain;charset=utf-8` + 본문 JSON (preflight를 피하려고 text/plain 사용)

```json
{ "action": "whoami", "id_token": "<Google ID token>" }
→ { "ok": true, "email": "user@example.com", "role": "admin | agent", "name": "관리자 | 표시 이름", "regions": ["*"] | ["대구 수성구", "경북 경주시"] }
   (권한 없음 → forbidden_email, 토큰 문제 → unauthorized · 자기 정보만 내려줌)

{ "action": "list", "id_token": "<Google ID token>" }
→ { "ok": true, "count": 1, "items": [ { "id": "req_…", "code": "4827", "createdAt": "12/24 18:50", "ts": 1798105600000, "status": "waiting", "title": "…", "price": "25,000원", "image": "", "link": "https://…", "toRegion": "전북특별자치도 군산시 나운동", "tip": 3000, "fromRegion": "", "source": "buyer", "updatedAt": 1798105590538, "reason": "" } ], "serverTime": 1798105581743 }
   (admin 은 삭제 안 된 전체 · agent 는 담당 지역과 일치하는 항목만 서버에서 필터)

{ "action": "add",    "item": { "id": "req_…", "code": "4827", "ts": 1798105600000, "createdAt": "12/24 18:50", "title": "…", "price": "25,000원", "image": "", "link": "https://…", "toRegion": "…", "tip": 0, "fromRegion": "", "source": "buyer", "viewToken": "<20자 이상 토큰 · 생략 가능>" } }
→ { "ok": true, "id": "req_…", "code": "4827", "viewToken": "3f2c9a1b…(32자)" }
   (v32: 유효한 viewToken(20~64자)을 보내면 그대로 저장, 없거나 형식이 틀리면 서버가 Utilities.getUuid로 만든 32자 토큰을 써서 응답에 담는다. 같은 id 재전송은 duplicate:true이며 보낸 토큰이 저장된 토큰과 같을 때만 viewToken을 돌려준다)
{ "action": "status_one", "token": "<viewToken>" }
→ { "ok": true, "code": "4827", "title": "…", "toRegion": "…", "status": "waiting", "reason": "", "createdAt": "12/26 00:50", "updatedAt": 1798211400000 }
   (v32 · 공개 · 로그인 불필요 · 읽기 전용. viewToken이 일치하는 삭제되지 않은 요청 1건만 최소 필드로. 4자리 code·짧은/잘못된 토큰은 invalid_token, 없거나 삭제됨은 not_found)
{ "action": "status", "id_token": "<Google ID token>", "id": "req_…", "status": "closed", "reason": "무응답" }
   (admin 은 아무 요청 · agent 는 담당 지역과 일치하는 요청만 · 아니면 forbidden_region)
{ "action": "delete", "id_token": "<Google ID token>", "id": "req_…" }
   (admin 전용 · agent 는 forbidden_role)
```

**GET** `?action=list&id_token=…[&callback=fn]` (예전 호출 호환·JSONP 폴백 — `id_token` 없으면 `unauthorized`, 응답 범위는 POST `list`와 같음)

**GET** `?action=status_one&token=<viewToken>[&callback=fn]` (v32 · 공개 단건 상태 조회 — 로그인 불필요, 응답은 POST `status_one`과 같고 `callback`을 붙이면 JSONP)

- `callback=함수명`을 붙이면 JSONP(`fn({...});`)로도 응답합니다. (CORS가 막히는 환경용 예비 경로)
- 응답 헤더에 `Access-Control-Allow-Origin: *` 가 붙어 GitHub Pages에서 바로 `fetch` 가능합니다.

- `status` 요청의 `reason`은 선택 필드입니다. `무응답` · `거절` · `판매 완료` · `기타` 또는 `""`(해제)만 허용하고, 그 밖의 값은 `invalid_item`으로 거절합니다. `reason`을 생략하면 `closed`일 때 기존 값을 유지합니다.
- 목록 응답의 각 item에는 `reason`(없으면 `""`)이 함께 옵니다.

응답: `{"ok":true,…}` / `{"ok":false,"error":"unauthorized|forbidden_email|forbidden_role|forbidden_region|invalid_item|invalid_token|duplicate_code|not_found|full|rate_limited|busy|unknown_action|server_error"}` / `{"ok":true,"duplicate":true}` (이미 같은 id가 있으면 덮어쓰지 않음)

## 새 요청 이메일 알림 (v21)

`action:"add"`가 **새 요청으로 성공**한 직후(중복 `duplicate:true`·각종 오류 시에는 보내지 않음) 스크립트 속성 `NOTIFY_TO` 주소로 알림 메일 1통을 보냅니다.

- 제목: `[당근 바로구매] 새 요청 {code} · {toRegion} · {title}`
- 본문: 구매코드 · 상품명 · 가격 · 판매 지역 · 수고비 · 요청 시각 · 당근 링크 · 대리인 보드 링크(`https://junghan1121.github.io/danggeun-buy-code/helper.html`)
- `try { MailApp.sendEmail(...) } catch (e) {}`로 감싸 메일 권한·일일 쿼터 실패가 **요청 등록을 막지 않습니다**.
- `MailApp`·`UrlFetchApp` 사용 권한 때문에 스크립트를 새 버전으로 배포할 때 운영 계정으로 OAuth 재승인이 한 번 필요합니다. 무료 개인 계정 메일 쿼터는 하루 약 100통입니다.

## 카카오톡 '나에게 보내기' 알림 (v35)

`action:"add"`가 **새 요청으로 성공**하면 기존 메일 알림(`notifyNew_`)에 이어 `sendKakaoMemo_(row)`가 카카오톡 '나와의 채팅'으로 알림 메모 1통을 보냅니다.

- 내용: `[당근 바로구매] 새 요청` / `코드: {code}` / `상품: {title}`(60자 넘으면 말줄임) / `가격: {price}` / `지역: {toRegion}` / 빈 줄 / `대리인 보드: https://junghan1121.github.io/danggeun-buy-code/helper.html` + 버튼 `대리인 보드 열기`
- 발송 전마다 `kakaoAccessToken_()`가 리프레시 토큰으로 새 액세스 토큰을 발급합니다(`POST https://kauth.kakao.com/oauth/token`, `grant_type=refresh_token`, `client_id`·`refresh_token`·(있으면) `client_secret`). 응답에 새 `refresh_token`이 오면 스크립트 속성 `KAKAO_REFRESH_TOKEN`을 자동으로 덮어써 반영구적으로 유지합니다(만료 1개월 전부터 재갱신 시 새 토큰이 내려옴).
- 발송: `POST https://kapi.kakao.com/v2/api/talk/memo/default/send` (`Authorization: Bearer {access_token}`, `template_object` JSON · text 템플릿 ≤200자) → HTTP 200 · `result_code: 0`이면 성공.
- `try { … } catch (err) {}`로 감싸 카카오 알림 실패가 요청 등록·메일 알림을 절대 막지 않습니다. 실패는 실행 로그에 `kakao_*_failed` 코드만 짧게 남기고 토큰·시크릿 값은 로그·응답에 담지 않습니다.
- 수동 확인: 편집기에서 `testKakaoMemo()`를 1회 실행하면 결과 `{ ok, http, result_code }`가 실행 로그에 남습니다(시트에 아무 행도 남기지 않음).
- 카카오 디벨로퍼스 앱 설정: 카카오 로그인 사용 설정 · REST API 키의 카카오 로그인 리다이렉트 URI 등록 · 동의항목 `talk_message`(선택 동의) · 클라이언트 시크릿 ON.
- 리프레시 토큰은 약 2개월 유효합니다(액세스 토큰 약 6시간). Apps Script가 매 발송 시 갱신하며, 만료 1개월 전부터 갱신 응답에 새 리프레시 토큰이 내려와 자동 저장됩니다. 60일 넘게 발송이 없어 리프레시 토큰이 무효가 되면 카카오 로그인 동의를 다시 받아 `KAKAO_REFRESH_TOKEN`을 교체해야 합니다(만료 신호는 실행 로그 `kakao_token_failed`).

## 안전장치 (Code.gs)

- 필드 길이·형식 검증: `id` `^[A-Za-z0-9_-]{4,48}$`, `code` `^[A-Za-z0-9]{2,12}$`, 상태 화이트리스트, `tip` 0~100000, `title` 120자·`toRegion` 60자·URL 500자 제한, URL·이미지는 `https://`만.
- 중복: 같은 `id` 재전송은 `duplicate:true`로 무시(덮어쓰지 않음), 같은 `code`의 다른 요청은 `duplicate_code`로 거절.
- 남용: 살아 있는 행 2,000개 상한, 10분당 신규 80건 제한, `LockService`로 쓰기 직렬화. `add`의 `item.ts`가 `now - 10분`보다 오래됐거나 `now + 1분`보다 미래면 서버 시각으로 강제.
- 권한: v29 — 모든 보호 엔드포인트가 서버에서 역할·담당 지역을 판단합니다(화면 숨김은 표시용일 뿐). `list`는 agent에게 담당 지역 요청만 내려주고, `status`는 담당 지역 밖 요청을 `forbidden_region`으로 거절하며, `delete`는 관리자 전용(`forbidden_role`)입니다.
- 개인정보(전화번호·카톡 ID·실명)는 받지 않는 현재 설계 그대로. 저장되는 것은 상품·지역·수수료 정보뿐입니다.
- 공개 엔드포인트이므로 누구나 `add`로 요청을 등록할 수 있습니다(목록 조회·상태 변경·삭제는 Google 로그인 + 권한 탭 필요). 민감 정보를 넣지 말고, 이상 요청이 보이면 관리자가 시트에서 해당 행의 `deleted`를 `1`로 바꾸면 목록에서 사라집니다.

## 프런트 동작 (`shared.js` · `index.html` · `helper.html`)

- 구매자: `바로구매 요청하기` → 로컬 저장(`dgr_item_<id>`) 후 `Dgr.pushAdd()`가 시트로 POST. 실패해도 로컬 발급·안내는 그대로 동작하고, `pendingSync`로 남아 다음 방문 때 `flushPending()`이 다시 보냅니다. 구매자 페이지는 `action:"list"`를 부르지 않습니다.
- **v32 구매자 실시간 상태·전용 조회 링크**: 요청을 저장할 때 `Dgr.generateViewToken()`(crypto.getRandomValues, 24~32자)으로 만든 `viewToken`을 항목(`dgr_item_<id>`)에 함께 저장하고 `add`로 보냅니다(응답의 `viewToken`이 다르면 그 값으로 맞춤). 구매자 페이지는 `list`를 부르지 않고, `viewToken`이 있는 `내 요청`(대기·문의 중, 또는 최근 1시간 내 바뀐 최종 상태)을 화면이 보일 때만 10초마다 `status_one`으로 최대 5건까지 확인해 상태 배지를 바로 갱신합니다. `대기`/`문의 중` → `opened`가 되면 토스트 `바로구매가 열렸어요! 당근 앱에서 결제 후 구매코드 [XXXX]를 보내 주세요`와 초록 강조가 뜹니다. 발급 배너의 `조회 링크 복사`는 `https://junghan1121.github.io/danggeun-buy-code/?t=<viewToken>`을 클립보드에 복사합니다. 이 링크로 열면(localStorage가 비어 있어도) 맨 위 `내 요청 상태` 카드가 `status_one`으로 그 요청 1건만 보여 주고 10초마다 자동 확인하며, 토큰이 잘못됐거나 삭제된 요청이면 `요청을 찾을 수 없어요. 삭제됐거나 주소가 잘못됐을 수 있어요.`를 보여 줍니다.
- **v23 중복 코드 자동 재발급**: `add`가 `duplicate_code`를 돌려받으면 기존·실패 코드를 뺀 다른 4자리 코드(`1000~9999`)로 **최대 3회** 자동 재발급·재전송하고, 성공하면 발급 배너(코드·1/2/3단계)·멘트·`localStorage` 항목을 새 코드로 갱신하며 `코드 중복으로 새 코드로 발급되었어요` 토스트를 띄웁니다. 3회 재발급까지 모두 겹치면 `pendingSync=false`로 멈추고 `코드가 계속 겹쳐 시트에 등록하지 못했어요. 잠시 후 다시 요청해 주세요.` 안내를 표시합니다(영구 재시도 없음).
- 대리인(v28·v29): Google Identity Services(`https://accounts.google.com/gsi/client`)의 `Google 계정으로 로그인` 버튼으로 로그인하고, 받은 ID 토큰을 `whoami` → `list`로 서버 확인한 뒤에만 보드를 엽니다. 확인 전에는 요청 카드·시트 데이터를 그리지 않습니다. ID 토큰은 `sessionStorage`(`dgr_google_id_token`)에만 보관하며(탭을 닫으면 사라짐) 만료되면 `로그인이 만료됐어요. 다시 로그인해 주세요.` 안내와 함께 잠금 화면으로 돌아갑니다. `forbidden_email`이면 `접근 권한이 없는 계정입니다. 관리자에게 이메일 등록을 요청해 주세요.` + `다른 계정으로 로그인` 버튼, 헤더의 계정 버튼(`로컬파트 · 로그아웃`)으로 로그아웃합니다.
  - **v29 화면**: `whoami` 응답의 `{ email, role, name, regions }`을 메모리에만 두고 화면을 가릅니다. `admin`은 `관리자` 배지 + 전체 보드(삭제·`👥 대리인 관리`·`배정 가능` 칩·카톡 전달·상태/사유·구매자 안내). `agent`는 `대리인` 배지 + `담당 지역: …` pill + 보드에서 **`이 요청 삭제`·`👥 대리인 관리` 패널·`배정 가능` 칩을 숨기고**, 담당 지역과 일치하는 요청만 표시합니다(`Dgr.matchesRegions` — 서버 규칙의 화면용 사본). 담당 지역에 요청이 없으면 `아직 …에 들어온 요청이 없어요.` 빈 화면을 보여 줍니다. `forbidden_role`·`forbidden_region` 응답은 안내 문구를 띄우고 기기 값을 서버 값으로 되돌립니다.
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

- 익명 공개 쓰기(`add`)와 공개 단건 읽기(`status_one`, v32 — 20자 이상 추측 불가 `viewToken`이 있어야 그 1건만, 최소 필드)입니다. 스크립트 검증·상한·Google 로그인 + 권한 탭(v29: list·status·delete·whoami)으로 보호하지만 구매자 등록에는 계정 인증이 없습니다.
- Apps Script 무료 계정 쿼터: 스크립트 실행 시간 90분/일, 트리거 20개/일, `MailApp` 메일 약 100통/일, `UrlFetchApp` 호출 약 2만 회/일. 요청 수십~수백 건 규모의 테스트용에는 충분합니다.
- 구매자 1명이 화면을 계속 열어 두면 10초마다 `status_one`이 최대 5건(페이지당 최대 5회/10초) 호출됩니다. 숨김·오프라인일 때는 건너뛰고, 최종 상태로 바뀐 요청은 1시간 뒤 확인을 멈춥니다.
- Apps Script 응답은 평균 0.5~2초 걸립니다(첫 요청은 더 느릴 수 있음 · 토큰 검증 1회 호출 포함). 그래서 구매자 화면은 시트 응답을 기다리지 않고 로컬 발급을 먼저 합니다.
- 코드 4자리(`1000~9999`)는 무작위 발급 후 서버가 중복 코드를 거절합니다. v23부터 `duplicate_code`면 구매자 화면이 다른 코드로 최대 3회 자동 재발급해 다시 보내고, 그래도 겹치면 자동 재시도를 멈추고 수동 재시도 안내를 보여 줍니다.
- Google OAuth 앱이 `테스트 중`이면 테스트 사용자(최대 100명)만 로그인할 수 있습니다. 외부 사용자를 늘리려면 Google Cloud 콘솔의 대상/브랜딩 설정과 게시(검증) 절차가 필요합니다.
