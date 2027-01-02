# 구글 시트 + Apps Script 동기화 (기기 간 요청 공유)

구매자 폰에서 올린 바로구매 요청을 **구글 시트**에 저장해, 대리인 폰의 보드(`helper.html`)에서도 보이게 하는 저장소입니다. 무료(카드 등록 없음)로 동작하고, 별도 서버·계정 키가 필요 없습니다.

- 스프레드시트: **당근 바로구매 요청** — https://docs.google.com/spreadsheets/d/1NbRtRe3QRdwr6R8esyMnq2CxO8WgE_1QbG6Md198m3s/edit
  - 시트 소유 계정은 프로젝트 운영 계정의 Google 계정입니다(시트 화면에서만 열립니다).
- Apps Script 프로젝트: **당근 바로구매 요청 — 시트 연동 API** — https://script.google.com/home/projects/1GcgLHEUOHIWw1e37_ZO7PzuX7oys9iij-kk7FxZVzCD9_yhCLBSn26tg/edit
  - 소스: 이 폴더의 `Code.gs` (시트에 바인딩된 컨테이너 스크립트, 소스 v54 · 배포 버전 33 (다음 배포 = 34))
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
- `reason`(v21, P열) — 거절 사유: `무응답` · `거절` · `판매 완료` · `기타` · (v41 자동 감지) `당근 판매완료 자동 감지` · `당근 게시글 삭제 자동 감지` 또는 빈 문자열. `code`가 시트에 처음 열릴 때 P1 헤더가 없으면 스크립트가 자동으로 `reason`을 채웁니다. `status`가 `closed`일 때만 저장되고 다른 상태로 바뀌면 비워집니다.
- `viewToken`(v32, Q열) — `?t=<viewToken>` 전용 조회 링크와 `status_one` 단건 조회에 쓰는 20~64자 추측 불가 토큰(영문·숫자·`-`·`_`). `code`가 시트에 처음 열릴 때 Q1 헤더가 없으면 스크립트가 자동으로 채웁니다(기존 A~P열 순서·데이터는 그대로). 4자리 `code`는 조회 키가 아닙니다. `list` 응답에는 담지 않습니다.
- `createdAt`은 시트가 날짜로 인식해 Date 셀이 되므로 서버가 `M/d HH:mm` 문자열로 되돌려 줍니다.
- `title` 등 문자열이 `= + - @`로 시작하면 시트 수식 주입을 막으려고 앞에 `'`를 붙여 저장하고 읽을 때 뗍니다.
- 요청 시트는 `권한` 탭이 아닌 첫 번째 시트를 씁니다(보통 `시트1`). `시트1`의 헤더 행을 지우거나 열 순서를 바꾸지 마세요.

## 권한 탭 (`권한`) — 관리자·대리인 권한 분리 (v29)

같은 스프레드시트의 **`권한`** 탭이 대리인 보드에 들어올 수 있는 계정과 역할을 정합니다. 탭이 없으면 스크립트가 헤더와 함께 자동으로 만듭니다(수동 헬퍼 `ensurePermissionSheet`).

| A | B | C | D | E | F | G(선택) | H(선택) | I(v39) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| email | role | name | regions | active | updatedAt | radiusKm | kakaoLink | helperToken |

- `email` — Google 계정 이메일(대소문자 구분 없음).
- `role` — `admin`(관리자: 전체 요청 조회·상태 변경·삭제·대리인 관리) 또는 `agent`(대리인: 담당 지역 요청만 조회·상태 변경, 삭제 불가). 대소문자 구분 없음. `admin`이 아닌 값은 최소 권한 `agent`로 취급합니다.
- `name` — 화면 표시용 이름(비어 있으면 `관리자`/`대리인`).
- `regions` — 담당 지역. `*`는 전체. 여러 개는 **쉼표**로 구분합니다. 예: `대구 서구`, `대구 달서구, 경북 경주시`, `대구`(대구 전체), `경기 수원시 영통구`.
  - 판매 지역(`toRegion`, 예: `대구광역시 서구 중리동`)과 **시/도 + 시/군/구 토큰 단위**로 정확히 비교합니다(부분 문자열 비교 아님 — `수성`은 `수성구`와 일치하지 않음). `>` · `/` 구분자와 시/도 전체 이름·약칭(`대구광역시`/`대구`)은 같게 정규화합니다.
  - **v37 — 동네 최대 2곳 + 반경 8km 자동 매칭(당근 기준):** 기존 문자열 매칭을 100% 유지한 채, `toRegion`과 `regions` 각 항목의 중심 좌표가 직선거리(Haversine, 지구 반지름 6371km) **8km 이내**면 일치로 봅니다. 외부 지도 API 호출 없이 주요 시/도·구/군/시 중심 좌표 사전(`REGION_COORDS_`)으로 계산합니다. 예: `regions`에 `대구 북구` 하나만 넣어도 중구(2.83km)·서구(2.66km)·동구(4.74km) 요청이 자동으로 배정되고, 경주시(57.92km)는 제외됩니다. 동네 1~2곳을 `regions`에 그대로 적으면 됩니다(별도 `homeRegions` 열 없음).
  - 시/도 없이 시/군/구만 적은 값(`수원시 영통구`)은 토큰이 2개 이상일 때만 일치합니다. 단일 토큰(`수성구` 등)은 다른 시/도의 동명 구와 헷갈리므로 일치하지 않으며, 좌표 반경 매칭에서도 시/도·구 이름이 있는 문자열만 좌표를 찾습니다.
- `radiusKm`(선택, G열) — 반경 매칭의 거리(km). 열이나 값이 없으면 **기본 8km**입니다. 열이 있으면 머리글 이름(`radiusKm`, 대소문자 무관)으로 찾아 읽고, 0 이상 숫자만 쓰며 빈칸·잘못된 값은 8로 돌아갑니다. 이 열은 선택이라 시트에 없어도 그대로 동작합니다.
- `active` — `1`(또는 `true`)이면 활성. `0`·빈 칸이면 그 계정은 로그인해도 `forbidden_email`로 막힙니다(행을 지우지 않고 잠시 끌 수 있음).
- `updatedAt` — 사람이 알아보기 위한 메모(ISO 시각). 서버는 판단에 쓰지 않습니다.
- `helperToken`(v39, I열) — 대리인 전용 링크(`helper.html?k=<helperToken>`)의 토큰. 24~128자 URL-safe(영문·숫자·`-`·`_`)만 유효합니다. 머리글이 없으면 `permissionSheet_`가 I1에 자동으로 넣습니다(수동 헬퍼 `ensureHelperTokenHeader_`). `role=helper`·`active=1`·토큰 일치(상수 시간 비교)일 때만 인증하고, **`role=admin` 행의 토큰은 절대 허용하지 않습니다**. 시트에서 토큰을 지우거나 `active`를 `0`으로 바꾸면 즉시 차단됩니다. 토큰 값은 `whoami`·`list` 응답에 담지 않습니다.
- `telegramChatId`(v39, 선택 열 · v49 자동 생성·자동 기록) — 머리글 이름(`telegramChatId` · `telegram_chat_id` · `텔레그램chatId` 중 하나)으로 찾습니다(열 위치 고정 아님). 있으면 담당 대리인 행의 이 chat id로도 텔레그램 1:1 DM을 보냅니다. 공용 방(스크립트 속성 `TELEGRAM_CHAT_ID`)에는 개인 전용 링크(`?k=`)를 절대 넣지 않고, 1:1 DM에만 그 대리인의 `helperToken` 링크를 넣습니다. **v49: 대리인이 `helper.html?k=` 의 `텔레그램 알림 연결` 버튼(또는 `https://t.me/daangnbaro_bot?start=<helperToken>`)으로 `/start <helperToken>` 을 보내면** 봇이 활성 `role=helper` 행의 `helperToken`을 상수 시간 비교로 확인해 그 행의 `telegramChatId` 열에 `String(chat.id)`를 기록합니다. 머리글이 없으면 첫 연결 때 J열(10열)이 비어 있을 때 그곳에 `telegramChatId` 머리글을 자동 생성하고(J열에 다른 내용이 있으면 맨 끝 열 다음), K:L 입력 가이드 박스는 건드리지 않습니다. 딥링크로 쓸 수 있는 토큰은 텔레그램 start 파라미터 상한인 64자 이하입니다(현재 자동 발급 토큰은 40자).

**대리인 추가 방법 (개인 이메일을 저장소·코드·문서에 적지 않습니다)**

1. 시트의 `권한` 탭에 새 행을 추가합니다: `email`=그 사람 Google 계정, `role`=`agent`, `name`=표시 이름, `regions`=`대구 서구, 경북 경주시` 같은 담당 지역(또는 `*`), `active`=`1`.
2. Google Cloud 콘솔 → **Google 인증 플랫폼 → 대상(테스트 사용자)** 에도 그 이메일을 추가합니다. OAuth 앱이 `테스트 중`인 동안에는 테스트 사용자만 Google 로그인 화면을 통과할 수 있습니다(최대 100명).
3. 저장은 즉시 반영됩니다(토큰·권한 캐시 없음). 잠시 막으려면 `active`만 `0`으로 바꿉니다.

**관리자 부트스트랩 안전장치**: 권한 탭에 행이 없거나 비활성이어도 스크립트 속성 `ADMIN_EMAILS`(소유자 이메일만 소문자 콤마 목록)에 있는 이메일은 항상 `admin`으로 인정합니다. `ADMIN_EMAILS`가 비어 있으면 v28의 `ALLOWED_EMAILS`를 대신 씁니다. 둘 다 비어 있으면 권한 탭만으로 판단합니다. 소유자가 자기 행을 잘못 고쳐도 잠기지 않게 하려는 장치이니, 운영 계정 이메일은 `ADMIN_EMAILS`에만 남겨 두세요(공개 문서·코드·저장소에 적지 않음).

## 웹 푸시 구독 탭 (`푸시구독`) — 대리인 알림 (v38)

새 요청이 등록되면 담당 대리인·관리자의 폰으로 **웹 푸시**를 보냅니다(앱 설치·텔레그램 없이 `helper.html`에서 `브라우저 알림 켜기` 한 번). 구독 정보는 같은 스프레드시트의 **`푸시구독`** 탭에 저장되고, 탭이 없으면 스크립트가 헤더와 함께 자동으로 만듭니다(수동 헬퍼 `ensurePushSheet`).

- **v51 대리인 전용 구독 액션**: `helper_push_subscribe` / `helper_push_unsubscribe` — `helper.html` v56 이 쓰는 경로다. 인증은 `getAuthContextAny_` 로 `?k=` 전용 링크의 `helperToken`(활성 `role=helper` 행만 · 상수 시간 비교) 또는 Google ID 토큰(활성 대리인·관리자)만 허용하고 adminKey 는 거부한다. 구독은 이 `푸시구독` 탭(이메일 기준)에만 저장하고(구매자 `구매자푸시` 탭과 분리), 해제는 인증된 본인 email + endpoint 행만 삭제한다. 응답·로그에 토큰·endpoint·키를 돌려주지 않는다. 기존 `push_subscribe` / `push_unsubscribe` 는 이전 페이지 호환을 위해 그대로 둔다.

| A | B | C | D | E |
| --- | --- | --- | --- | --- |
| email | endpoint | p256dh | auth | updatedAt |

- `email` — 구독한 대리인·관리자 계정(소문자). 서버가 Google ID 토큰 또는 `helperToken` 의 활성 `권한` 행에서 읽은 값만 쓴다(토큰 자체는 저장하지 않는다).
- `endpoint` — 브라우저 푸시 서비스 주소. **https + 허용 호스트**(`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `wns.windows.com`, `*.push.apple.com`, `*.notify.windows.com`)만 저장·송신한다.
- `p256dh` · `auth` — 브라우저가 만든 구독 공개키·인증 비밀(base64url).
- `updatedAt` — 마지막 구독 갱신 시각(ms). 같은 `email + endpoint`는 새 행을 만들지 않고 키·시각만 덮어쓴다(upsert). 한 계정당 최대 10대 기기, 전체 2,000행 상한.
- 발송 실패해도 `add` 응답은 절대 실패하지 않는다. Worker가 돌려준 `expiredEndpoints`(HTTP 404/410)는 `푸시구독` 탭에서 자동 삭제한다.

## 구매자 푸시 구독 탭 (`구매자푸시`) — 구매자 결과 알림 (v43)

요청 상태가 **`opened`(바로구매 열림)** 또는 **`closed`(거절됨)** 로 바뀔 때, 그 요청의 `viewToken` 구독자(구매자 기기)에게 폰 상단 **웹 푸시**를 1회 보냅니다. 구매자는 로그인 없이 `index.html`의 `내 요청` 헤더 오른쪽 **`🔔 결과 알림 받기`** 버튼을 한 번 누르면 됩니다. 구독 정보는 같은 스프레드시트의 **`구매자푸시`** 탭에 저장되고, 탭이 없으면 스크립트가 헤더와 함께 자동으로 만듭니다(수동 헬퍼 `ensureBuyerPushSheet`).

| A | B | C | D | E |
| --- | --- | --- | --- | --- |
| viewToken | endpoint | p256dh | auth | updatedAt |

- `viewToken` — 그 요청의 Q열 `viewToken`(20~64자). **삭제되지 않은 실제 요청과 일치하는 토큰만** 저장합니다(없으면 `invalid_token`). 4자리 `code`로는 구독할 수 없습니다.
- `endpoint` — 브라우저 푸시 서비스 주소. 대리인 푸시와 같은 허용 호스트만 저장·송신합니다.
- 같은 `viewToken + endpoint` 는 upsert, 요청(토큰)당 최대 5대 기기, 전체 2,000행 상한. 한 번의 요청으로 최대 5개 viewToken(현재 기기 `내 요청` + `?t=` 조회 토큰)까지 구독합니다.
- `buyer_push_unsubscribe` 는 그 `endpoint` 행을 모두 삭제합니다.
- 발송은 기존 Cloudflare Worker `POST /push/send`(`X-Push-Secret`)를 그대로 씁니다. `expiredEndpoints`(404/410)는 `구매자푸시` 탭에서 자동 삭제하고, 발송 실패는 모두 try/catch로 격리해 `status` 저장 응답은 절대 실패하지 않습니다.
- 상태가 바뀔 때만 발송합니다: `opened`(이전 상태가 `opened`가 아닐 때) · `closed`(이전 상태가 `closed`가 아닐 때). 같은 상태 재전송·사유만 바꾸는 경우는 보내지 않습니다.
- 알림 문구: 열림 제목 `당근 바로구매 열림 (코드 4827)` · 본문 `{상품명} · 탭해서 바로 결제해 주세요!` / 거절 제목 `당근 바로구매 요청 안내 (코드 4827)` · 본문 `{상품명} · {사유 || '판매자가 거절했어요'}`. `url`은 `https://junghan1121.github.io/danggeun-buy-code/?t=<viewToken>` 조회 링크입니다(Worker의 허용 prefix 안).
- **v43 배포 시 수동 단계는 Apps Script 새 버전 배포 1회뿐입니다.** Worker(`worker/index.js`)는 변경이 없고 다시 배포할 필요가 없습니다(같은 `/push/send` + 허용 prefix 안의 `?t=` URL). `구매자푸시` 탭은 첫 구독 때 자동으로 생깁니다(또는 편집기에서 `ensureBuyerPushSheet()` 1회 실행).
- 참고: 당근 매물 자동 감지(v41 `checkListingStatusesNow`)의 `closed` 전환은 `status` 액션이 아니므로 구매자 푸시를 보내지 않습니다.

## 대리인 전용 링크 (`?k=helperToken`)와 텔레그램 봇 알림 (v39)

**전용 링크** — 대리인에게 `https://junghan1121.github.io/danggeun-buy-code/helper.html?k=<helperToken>` 를 1:1로 보내면 Google 로그인 없이 바로 보드가 열립니다(1초 즉시 진입).

- 허용 액션: `whoami` · `list`(본인 담당 `regions` + `radiusKm` 반경 내 요청만) · `status`(담당 요청만) · `push_subscribe`/`push_unsubscribe` · `helper_push_subscribe`/`helper_push_unsubscribe`(v51). **`delete`·`helper_token` 등 관리자 전용 액션은 무조건 `forbidden_role`**입니다.
- 인증 문맥은 항상 `role:'agent'` + `via:'helperToken'`이며 이메일·이름·지역·반경만 돌려줍니다(토큰 값 없음). 무효·만료·비활성 토큰은 `unauthorized`이고 `helper.html`은 `접근 권한이 없거나 만료된 전용 링크입니다.`를 보여 줍니다.
- 발급: 관리자 보드(`대리인 · 지역` 탭)의 **`전용 링크 발급`** 버튼 → `POST api/helper_link` → Apps Script `{action:"helper_token", adminKey}`. 또는 Apps Script 편집기에서 `generateHelperToken('이메일')` (재발급은 두 번째 인자 `true`) · 폐기는 `revokeHelperToken('이메일')` · 현황은 `helperTokenStatus()`.
- API: `{ action:"helper_token", id_token|adminKey, email, rotate? }` → `{ ok:true, email, token, rotated, link }` (관리자 전용) · `{ action:"helper_token_revoke", id_token|adminKey, email }` → `{ ok:true, revoked:true }`.
- `helper.html`은 URL에 `?k=`가 없으면 기존 Google 로그인 화면 그대로이고, `?k=`가 있으면 Google 로그인 UI 없이 토큰 모드로 동작합니다(상단 배지 `대리인 전용 링크 · 이름`, 로그아웃 버튼 숨김, `브라우저 알림 켜기`도 `helperToken`으로 구독). 토큰은 페이지 메모리에만 두고 저장소에 남기지 않습니다.

**텔레그램 봇 알림** — `add` 완료 시 스크립트 속성 `TELEGRAM_BOT_TOKEN`·`TELEGRAM_CHAT_ID`가 **모두 있을 때만** Telegram Bot API `sendMessage`를 호출합니다. 하나라도 비어 있으면 조용히 스킵(no-op)입니다.

- 메시지(HTML): `<b>[새 바로구매 요청] {지역}</b>` · `상품:` · `가격:` · `구매코드:` · `담당: {대리인 이름} · {거리}km`(없으면 `미배정 (관리자 확인)`). 모든 값은 HTML 이스케이프합니다.
- v44부터 본문 끝에 `멘트 (탭해서 복사):` + `<pre>…</pre>` 블록으로 표준 멘트(`shared.js` `buildMent` 와 같은 문구 · 제목 앞 `[예약중-{구매코드}]`)를 넣습니다. `<pre>` 안도 HTML 이스케이프합니다. **v45부터 이 블록은 없습니다** — 같은 멘트는 아래 `멘트 복사 · 상품 열기` 버튼이 대신합니다. 본문은 `지역·상품·가격·구매코드·담당`만 남습니다.
- 인라인 버튼(v44): 유효한 `https://` 당근 상품 URL(`daangn.com` 또는 하위 도메인)이 있으면 **`멘트 복사 · 상품 열기`**(`open.html?u=<당근 URL>&code=<코드>&title=<상품명>` — 열자마자 표준 멘트를 복사하고 당근 상품으로 이동, 자동 복사가 막히면 큰 버튼 1탭) + **`대리인 보드 열기`** 2개. URL 이 없거나 당근 URL 이 아니면 **`대리인 보드 열기`** 1개만. 브리지 URL 이 1000자를 넘으면 `당근 상품 바로가기` 직접 링크 버튼으로 폴백합니다. `대리인 보드 열기` 는 `HELPER_URL` 고정(공용 방에는 `helperToken`이 든 URL을 절대 넣지 않음)이고, `open.html` 은 `Dgr.strictDaangnUrl` 로 `https://` + `daangn.com` 호스트만 허용해 오픈 리다이렉트를 막습니다.
- v40에서 메시지의 `당근 상품 열기` 1버튼만 있던 것을 v44에서 위 2버튼 구성으로 바꿨습니다.
- **v46 — 텔레그램 안에서 상태 변경 원스톱 버튼 (2행)**: 알림 메시지 아래에 2행 `💬 문의 중` | `✅ 바로구매 열림` 인라인 버튼을 붙입니다.
  - 1행은 그대로(`멘트 복사 · 상품 열기` | `대리인 보드 열기`). 2행은 `callback_data` = `st:ask:<id>`(문의 중 → `status=asking`) / `st:open:<id>`(바로구매 열림 → `status=opened`). id 는 `safeId_` 형식(4~48자)만 쓰므로 UTF-8 64바이트 제한을 항상 지키고(최대 56바이트), 형식이 틀리거나 64바이트를 넘으면 2행을 아예 넣지 않습니다.
  - `doPost` 는 본문에 `callback_query` 가 있을 때만 `handleTelegramCallback_` 로 분기합니다(일반 `/exec` API 와 분리 — `action` 경로는 그대로).
  - **보안 1 — 웹훅 쿼리 시크릿**: Apps Script 웹앱은 HTTP 헤더(`X-Telegram-Bot-Api-Secret-Token`)를 읽을 수 없어, 웹훅 URL 에 `?tg_secret=<시크릿>` 을 붙여 `setWebhook` 합니다. `doPost` 는 쿼리 `tg_secret` 을 스크립트 속성 `TELEGRAM_WEBHOOK_SECRET`(16자 이상)과 상수 시간 비교합니다. 속성이 비었거나 짧으면 **모든 콜백을 거절**합니다(`unauthorized`, 시트·Telegram API 무변경).
  - **보안 2 — 관리자 개인 chat_id**: `callback_query.from.id` 와 `callback_query.message.chat.id` 가 둘 다 허용된 관리자 개인 채팅(양의 정수)일 때만 처리합니다. 허용 목록은 스크립트 속성 `TELEGRAM_ADMIN_CHAT_ID`(쉼표 구분, 여러 개 가능)이고, 비어 있으면 `TELEGRAM_CHAT_ID`(현재 관리자 개인 톡)를 씁니다. 그룹방(음수 id)·`@채널`·타인은 `forbidden_chat` 으로 거절하고 아무것도 바꾸지 않습니다.
  - 상태 쓰기는 `status` 액션과 같은 열(E `status` · P `reason` 비움 · N `updatedAt`)을 쓰며, `opened` 로 **바뀔 때만** 기존 `notifyBuyerPush_` 로 그 요청(`viewToken`) 구독자에게 구매자 웹 푸시를 1회 보냅니다(바뀌지 않는 중복 클릭은 시트도 푸시도 없음).
  - 응답: `answerCallbackQuery` 토스트(`💬 문의 중 처리 완료` / `✅ 바로구매 열림 처리 완료` / `이미 … 상태예요` / `요청을 찾을 수 없어요`) + `editMessageText` 로 본문 끝에 `상태: 💬 문의 중` · `상태: ✅ 바로구매 열림` 줄을 붙이고 누른 버튼을 `✓` 로 바꿔 다시 그립니다. 삭제된 요청·없는 id 는 `not_found`, 형식이 아닌 `callback_data` 는 `invalid_callback` 입니다.
  - **배포 후 1회 설정**: Apps Script 새 버전(버전 25) 배포 → 편집기에서 `setTelegramWebhook_()` 1회 실행. 시크릿이 없으면 자동 생성해 스크립트 속성 `TELEGRAM_WEBHOOK_SECRET` 에 저장하고, 웹앱 `/exec` URL 뒤에 `?tg_secret=…` 을 붙여 `setWebhook`(`allowed_updates: ["callback_query", "message"]` — v49부터 message 포함, `drop_pending_updates: true`)을 호출합니다. 반환값 `telegram_webhook_set` 이면 성공입니다(시크릿 값은 반환·로그에 남기지 않음). 해제는 `deleteTelegramWebhook_()`. `TELEGRAM_ADMIN_CHAT_ID` 를 따로 두지 않으면 기존 `TELEGRAM_CHAT_ID`(관리자 개인 톡)를 그대로 씁니다.
- **v49 — 텔레그램 `/start <helperToken>` 딥링크 자동 연결:** 대리인이 시트에 숫자 chat id를 직접 적지 않아도, 전용 링크 화면의 `텔레그램 알림 연결` 버튼으로 개인 텔레그램을 연결합니다.
  - `setTelegramWebhook_()` 가 `allowed_updates: ['callback_query', 'message']` 로 웹훅을 다시 등록합니다(웹훅 URL 의 `?tg_secret=` 쿼리 시크릿 검증은 그대로). `doPost` 는 본문에 `callback_query` 가 있으면 `handleTelegramCallback_`, `message` 가 있으면 새 `handleTelegramMessage_` 로 분기합니다.
  - `handleTelegramMessage_`: ① `validTelegramWebhookSecret_` (실패 → `unauthorized` · 무응답·무변경) ② `chat.type === 'private'` 이고 양의 숫자 chat id 인 메시지만 처리 ③ `/start` 또는 `/start@봇이름` 뒤에 페이로드(영문·숫자·`-`·`_` 24~64자)가 붙은 메시지만 처리합니다. 그 밖의 메시지는 시트·Telegram API 를 건드리지 않고 `{ ok:true, ignored:true }` 로 조용히 무시합니다.
  - 페이로드는 `LockService.getScriptLock()` 안에서 `권한` 탭을 다시 읽어 **활성 `role=helper` 행의 `helperToken`** 과 상수 시간 비교로만 찾습니다(`admin`·`agent` 행 토큰은 절대 연결하지 않음). 일치하면 그 행의 `telegramChatId` 열에 `String(chat.id)` 를 쓰고(문자열 서식) `✅ {이름}님, 당근 바로구매 알림이 연결됐어요!` + `담당 권역({권역}) 요청이 오면 여기로 바로 보내 드릴게요.` 확인 메시지를 보냅니다.
  - 페이로드가 없거나 형식이 틀리면 일반 실패 안내(`연결 코드를 확인하지 못했어요. 관리자에게 받은 전용 링크로 다시 시도해 주세요.`)만 보내고, 일치하는 활성 행이 없거나 폐기·비활성 토큰이어도 어느 토큰이 틀렸는지·누구 것인지 밝히지 않고 같은 일반 실패 안내만 보냅니다(시트 무변경). 토큰·chat id 값은 응답·로그·안내 문구에 남기지 않습니다.
  - 기존 `telegramTargets_` 규칙(활성 helper 행 · 담당 지역 일치 · `seen[chatId]` 중복 제거)은 그대로입니다. 그래서 새 요청 알림은 연결한 개인 chat 로도 가고(개인 전용 `?k=` 링크 포함), 대리인 chat id 가 관리자 `TELEGRAM_CHAT_ID` 와 같으면 한 번만 발송됩니다.
  - **배포: Apps Script 새 버전 배포(다음 배포 버전 28) 1회 + 편집기에서 `setTelegramWebhook_()` 1회 재실행**이 필요합니다(그래야 텔레그램이 `message` 업데이트를 보냅니다). GitHub Pages(`helper.html` v55) 반영은 `main` 병합 뒤 자동 빌드됩니다. Worker 재배포·새 스크립트 속성 없음.
- **v48 — `멘트 복사 · 상품 열기` 클릭(open.html) 즉시 문의 중 자동 전환:** 알림 버튼의 `open.html` URL 에 그 요청 id 전용 서명 `&id=<id>&sig=<hex32>` 를 붙입니다(서명 = HMAC-SHA256(키: 스크립트 속성 `TELEGRAM_OPEN_SIGN_SECRET`, 없으면 첫 사용 때 자동 생성, 저장 실패 시 `TELEGRAM_WEBHOOK_SECRET` 폴백) 의 `mark_asking:<id>` 앞 16바이트 hex). URL 에는 `tg_secret`·관리자 토큰을 절대 넣지 않습니다.
  - `open.html` 은 로드하자마자(멘트 복사·당근 이동과 동시에) `{action:'mark_asking', id, sig}` 를 `navigator.sendBeacon`(실패 시 `fetch(…, {keepalive:true, mode:'no-cors'})`)로 논블로킹 발사합니다. 응답을 기다리지 않으므로 상태 전환 요청이 느리거나 실패해도 복사·이동은 절대 막히거나 늦어지지 않습니다.
  - 공개 액션 `mark_asking`(POST 본문·GET 쿼리 호환): 서명 검증(상수 시간 비교 · 형식 `^[0-9a-f]{32}$`) 통과 + 현재 상태가 `waiting` 일 때만 `asking` 으로 바꿉니다(E `status` · P `reason` 비움 · N `updatedAt`). 이미 `asking`/`opened`/`closed` 면 덮어쓰지 않고 `{ ok:true, skipped:true, status }` 로 조용히 무시합니다(idempotent, 중복 비콘에도 안전). 시트를 쓰거나 텔레그램을 호출하지 않으므로 구매자 푸시도 없습니다.
  - 상태를 바꿀 때만 발송 시 저장해 둔 알림 메시지를 다시 그립니다: `sendMessage` 응답의 `result.message_id` 와 발송 `chat_id`·개인 전용 `helperUrl` 을 스크립트 속성 `TG_NOTICE_<id>` 에 JSON(`[{c,m,h?}]` · 요청당 최대 6개 · 최근 200건 id 만 유지)으로 보관하고, 각각 `editMessageText` 로 본문 끝 `상태: 💬 문의 중` 줄과 `✓ 문의 중` 버튼으로 갱신합니다(기존 callback 버튼과 같은 렌더링). 이 기능 이전에 보낸 알림처럼 저장된 `message_id` 가 없으면 상태만 바꾸고 조용히 끝납니다.
  - 보안: 서명은 그 id 1건의 `waiting → asking` 전환에만 쓸 수 있고(HMAC 값만 URL 에 노출 · 키 추측 불가), 서명 누락·위조·다른 id 서명은 `invalid_request`/`forbidden_sig` 로 거절하며 시트·텔레그램 무변경입니다.
  - 배포: Apps Script 새 버전(**버전 28**) + GitHub Pages(`open.html`) 반영이 **모두** 필요합니다. 새 스크립트 속성은 자동 생성되므로 직접 설정할 필요가 없고 새 시트도 없습니다.
- **v47(버튼은 되돌림) — 관리자 담당 배정:** `findAssignedHelper_`가 관리자(`role=admin`) 행도 담당 후보에 넣습니다(권한 문맥의 `*`가 아니라 시트 `regions` 열의 실제 값만 · `*`·빈 값·비활성·반경 밖은 제외). 1행을 `📋 멘트 복사`(native `copy_text`) | `🛒 당근 상품 열기`로 나눈 3줄 버튼은 사용자 요청으로 되돌렸고, **1행 `멘트 복사 · 상품 열기` | `대리인 보드 열기` / 2행 `💬 문의 중` | `✅ 바로구매 열림` 2줄 구조**(v44·v46)를 그대로 유지합니다. `copy_text`용 `telegramCopyTextButton_`·`TELEGRAM_COPY_TEXT_MAX`는 없습니다.
- 발송 실패(네트워크·HTTP 4xx/5xx)는 모두 try/catch로 막아 `add` 응답에 영향을 주지 않습니다. 봇 토큰은 스크립트 속성에만 있고 로그·응답에 남기지 않습니다.
- 설정 후 편집기에서 `testTelegramNotify()`를 한 번 실행하면 테스트 메시지가 갑니다(`telegram_sent` / `telegram_not_configured` 반환).

## 당근 매물 상태 자동 감지 (v41)

스크립트 트리거(시간 기반 · 30분마다)가 `checkListingStatusesNow()`를 실행해, 아직 진행 중(`waiting` · `asking` · `opened`)이고 삭제 표시(`deleted`)가 아닌 요청의 당근 매물 링크를 확인합니다.

- 대상: `deleted != 1` · `status`가 `waiting`/`asking`/`opened` · `link`가 `https://www.daangn.com/articles/<id>`(또는 `/kr/buy-sell/<슬러그>-<id>/`)인 행. 1회 최대 20건, 요청 간 350ms 대기, `muteHttpExceptions: true`, 일반 모바일 Chrome User-Agent(도구 이름 없음).
- 파싱: 공개 매물 HTML 본문의 `"product":{...}` JSON 블록 안 `status`만 읽습니다(`dbId`가 링크의 글 번호와 다르면 불확실로 보고 건너뜀). 연관 상품의 `Closed`/`Reserved`에는 속지 않습니다.
- 처리 규칙:

| 감지 | 결과 |
| --- | --- |
| `status: Closed` | `status=closed` · `reason=당근 판매완료 자동 감지` · `updatedAt` 갱신 |
| HTTP 404/410, 또는 상품 JSON이 없고 삭제 안내 문구(`매물을 찾을 수 없어요` 등) | `status=closed` · `reason=당근 게시글 삭제 자동 감지` · `updatedAt` 갱신 |
| `status: Reserved` | 자동 종료하지 않음(상태·사유·`updatedAt` 그대로, 실행 로그만 남김) |
| `status: Ongoing` · HTTP 오류 · 타임아웃 · 빈 응답 · 파싱 불확실 | 아무것도 바꾸지 않음 |

- 상태를 쓰기 전에 스크립트 잠금을 잡고 시트를 다시 읽어, 확인하는 사이 사람이 상태나 `updatedAt`을 바꾼 행은 덮어쓰지 않습니다.
- 실제로 `closed`로 바뀐 건이 있을 때만 스크립트 속성 `TELEGRAM_BOT_TOKEN`·`TELEGRAM_CHAT_ID`가 모두 설정돼 있으면 텔레그램 알림 1통을 보냅니다(인라인 버튼은 `대리인 보드 열기` 1개, 실패는 격리).
- 편집기에서 `checkListingStatusesNow()`를 한 번 실행하면 반환 요약과 `listing_status_check {...}` 로그로 확인 결과를 볼 수 있습니다.

## 관리자 배정 동기화 (v42)

- `whoami` 응답은 **항상 `radiusKm`(숫자, 기본 8)** 을 포함합니다. `권한` 탭 G열 `radiusKm`(10·12 등)이 관리자·대리인 화면 필터와 카드 배정 매칭에 그대로 쓰입니다.
- `list` 응답은 **관리자(`role === 'admin'`, helperToken 호출 제외)에게만** `agents` 배열을 함께 내려줍니다. `권한` 탭의 활성(`active=1`)·`role=helper` 행에서 뽑은 `{ name, role, regions, radiusKm, active }` 5개 필드뿐이며 `email`·`helperToken`·`telegramChatId`는 절대 담지 않습니다. 비활성 행·`role=admin` 행·`role=agent` 행은 빠집니다.
- `helper.html` 관리자 화면은 이 `agents`를 카드의 `배정 가능` 칩 매칭 원본으로 씁니다(서버 확인 전에만 `localStorage` `dgr_agents` 폴백). 같은 구는 `같은 구`, 반경(radiusKm) 안 다른 구는 `테스트 대리인 (5.3km)`처럼 거리를 표시하고, 대리인 화면 필터(`matchesRegions`)에도 `whoami`의 `radiusKm`을 넘깁니다.

## 대리인 자동 신청 (`apply.html` → `helper_apply`, v50)

`https://junghan1121.github.io/danggeun-buy-code/apply.html` 에서 활동명·구글 이메일·당근 동네 1~2(시·도 → 시·군·구 드롭다운 · `regions.json` 과 같은 16개 시·도 · 255개 시·군·구)만 적어 공개 POST `{ action:"helper_apply", name, email, region1, region2, hp_field }` 로 받아, 시트 기록 → 관리자 텔레그램 알림 → 버튼 한 번 승인 → 전용 링크 전달까지 이어 갑니다. 체크박스·라디오·시간대·동의 항목은 없습니다(버튼 아래 한 줄 안내만).

**새 시트 탭 `대리인신청`** (없으면 첫 신청 때 헤더와 함께 자동 생성 · 수동 헬퍼 `ensureHelperApplySheet()` · 요청 시트(`시트1`) 선택에서는 제외)

| A | B | C | D | E | F | G |
| --- | --- | --- | --- | --- | --- | --- |
| appId | email | name | regions | status | createdAt | updatedAt |

- `appId` — `app_<hex8>` (짧고 추측 불가 아닌 내부 식별자 · 공개 응답에는 담지 않음).
- `email` · `name` · `regions` — 소문자 이메일, 활동명(닉네임, 1~20자), 정규화한 지역. 필수는 `region1` 한 곳이고 `region2` 는 선택이며 같은 지역이면 하나로 합칩니다. 형식은 시/도 약칭 + 시·군·구(예: `대구 북구`, 두 곳이면 `대구 북구, 대구 중구` · 구분자 `>` `/` `|` `·` `,` 정리 · 시/도만 있고 시·군·구가 없으면 거절 · 세종은 `세종`). 두 지역은 쉼표 구분 문자열 그대로 `권한` 탭 `regions` 와 기존 `matchesAgentRegions_`(문자열 일치 + 반경 8km)에 들어가 두 곳 모두 배정됩니다.
- `status` — `pending`(검토 대기) → `approved`(승인) / `rejected`(거절). 거절된 이메일은 다시 신청할 수 있습니다.

**`권한` 탭 대기 행** — 신청이 들어오면 같은 이메일로 `role=pending` · `active=FALSE` · `helperToken` 없음 행을 A~F열(`email | role | name | regions | active | updatedAt`)에 추가합니다. `active=FALSE` 이고 `permissionRowToAuth_` 가 `pending`/`rejected` 행을 `active` 값과 무관하게 비활성으로 보므로, 대기 행은 Google 로그인(`forbidden_email`) · 전용 링크 · 담당 배정(`findAssignedHelper_`) · 푸시 수신자 · 텔레그램 대상 · 관리자 `agents` 목록 어디에도 잡히지 않습니다.

**관리자 텔레그램 알림** — 신청이 저장되면 스크립트 속성 `TELEGRAM_ADMIN_CHAT_ID`(비면 `TELEGRAM_CHAT_ID`)의 **관리자 개인 chat** 으로만 `[새 대리인 신청]` 메시지(최소 항목: `활동명` · `이메일` · `지역: 대구 북구, 대구 중구` · `상태: ⏳ 검토 대기`)를 보내고 인라인 버튼 **`✅ 승인`**(`callback_data` `h_ok:<appId>`) · **`❌ 거절`**(`h_no:<appId>`)을 붙입니다. 봇 토큰·관리자 chat 이 없으면 조용히 스킵합니다.

- **승인(`h_ok:<appId>`)** — 웹훅 시크릿(`?tg_secret=`)과 관리자 개인 chat_id(`from.id`·`message.chat.id`) 검증을 통과한 콜백만 처리합니다. 같은 이메일의 `권한` 행(활성 helper > pending > 그 밖)을 `role=helper` · `active=TRUE` · `updatedAt` 로 바꾸고 40자 hex `helperToken` 을 발급(이미 유효한 토큰이 있으면 재사용)합니다. 알림 메시지는 `상태: ✅ 승인 완료` 로 다시 그리고 버튼을 지우며, 이어서 관리자 chat 으로 **전달용 메시지 1통**(`✅ {활동명}님 대리인 승인이 완료됐어요!` + `1) 전용 대리인 보드` `https://junghan1121.github.io/danggeun-buy-code/helper.html?k=<helperToken>` + `2) 텔레그램 알림 바로 연결` `https://t.me/daangnbaro_bot?start=<helperToken>` + `브라우저 알림 켜기` 안내)을 보냅니다. 관리자는 그 메시지를 대리인에게 그대로 전달하기만 하면 됩니다. 토큰은 관리자 텔레그램 메시지에만 나오고 공개 응답·`apply.html`·로그에는 남지 않습니다.
- **멱등성** — 같은 `h_ok` 를 다시 눌러도 `권한` 행 추가·토큰 재발급·전달용 메시지 재발송이 없습니다(토스트 `이미 승인된 신청이에요` · 메시지만 다시 그림). 거절된 신청을 승인하거나 거절을 다시 눌러도 마찬가지입니다.
- **거절(`h_no:<appId>`)** — `대리인신청` 상태를 `rejected`, 같은 이메일의 대기 행을 `role=rejected` · `active=FALSE` 로 바꾸고 메시지를 `상태: ❌ 거절됨` 으로 다시 그립니다(이미 승인된 신청은 거절되지 않음 · `already_approved`).
- **남용 방지** — 보이지 않는 허니팟 칸 `hp_field`(채워지면 저장·알림 없이 `{ok:true}`), 10분당 신청 `HELPER_APP_RATE_MAX`(10)건 제한, 전체 1,000행 상한, 같은 이메일의 대기/등록 중복 거절(`duplicate_apply`), `LockService` 직렬화.
- **배포** — Apps Script 소스를 붙여넣고 **새 버전 배포(다음 배포 버전 28)** 1회 + GitHub Pages(`apply.html` 포함, `main` 병합 뒤 자동 빌드). `callback_query` 는 이미 웹훅 `allowed_updates` 에 있어 v46/v48 이후 `setTelegramWebhook_()` 를 실행한 상태라면 **다시 실행할 필요 없습니다**(실행 적이 없으면 1회 실행). 새 스크립트 속성·Worker 재배포는 없습니다(`대리인신청` 탭은 첫 신청 때 자동 생성).
- **v52 승인 전달용 메시지 — 텔레그램 1탭 알림 연결 딥링크 추가** — `buildHelperForwardMessage_` 가 전용 보드 링크(`helper.html?k=<helperToken>`)와 함께 `2) 텔레그램 알림 바로 연결 (링크를 누르고 시작(Start) 한 번)` 줄에 `https://t.me/daangnbaro_bot?start=<helperToken>` 을 넣습니다. 봇 이름 상수 `TELEGRAM_BOT_USERNAME`·start 페이로드 상한 `TELEGRAM_START_TOKEN_RE`(24~64자)는 `helper.html` v55 의 `TG_BOT_USERNAME`·`TG_START_TOKEN_RE` 와 같은 값이고, 토큰이 64자를 넘으면 딥링크를 빼고 보드 링크만 보냅니다. 텔레그램을 안 쓰는 대리인용 `보드 상단 [브라우저 알림 켜기]` 안내 한 줄도 함께 보냅니다. 토큰은 관리자 텔레그램 메시지에만 나오고 응답·로그에는 남지 않습니다. **배포: Apps Script 새 버전 배포(버전 32) 1회만** 필요합니다(GitHub Pages·Worker·웹훅 재실행·새 스크립트 속성 없음).

**v52 승인 전달 메시지 예시** (토큰은 가짜 placeholder):
```
✅ 해운대토끼님 대리인 승인이 완료됐어요!

아래 전용 링크를 그대로 복사해서 해운대토끼님에게 보내 주세요.

1) 전용 대리인 보드
https://junghan1121.github.io/danggeun-buy-code/helper.html?k=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

2) 텔레그램 알림 바로 연결 (링크를 누르고 시작(Start) 한 번)
https://t.me/daangnbaro_bot?start=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

텔레그램을 안 쓰면 보드 상단 [브라우저 알림 켜기]를 누르면 돼요.
```

## 인증 — Google 로그인 + 서버 RBAC (v28·v29)

- `add`(구매자 요청 등록)만 공개입니다. `whoami`·`list`·`status`·`delete`는 **Google Sign-In ID 토큰(`id_token`)** 이 필요합니다.
- 토큰 검증(`verifyGoogleIdToken_`): `https://oauth2.googleapis.com/tokeninfo?id_token=…` 호출 → HTTP 200, `aud === GOOGLE_CLIENT_ID`, `iss`가 `accounts.google.com`/`https://accounts.google.com`, `email_verified` 참, `exp`(초) 미경과. 모두 통과해야 유효한 Google 토큰입니다. 토큰이 없거나 무효·만료·다른 앱 대상 → `{"ok":false,"error":"unauthorized"}`.
- 권한 판정(`getAuthContext`): 토큰의 이메일(소문자)로 `권한` 탭의 활성 행을 찾아 `{ email, role, name, regions }`를 만듭니다. 활성 행이 없거나 비활성이면 `ADMIN_EMAILS` 부트스트랩 관리자만 통과하고, 그 밖은 `{"ok":false,"error":"forbidden_email"}`(권한 명단·다른 사용자 행은 응답에 담지 않습니다).
- **PIN 인증은 v28에서 완전히 제거**했습니다. 예전 `pin` 파라미터를 보내도 `unauthorized`입니다(`id_token`이 없으므로 약한 PIN 우회 경로 없음).
- **v16 — 미니앱(피클) 관리자 전용 키 `adminKey`**: `whoami`·`list`·`status`·`delete`는 Google ID 토큰(`id_token`) 대신 `adminKey`(POST 본문 또는 GET 쿼리 파라미터)로도 인증할 수 있습니다. 스크립트 속성 `MINIAPP_ADMIN_KEY`(24자 이상)와 상수 시간 비교(`verifyMiniappAdminKey_`)로 일치할 때만 `{ email: 'miniapp-admin', role: 'admin', name: '관리자(미니앱)', regions: ['*'] }` 관리자 권한을 줍니다. 속성이 비어 있거나 짧으면 이 경로는 항상 거절되고, 키 값은 응답·로그에 담지 않습니다. `add`·`status_one` 공개 경로와 Google ID 토큰 인증은 그대로입니다.
- 설정 값은 모두 **Apps Script 프로젝트 설정 → 스크립트 속성**에만 둡니다(코드·HTML·저장소에 하드코딩 없음):
  - `GOOGLE_CLIENT_ID` — Google Cloud OAuth 2.0 **웹 클라이언트 ID**(공개 식별자). 승인된 JavaScript 원본: `https://junghan1121.github.io`. 클라이언트 보안 비밀번호는 쓰지 않습니다(GIS ID 토큰 흐름에는 필요 없음).
  - `ADMIN_EMAILS` — v29 관리자 부트스트랩 이메일(소문자 콤마 목록). 비어 있으면 `ALLOWED_EMAILS`를 대신 씁니다.
  - `ALLOWED_EMAILS` — v28 허용 명단. v29부터는 `ADMIN_EMAILS`가 비어 있을 때만 관리자 부트스트랩으로 쓰입니다(대리인은 `권한` 탭에 넣습니다).
  - `MINIAPP_ADMIN_KEY` — v16 미니앱(피클) 관리자 전용 키(24자 이상 랜덤 문자열). 값은 저장소·문서·코드에 적지 않고 스크립트 속성에만 둡니다.
  - `PUSH_SHARED_SECRET` — v38 Apps Script → Cloudflare Worker `POST /push/send` 호출에 쓰는 공유 기밀(`X-Push-Secret` 헤더). 값은 스크립트 속성과 Worker Secret에만 둡니다.
  - `VAPID_PUBLIC_KEY` — v38 공개 VAPID Public Key(P-256 uncompressed point, base64url 87자). `push_config`로 이 값만 공개로 내려줍니다. `VAPID_PRIVATE_KEY`·`VAPID_SUBJECT`는 Worker Secret에만 둡니다(Apps Script에는 두지 않음).
  - `TELEGRAM_BOT_TOKEN` · `TELEGRAM_CHAT_ID` — v39 텔레그램 봇 알림(BotFather 토큰, 단톡방/채팅 id). 둘 다 있어야만 발송하고 빈 값이면 no-op입니다. 저장소·문서에 값은 적지 않습니다.
  - `TELEGRAM_ADMIN_CHAT_ID` (v46, 선택) — 상태변경 콜백 버튼을 누를 수 있는 관리자 개인 chat id(쉼표 구분). 비어 있으면 `TELEGRAM_CHAT_ID` 를 씁니다. 양의 정수 개인 채팅만 허용합니다.
  - `TELEGRAM_WEBHOOK_SECRET` (v46) — 텔레그램 웹훅 URL 쿼리 시크릿(`?tg_secret=`), 16자 이상. `setTelegramWebhook_()` 가 없으면 자동 생성해 저장합니다. 값은 저장소·문서에 적지 않습니다.
  - `TELEGRAM_OPEN_SIGN_SECRET` (v48) — `open.html` 문의 중 자동 전환 서명(HMAC-SHA256) 키. 없으면 첫 알림 URL 생성 때 자동 생성해 저장하며 직접 설정할 필요는 없습니다(값은 저장소·문서에 적지 않습니다). 저장 실패 시 `TELEGRAM_WEBHOOK_SECRET` 로 폴백합니다.
  - `TG_NOTICE_<id>` · `TG_NOTICE_INDEX` (v48, 자동) — 발송한 텔레그램 알림 메시지의 `chat_id`·`message_id`·개인 전용 링크를 요청 id 별로 보관하는 내부 키(최근 200건 · 요청당 최대 6개).
- 공개 `helper.html`/`shared.js`에는 **OAuth 웹 클라이언트 ID**(공개 식별자)만 들어 있습니다. 클라이언트 보안 비밀번호·허용 이메일·개인 메일 주소는 저장소에 넣지 않습니다.

## API

**POST** — `Content-Type: text/plain;charset=utf-8` + 본문 JSON (preflight를 피하려고 text/plain 사용)

```json
{ "action": "whoami", "id_token": "<Google ID token>" }  또는  { "action": "whoami", "adminKey": "<미니앱 관리자 키>" }
→ { "ok": true, "email": "user@example.com", "role": "admin | agent", "name": "관리자 | 표시 이름", "regions": ["*"] | ["대구 수성구", "경북 경주시"], "radiusKm": 8 }
   (권한 없음 → forbidden_email, 토큰 문제 → unauthorized · 자기 정보만 내려줌)

{ "action": "list", "id_token": "<Google ID token>" }
→ { "ok": true, "count": 1, "items": [ { "id": "req_…", "code": "4827", "createdAt": "12/24 18:50", "ts": 1798105600000, "status": "waiting", "title": "…", "price": "25,000원", "image": "", "link": "https://…", "toRegion": "전북특별자치도 군산시 나운동", "tip": 3000, "fromRegion": "", "source": "buyer", "updatedAt": 1798105590538, "reason": "" } ], "serverTime": 1798105581743, "agents": [ { "name": "테스트 대리인", "role": "helper", "regions": ["대구 북구"], "radiusKm": 8, "active": true } ] }
   (admin 은 삭제 안 된 전체 · agent 는 담당 지역과 일치하는 항목만 서버에서 필터)
   (v42: `agents` 는 관리자(role=admin) 응답에만 — `권한` 탭 활성 role=helper 행을 { name, role, regions, radiusKm, active } 5개 필드로만 내려준다. email·helperToken·telegramChatId 는 절대 담지 않으며, helperToken 대리인 호출에는 `agents` 키가 아예 없다)

{ "action": "add",    "item": { "id": "req_…", "code": "4827", "ts": 1798105600000, "createdAt": "12/24 18:50", "title": "…", "price": "25,000원", "image": "", "link": "https://…", "toRegion": "…", "tip": 0, "fromRegion": "", "source": "buyer", "viewToken": "<20자 이상 토큰 · 생략 가능>" } }
→ { "ok": true, "id": "req_…", "code": "4827", "viewToken": "3f2c9a1b…(32자)" }
   (v32: 유효한 viewToken(20~64자)을 보내면 그대로 저장, 없거나 형식이 틀리면 서버가 Utilities.getUuid로 만든 32자 토큰을 써서 응답에 담는다. 같은 id 재전송은 duplicate:true이며 보낸 토큰이 저장된 토큰과 같을 때만 viewToken을 돌려준다)
{ "action": "status_one", "token": "<viewToken>" }
→ { "ok": true, "code": "4827", "title": "…", "toRegion": "…", "status": "waiting", "reason": "", "createdAt": "12/26 00:50", "updatedAt": 1798211400000 }
   (v32 · 공개 · 로그인 불필요 · 읽기 전용. viewToken이 일치하는 삭제되지 않은 요청 1건만 최소 필드로. 4자리 code·짧은/잘못된 토큰은 invalid_token, 없거나 삭제됨은 not_found)
{ "action": "status", "id_token": "<Google ID token>", "id": "req_…", "status": "closed", "reason": "무응답" }
   (admin 은 아무 요청 · agent 는 담당 지역과 일치하는 요청만 · 아니면 forbidden_region)
{ "action": "delete", "id_token": "<Google ID token>", "id": "req_…" }

{ "action": "helper_push_subscribe", "helperToken": "<helperToken> | id_token", "subscription": { "endpoint": "https://…", "keys": { "p256dh": "…", "auth": "…" } } }
→ { "ok": true, "subscribed": true }                 (v51 · helper.html 전용 · helperToken 은 활성 role=helper 행만 상수 시간 비교 · adminKey 불가 · 푸시구독 탭 email 기준 upsert · 응답에 토큰·키 없음)
{ "action": "helper_push_unsubscribe", "helperToken": "<helperToken> | id_token", "endpoint": "https://…" }
→ { "ok": true, "unsubscribed": true }               (v51 · 인증된 본인 email + endpoint 행만 삭제)
   (admin 전용 · agent 는 forbidden_role)

{ "action": "push_config" }
→ { "ok": true, "publicKey": "<VAPID Public Key>" }   (공개 · 로그인 불필요 · 공개 키만)
{ "action": "push_subscribe", "id_token": "<Google ID token>", "subscription": { "endpoint": "https://…", "keys": { "p256dh": "…", "auth": "…" } } }
→ { "ok": true, "subscribed": true }                 (Google ID 토큰 필수 · adminKey 불가 · 허용 명단만 · 같은 email+endpoint upsert)
{ "action": "push_unsubscribe", "id_token": "<Google ID token>", "endpoint": "https://…" }
→ { "ok": true, "unsubscribed": true }               (그 email+endpoint 행 삭제)
   (허용되지 않는 호스트·형식 → invalid_subscription)

{ "action": "buyer_push_subscribe", "tokens": ["<viewToken>", "…"], "subscription": { "endpoint": "https://…", "keys": { "p256dh": "…", "auth": "…" } } }
→ { "ok": true, "subscribed": true, "count": 1 }     (v43 · 공개 · 로그인 불필요 · 삭제되지 않은 요청의 viewToken 만 저장 · count = 저장한 토큰 수)
   (유효 토큰 없음 → invalid_token · endpoint/키 형식 오류 → invalid_subscription)
{ "action": "buyer_push_unsubscribe", "endpoint": "https://…" }
→ { "ok": true, "unsubscribed": true }               (v43 · 공개 · 그 endpoint 행 모두 삭제)

{ "action": "mark_asking", "id": "req_…", "sig": "<hex32>" }
→ { "ok": true, "id": "req_…", "status": "asking", "changed": true }
   (v48 · 공개 · 로그인 불필요 · open.html 이 sendBeacon/keepalive fetch 로 자동 호출. 그 id 전용 HMAC 서명 필수 · waiting 일 때만 asking 으로 바꾸고 알림 메시지를 editMessageText 로 갱신. 이미 asking/opened/closed 면 { ok:true, skipped:true, status } · 서명 누락 invalid_request · 위조/다른 id forbidden_sig · 없는/삭제 요청 not_found)
```

{ "action": "helper_apply", "name": "북구토끼", "email": "helper@example.com", "region1": "대구 북구", "region2": "대구 중구", "hp_field": "" }
→ { "ok": true, "received": true }
   (v50 · 공개 · 로그인 불필요 · apply.html 이 직접 호출. 성공 시 `대리인신청` 탭 기록 + `권한` 대기 행(role=pending · active=FALSE · 토큰 없음) + 관리자 개인 텔레그램 알림(✅ 승인 h_ok:<appId> / ❌ 거절 h_no:<appId>). 실패: invalid_name · invalid_email · invalid_region(region2 가 있는데 형식이 틀려도 거절) · duplicate_apply · rate_limited · full · busy. 예전 필드 `region`(한 곳)·`regions`(목록·쉼표 문자열)도 받습니다. 허니팟 hp_field 가 채워지면 저장·알림 없이 { ok:true, received:true })

**GET** `?action=list&id_token=…[&callback=fn]` (예전 호출 호환·JSONP 폴백 — `id_token` 없으면 `unauthorized`, 응답 범위는 POST `list`와 같음)

**GET** `?action=status_one&token=<viewToken>[&callback=fn]` (v32 · 공개 단건 상태 조회 — 로그인 불필요, 응답은 POST `status_one`과 같고 `callback`을 붙이면 JSONP)

**GET** `?action=push_config[&callback=fn]` (v38 · 공개 · VAPID Public Key만)

**GET** `?action=mark_asking&id=<id>&sig=<hex32>` (v48 · 공개 · 서명 검증 후 waiting → asking — POST 와 같은 동작)

**v39 추가** — `helperToken`을 `id_token` 자리에 넣어 `whoami`·`list`·`status`·`push_subscribe`·`push_unsubscribe`·`helper_push_subscribe`·`helper_push_unsubscribe`를 부를 수 있습니다(GET `list`는 `?action=list&helperToken=…`). `DELETE`·`helper_token`은 `forbidden_role`. 예: `{ "action":"whoami", "helperToken":"<24자 이상>" }` → `{ ok:true, email, role:"agent", name, regions, radiusKm, via:"helperToken" }`

- `callback=함수명`을 붙이면 JSONP(`fn({...});`)로도 응답합니다. (CORS가 막히는 환경용 예비 경로)
- 응답 헤더에 `Access-Control-Allow-Origin: *` 가 붙어 GitHub Pages에서 바로 `fetch` 가능합니다.

- `status` 요청의 `reason`은 선택 필드입니다. `무응답` · `거절` · `판매 완료` · `기타` · (v41 자동 감지) `당근 판매완료 자동 감지` · `당근 게시글 삭제 자동 감지` 또는 `""`(해제)만 허용하고, 그 밖의 값은 `invalid_item`으로 거절합니다. `reason`을 생략하면 `closed`일 때 기존 값을 유지합니다.
- 목록 응답의 각 item에는 `reason`(없으면 `""`)이 함께 옵니다.

응답: `{"ok":true,…}` / `{"ok":false,"error":"unauthorized|forbidden_email|forbidden_role|forbidden_region|invalid_item|invalid_token|duplicate_code|not_found|full|rate_limited|busy|unknown_action|server_error"}` / `{"ok":true,"duplicate":true}` (이미 같은 id가 있으면 덮어쓰지 않음)

## 새 요청 알림 — v35.1 카톡·메일 제거 → v38 웹 푸시(대리인)

v35.1에서 카카오톡 '나에게 보내기' + 이메일 알림은 모두 제거했습니다(`notifyNew_`·`MailApp`·카카오 메모 발송 코드와 스크립트 속성 `NOTIFY_TO`·`KAKAO_*`는 쓰지 않음). v38부터는 `action:"add"` 완료 시 담당 대리인·관리자에게 **웹 푸시**를 보내고, v39부터는 같은 시점에 **텔레그램 봇 알림**도 보냅니다(설정 시): `pushRecipientEmails_`(권한 탭 active=1 + 부트스트랩 관리자, admin은 전체 · agent는 `matchesRegions_` 반경 8km/문자열 매칭) → `푸시구독` 탭에서 구독 조회 → Cloudflare Worker `POST /push/send`에 `X-Push-Secret` + `{ subscriptions, payload:{ title, body, url, tag } }` 전송(`muteHttpExceptions: true`, 실패해도 `add`는 그대로 성공). 만료 구독(`expiredEndpoints`)은 자동 정리합니다. 텔레그램은 `notifyTelegram_` → `findAssignedHelper_`(담당 대리인 이름·거리) → `telegramTargets_` → `sendTelegramMessage_` 순서입니다.

## 안전장치 (Code.gs)

- 필드 길이·형식 검증: `id` `^[A-Za-z0-9_-]{4,48}$`, `code` `^[A-Za-z0-9]{2,12}$`, 상태 화이트리스트, `tip` 0~100000, `title` 120자·`toRegion` 60자·URL 500자 제한, URL·이미지는 `https://`만.
- 중복: 같은 `id` 재전송은 `duplicate:true`로 무시(덮어쓰지 않음), 같은 `code`의 다른 요청은 `duplicate_code`로 거절.
- 남용: 살아 있는 행 2,000개 상한, 10분당 신규 80건 제한, `LockService`로 쓰기 직렬화. `add`의 `item.ts`가 `now - 10분`보다 오래됐거나 `now + 1분`보다 미래면 서버 시각으로 강제.
- 권한: v29 — 모든 보호 엔드포인트가 서버에서 역할·담당 지역을 판단합니다(화면 숨김은 표시용일 뿐). `list`는 agent에게 담당 지역 요청만 내려주고, `status`는 담당 지역 밖 요청을 `forbidden_region`으로 거절하며, `delete`는 관리자 전용(`forbidden_role`)입니다.
- 개인정보(전화번호·카톡 ID·실명)는 받지 않는 현재 설계 그대로. 저장되는 것은 상품·지역·수수료 정보뿐입니다.
- 공개 엔드포인트이므로 누구나 `add`로 요청을 등록할 수 있습니다(목록 조회·상태 변경·삭제는 Google 로그인 + 권한 탭 필요). 민감 정보를 넣지 말고, 이상 요청이 보이면 관리자가 시트에서 해당 행의 `deleted`를 `1`로 바꾸면 목록에서 사라집니다.

## 프런트 동작 (`shared.js` · `index.html` · `helper.html`)

- 구매자: `바로구매 요청하기` → 로컬 저장(`dgr_item_<id>`) 후 `Dgr.pushAdd()`가 시트로 POST. 실패해도 로컬 발급·안내는 그대로 동작하고, `pendingSync`로 남아 다음 방문 때 `flushPending()`이 다시 보냅니다. 구매자 페이지는 `action:"list"`를 부르지 않습니다.
- **v50 구매자 결과 알림 받기**: `내 요청` 헤더 오른쪽 슬림 버튼 **`🔔 결과 알림 받기`** → 알림 권한 요청 → `push_config` 공개키로 `pushManager.subscribe()` → 이 기기 `localStorage`의 요청 `viewToken` 목록(최대 5개, `?t=`로 열었으면 그 토큰 포함)을 `buyer_push_subscribe`로 저장합니다. 이미 허용+구독된 기기는 **`🔔 알림 켜짐`** 으로 표시하고 토큰 목록이 바뀌면 조용히 다시 upsert합니다. 다시 누르면 `buyer_push_unsubscribe` + `subscription.unsubscribe()`. 아이폰 사파리 탭(비-standalone)에서는 버튼 대신 `아이폰은 공유 → 홈 화면에 추가 후 알림을 받을 수 있어요.` 1줄 안내만 보입니다. `sw.js`는 같은 사이트 경로(`?t=` 조회 링크 등) 또는 `https` 당근 상품 URL만 열고, 그 밖의 주소는 `helper.html`로 대체합니다.
- **v32 구매자 실시간 상태·전용 조회 링크**: 요청을 저장할 때 `Dgr.generateViewToken()`(crypto.getRandomValues, 24~32자)으로 만든 `viewToken`을 항목(`dgr_item_<id>`)에 함께 저장하고 `add`로 보냅니다(응답의 `viewToken`이 다르면 그 값으로 맞춤). 구매자 페이지는 `list`를 부르지 않고, `viewToken`이 있는 `내 요청`(대기·문의 중, 또는 최근 1시간 내 바뀐 최종 상태)을 화면이 보일 때만 10초마다 `status_one`으로 최대 5건까지 확인해 상태 배지를 바로 갱신합니다. `대기`/`문의 중` → `opened`가 되면 토스트 `바로구매가 열렸어요! 당근 앱에서 결제 후 구매코드 [XXXX]를 보내 주세요`와 초록 강조가 뜹니다. 발급 배너의 `조회 링크 복사`는 `https://junghan1121.github.io/danggeun-buy-code/?t=<viewToken>`을 클립보드에 복사합니다. 이 링크로 열면(localStorage가 비어 있어도) 맨 위 `내 요청 상태` 카드가 `status_one`으로 그 요청 1건만 보여 주고 10초마다 자동 확인하며, 토큰이 잘못됐거나 삭제된 요청이면 `요청을 찾을 수 없어요. 삭제됐거나 주소가 잘못됐을 수 있어요.`를 보여 줍니다.
- **v23 중복 코드 자동 재발급**: `add`가 `duplicate_code`를 돌려받으면 기존·실패 코드를 뺀 다른 4자리 코드(`1000~9999`)로 **최대 3회** 자동 재발급·재전송하고, 성공하면 발급 배너(코드·1/2/3단계)·멘트·`localStorage` 항목을 새 코드로 갱신하며 `코드 중복으로 새 코드로 발급되었어요` 토스트를 띄웁니다. 3회 재발급까지 모두 겹치면 `pendingSync=false`로 멈추고 `코드가 계속 겹쳐 시트에 등록하지 못했어요. 잠시 후 다시 요청해 주세요.` 안내를 표시합니다(영구 재시도 없음).
- 대리인(v28·v29): Google Identity Services(`https://accounts.google.com/gsi/client`)의 `Google 계정으로 로그인` 버튼으로 로그인하고, 받은 ID 토큰을 `whoami` → `list`로 서버 확인한 뒤에만 보드를 엽니다. 확인 전에는 요청 카드·시트 데이터를 그리지 않습니다. ID 토큰은 `sessionStorage`(`dgr_google_id_token`)에만 보관하며(탭을 닫으면 사라짐) 만료되면 `로그인이 만료됐어요. 다시 로그인해 주세요.` 안내와 함께 잠금 화면으로 돌아갑니다. `forbidden_email`이면 `접근 권한이 없는 계정입니다. 관리자에게 이메일 등록을 요청해 주세요.` + `다른 계정으로 로그인` 버튼, 헤더의 계정 버튼(`로컬파트 · 로그아웃`)으로 로그아웃합니다.
  - **v39 전용 링크 모드**: URL에 `?k=<helperToken>`이 있으면 Google 로그인 없이 `helperWhoami` → `syncPull`로 바로 엽니다. 상단 배지 는 `대리인 전용 링크 · 이름`, 로그아웃 버튼은 숨기고, 무효 토큰이면 `접근 권한이 없거나 만료된 전용 링크입니다.` + `Google 로그인으로 열기` 링크를 보여 줍니다. `shared.js`의 `setHelperToken`으로 모드를 켜면 `syncPull`·`pushStatus`·`flushPending`이 `id_token` 대신 `helperToken`을 보내고 `pushDelete`는 `forbidden_role`로 막습니다.
  - **v17·v56 웹 푸시**: 로그인 후 상단 신원 줄에서 `텔레그램 알림 연결` 바로 옆에 **`브라우저 알림 켜기` / `브라우저 알림 켜짐`** 버튼이 보입니다(상태 `data-state`: `off`·`on`·`denied`·`unsupported`·`ios`). 권한이 거부되면 비활성 **`브라우저 알림 꺼짐`** + `알림 권한이 거부돼 있어요. 브라우저 설정에서 이 사이트의 알림을 허용해 주세요.`, 지원하지 않는 브라우저는 `이 브라우저에서는 브라우저 알림을 지원하지 않아요.` 안내만 보입니다. 누르면 `manifest.json`·`sw.js` 서비스 워커를 등록하고 `push_config`의 공개키로 `pushManager.subscribe()` → **`helper_push_subscribe`**(v51 · 구버전 Script 면 `unknown_action` → `push_subscribe` 폴백)로 구독을 저장합니다. 끌 때는 `helper_push_unsubscribe` + `subscription.unsubscribe()`입니다. 아이폰 사파리 탭처럼 홈 화면 추가 전에는 `아이폰은 공유 → 홈 화면에 추가 후 켜실 수 있어요.` 1줄 안내만 보여 줍니다. `sw.js`는 `push` 이벤트의 JSON(`title`·`body`·`url`·`tag`)으로 알림을 띄우고, 누르면 `helper.html` 탭을 포커스/열기만 합니다(캐시·오프라인 fetch 없음).
  - **v29 화면**: `whoami` 응답의 `{ email, role, name, regions }`을 메모리에만 두고 화면을 가릅니다. `admin`은 `관리자` 배지 + 전체 보드(삭제·`👥 대리인 관리`·`배정 가능` 칩·카톡 전달·상태/사유·구매자 안내). `agent`는 `대리인` 배지 + `담당 지역: …` pill + 보드에서 **`이 요청 삭제`·`👥 대리인 관리` 패널·`배정 가능` 칩을 숨기고**, 담당 지역과 일치하는 요청만 표시합니다(`Dgr.matchesRegions` — 서버 규칙의 화면용 사본). 담당 지역에 요청이 없으면 `아직 …에 들어온 요청이 없어요.` 빈 화면을 보여 줍니다. `forbidden_role`·`forbidden_region` 응답은 안내 문구를 띄우고 기기 값을 서버 값으로 되돌립니다.
  - 다른 기기에서 온 항목은 `fromSync: true`로 저장되어 카드에 **`다른 기기`** 배지가 붙습니다.
  - 상태 변경·삭제는 로컬에 먼저 반영하고 `pushStatus()`·`pushDelete()`가 `id_token`과 함께 시트에도 반영합니다.
  - 시트에 연결하지 못하면 `시트에 연결하지 못했어요 · 이 기기 저장만 보여요` 안내와 함께 로컬 데이터만으로 동작합니다.
- 구매자 페이지의 `내 요청`은 이 기기에서 올린 요청만 보여 줍니다(다른 기기/다른 사람 요청의 코드가 새어 보이지 않게 `fromSync` 항목 제외).

## v54 (배포 대기 · 다음 배포 버전 34) — 텔레그램 웹훅 멱등성 · 알림 미연결 대리인 경고 · 안내문 문구 통일

2027-01-02 AI 팀 점검 Top 3 반영분입니다. Worker 재배포 + Apps Script 새 버전 배포 + `setTelegramWorkerWebhook_()` 실행을 함께 묶습니다.

- **update_id 중복 차단(600초)** — `handleTelegramCallback_`·`handleTelegramMessage_` 가 웹훅 시크릿(`?tg_secret=`) 검증을 통과한 요청만 `CacheService.getScriptCache()` 에 `dgr_tg_update_<update_id>` 를 TTL 600초로 기록합니다. 같은 `update_id` 가 10분 안에 다시 오면(텔레그램 재시도 등) 시트·텔레그램을 건드리지 않고 `{ ok:true, duplicate:true }` 를 바로 돌려줍니다. `update_id` 가 없거나 CacheService 를 쓸 수 없으면 중복 차단만 건너뛰고 평소대로 처리하며, 시크릿이 틀려 거절된 요청은 캐시에 남기지 않습니다.
- **`helper_resend_tg` 30초 쿨다운** — 같은 이메일(소문자 정규화)로 발송이 **성공**한 뒤 `dgr_tg_resend_<email>` 을 30초 TTL 로 기록합니다. 그 안에 다시 요청하면 발송하지 않고 `{ ok:false, error:'cooldown', retryAfterSec:30 }` 을 돌려줍니다. `not_connected`·`no_token`·`not_configured` 같은 실패는 쿨다운을 채우지 않습니다.
- **[알림 미연결 대리인 배정] 폴백 경고** — `add_` 로 새 요청이 들어올 때 담당 지역·반경이 일치하는 활성 `role=helper` 중 `권한` 탭 `telegramChatId` 도 없고 `푸시구독` 탭 구독도 없는 대리인이 있으면, 관리자 개인 텔레그램(`TELEGRAM_ADMIN_CHAT_ID`, 비면 `TELEGRAM_CHAT_ID`)으로 경고 1통을 보냅니다. 문구에는 활동명·구매코드·지역만 넣고 이메일·토큰·chat id 는 넣지 않습니다. 봇 토큰·관리자 chat 이 없거나 발송이 실패해도 `add` 응답은 그대로 성공합니다.
- **`buildHelperForwardMessage_` 문구 통일** — `보드 상단 [브라우저 알림 켜기]` → `보드 하단 [브라우저 알림 켜기]` (helper.html v60+ 실제 위치 · `buildHelperOnboardingMessage_` 와 같은 문구).
- **`setTelegramWorkerWebhook_()`** — 텔레그램 `setWebhook` 을 Cloudflare Worker `https://danggeun-meta-proxy.faction-ami.workers.dev/tg-webhook` 으로 등록합니다. `secret_token` = 스크립트 속성 `TELEGRAM_WEBHOOK_SECRET`(16자 이상, 없으면 자동 생성) → 텔레그램이 `X-Telegram-Bot-Api-Secret-Token` 헤더로 보내고, Worker 가 같은 값(Worker Secret `TELEGRAM_WEBHOOK_SECRET`)을 검증한 뒤 `/exec?tg_secret=<같은 값>` 으로 전달합니다. `allowed_updates` 는 `['callback_query','message']`, `drop_pending_updates: true`. 기존 `setTelegramWebhook_()`(직접 `/exec` 등록)은 폴백용으로 남아 있습니다.

**배포 순서(병합 뒤)**: ① Worker 에 Secret `TELEGRAM_WEBHOOK_SECRET`(스크립트 속성과 같은 값) 추가 → ② Worker 코드 재배포 → ③ Apps Script `Code.gs` 붙여넣고 새 버전 배포(버전 34) → ④ 편집기에서 `setTelegramWorkerWebhook_()` 1회 실행 → ⑤ 텔레그램에서 테스트 요청/버튼으로 확인. 두 배포는 순서가 앞뒤로 바뀌어도 문제없지만, `setTelegramWorkerWebhook_()` 는 Worker 와 Apps Script 가 모두 새 버전일 때 실행하세요.

## 수정·재배포 방법

1. Apps Script 편집기에서 `Code.gs`를 고치고 **Ctrl+S**(저장).
2. **배포 → 배포 관리 → 연필(수정) → 버전: `새 버전` → 배포**. (같은 배포이므로 `/exec` URL은 그대로)
3. `shared.js`의 `dgr_sync_config.endpoint`를 바꾸면 새 배포 URL로 바로 전환됩니다.
4. 프런트(`shared.js`·`index.html`·`helper.html`)를 고치면 두 HTML의 `shared.js?v=…` 캐시버스터도 함께 올립니다.
5. v38 웹 푸시를 새로 붙일 때: 같은 Cloudflare Worker(`danggeun-meta-proxy`)에 Worker Secret `PUSH_SHARED_SECRET`·`VAPID_PUBLIC_KEY`·`VAPID_PRIVATE_KEY`·`VAPID_SUBJECT`(`mailto:…`)를 넣고 Apps Script 스크립트 속성에 `PUSH_SHARED_SECRET`·`VAPID_PUBLIC_KEY`를 같은 값으로 넣습니다. 비밀값은 저장소·문서·로그에 적지 않습니다.
6. v43 구매자 푸시: **Apps Script 새 버전 배포(버전 22) 1회만** 하면 됩니다. Worker 재배포·새 스크립트 속성·새 시트 수동 생성은 필요 없습니다(`구매자푸시` 탭은 첫 구독 때 자동 생성). v44 텔레그램 멘트·브리지 버튼도 같은 앱스 스크립트 소스 변경이므로 **새 버전 배포 1회로 함께 반영**됩니다. v44는 추가로 GitHub Pages 에 `open.html`·`shared.js`(v44) 가 올라가야 브리지 버튼이 동작합니다(`main` 병합 뒤 자동 배포 · Worker 재배포 불필요). v45 텔레그램 본문 멘트 블록 제거도 같은 Apps Script 소스 변경이므로 **새 버전 배포(버전 24) 1회**로 반영됩니다(Worker·GitHub Pages 재배포 불필요). v46 텔레그램 상태변경 버튼은 **Apps Script 새 버전 배포(버전 25) 1회 + 편집기에서 `setTelegramWebhook_()` 1회 실행**이 필요합니다(Worker·GitHub Pages 재배포 불필요 · 새 시트 없음 · 시크릿은 자동 생성). v48 `open.html` 자동 문의 중 전환은 **Apps Script 새 버전 배포(버전 28) 1회 + GitHub Pages(`open.html`) 반영**이 **모두** 필요합니다(Worker 재배포 불필요 · 새 시트 없음 · `TELEGRAM_OPEN_SIGN_SECRET` 는 자동 생성). 병합 후 GitHub Pages 배포가 끝나야 버튼의 `open.html?…&id=&sig=` 주소가 새 버전으로 열립니다. v50 대리인 자동 신청은 **Apps Script 새 버전 배포(다음 배포 버전 28) 1회 + GitHub Pages(`apply.html`) 반영**이 필요합니다(새 스크립트 속성·Worker 재배포 없음 · `대리인신청` 탭 자동 생성 · `callback_query` 는 이미 등록돼 있어 `setTelegramWebhook_()` 재실행 불필요). v49 텔레그램 `/start <helperToken>` 자동 연결은 **Apps Script 새 버전 배포(다음 배포 버전 28) 1회 + 편집기에서 `setTelegramWebhook_()` 1회 재실행**(`allowed_updates` 에 `message` 추가) + GitHub Pages(`helper.html` v55) 반영이 필요합니다(Worker 재배포 불필요 · 새 스크립트 속성 없음 · `권한` J열 `telegramChatId` 머리글은 첫 연결 때 자동 생성). v51 대리인 전용 웹 푸시 구독 액션(`helper_push_subscribe`·`helper_push_unsubscribe`)은 **Apps Script 새 버전 배포(다음 배포 버전 28) 1회**로 v50 과 함께 반영되고 GitHub Pages(`helper.html` v56) 반영이 필요합니다(새 스크립트 속성·새 시트·Worker 재배포 없음 · 구버전 Script 에서는 `unknown_action` → 기존 `push_subscribe` 로 자동 폴백).

## 한계 / 주의

- 익명 공개 쓰기(`add`)와 공개 단건 읽기(`status_one`, v32 — 20자 이상 추측 불가 `viewToken`이 있어야 그 1건만, 최소 필드)입니다. 스크립트 검증·상한·Google 로그인 + 권한 탭(v29: list·status·delete·whoami)으로 보호하지만 구매자 등록에는 계정 인증이 없습니다.
- Apps Script 무료 계정 쿼터: 스크립트 실행 시간 90분/일, 트리거 20개/일, `UrlFetchApp` 호출 약 2만 회/일. 요청 수십~수백 건 규모의 테스트용에는 충분합니다.
- 구매자 1명이 화면을 계속 열어 두면 10초마다 `status_one`이 최대 5건(페이지당 최대 5회/10초) 호출됩니다. 숨김·오프라인일 때는 건너뛰고, 최종 상태로 바뀐 요청은 1시간 뒤 확인을 멈춥니다.
- Apps Script 응답은 평균 0.5~2초 걸립니다(첫 요청은 더 느릴 수 있음 · 토큰 검증 1회 호출 포함). 그래서 구매자 화면은 시트 응답을 기다리지 않고 로컬 발급을 먼저 합니다.
- 코드 4자리(`1000~9999`)는 무작위 발급 후 서버가 중복 코드를 거절합니다. v23부터 `duplicate_code`면 구매자 화면이 다른 코드로 최대 3회 자동 재발급해 다시 보내고, 그래도 겹치면 자동 재시도를 멈추고 수동 재시도 안내를 보여 줍니다.
- Google OAuth 앱이 `테스트 중`이면 테스트 사용자(최대 100명)만 로그인할 수 있습니다. 외부 사용자를 늘리려면 Google Cloud 콘솔의 대상/브랜딩 설정과 게시(검증) 절차가 필요합니다.
