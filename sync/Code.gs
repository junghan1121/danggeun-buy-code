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
 *   { action: "whoami", id_token | adminKey }                     → { ok:true, email, role, name, regions, radiusKm }
 *   { action: "list",   id_token | adminKey }                     → { ok, count, items:[...], serverTime, agents? }
 *                                                              (v42: agents 는 관리자 응답에만 — 권한 탭 활성 helper 의 { name, role, regions, radiusKm, active } 만)
 *   { action: "status", id_token | adminKey, id, status, reason? }   status ∈ waiting | asking | opened | closed
 *                                                reason(선택, 거절 사유) ∈ 무응답 | 거절 | 판매 완료 | 기타 | ""
 *   { action: "delete", id_token | adminKey, id }                 (관리자 전용)
 *   { action: "buyer_push_subscribe", tokens: [viewToken...], subscription: { endpoint, keys } }   (v43 · 공개 — 삭제되지 않은 요청의 viewToken 보유자만)
 *   { action: "buyer_push_unsubscribe", endpoint }                                              (v43 · 공개 — 그 endpoint 구독 삭제)
 *   (v16: adminKey 가 유효하면 Google ID 토큰 없이 관리자로 인증 · 응답에 키 값은 절대 담지 않음)
 *
 * v21: 시트 맨 끝 P열 reason(거절 사유) 추가 — 기존 15열 순서·데이터는 그대로.
 * v28: 관리자 PIN 인증 제거 — Google Sign-In ID 토큰(id_token) 검증(tokeninfo: HTTP 200 · aud · iss · email_verified · exp).
 *      GOOGLE_CLIENT_ID 는 스크립트 속성(PropertiesService.getScriptProperties())에만 저장하고 하드코딩하지 않는다.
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
 * v35.1: 카카오톡 '나에게 보내기' + 이메일 알림 모두 제거 (새 요청은 시트·관리자 보드에서 확인).
 * v37: 동네 최대 2곳 + 반경 8km 직선거리(Haversine) 자동 배정 — 기존 regions 문자열 매칭 100% 유지 +
 *      주요 시/도·구/군/시 중심 좌표(REGION_COORDS_)로 8km 이내 자동 일치. `권한` 탭에 radiusKm 열(선택)이
 *      있으면 그 값을, 없으면 기본 8km 를 쓴다(시트 구조 변경 0).
 * v16: 미니앱(피클) 관리자 인증 — 스크립트 속성 MINIAPP_ADMIN_KEY(24자 이상).
 *      list · status · delete · whoami 에서 adminKey(POST 본문 또는 GET 쿼리)가
 *      verifyMiniappAdminKey_ 를 통과하면 { email:'miniapp-admin', role:'admin', name:'관리자(미니앱)', regions:['*'] }
 *      로 인증한다. add · status_one 공개 경로와 Google ID 토큰(id_token) 인증은 그대로다.
 *      키 값은 어떤 응답·로그에도 담지 않는다.
 * v38 (배포 v17): 대리인 웹 푸시 알림
 *      - 새 시트 탭 `푸시구독`(email | endpoint | p256dh | auth | updatedAt)을 없을 때만 만든다.
 *      - push_config(공개): 공개 VAPID Public Key만 돌려준다(스크립트 속성 VAPID_PUBLIC_KEY).
 *      - push_subscribe / push_unsubscribe: Google ID 토큰 인증 + 허용 명단(권한 활성 또는 ADMIN/ALLOWED_EMAILS)만 허용.
 *        같은 email+endpoint 는 upsert, 해제 시 그 행을 삭제한다.
 *      - add 완료 시: 반경 8km·담당 지역 매칭(matchesRegions_)으로 담당 대리인·관리자를 고르고,
 *        그들의 푸시구독으로 Cloudflare Worker POST /push/send 를 호출(X-Push-Secret)한다.
 *        만료 구독(404/410)은 푸시구독 탭에서 자동 정리한다.
 *        발송 실패는 add 응답에 절대 영향을 주지 않는다(모두 try/catch).
 *      - 비밀값(PUSH_SHARED_SECRET, VAPID_PRIVATE_KEY)은 스크립트 속성/Worker Secret에만 저장한다.
 * v39 (배포 v18): 대리인별 전용 링크(?k=helperToken) + 텔레그램 봇 새 요청 알림
 *      - 시트 `권한` 탭 I열 helperToken(24자 이상 URL-safe)을 자동 보장하고, helperToken 이 오면
 *        role=helper · active=1 · 토큰 일치(상수 시간 비교)일 때만 그 대리인으로 인증한다(role=admin 행 토큰은 절대 거부).
 *        허용 액션: whoami · list(담당 regions+radiusKm 만) · status(담당 요청만) · push_subscribe/push_unsubscribe.
 *        delete · helper_token 같은 관리자 전용 액션은 무조건 forbidden_role.
 *      - helperToken 은 응답(whoami·list)에 절대 담지 않는다. 시트에서 지우거나 active=0 이면 즉시 차단.
 *      - add 완료 시 스크립트 속성 TELEGRAM_BOT_TOKEN · TELEGRAM_CHAT_ID 가 모두 있으면 텔레그램 봇 sendMessage 로
 *        [새 바로구매 요청] 알림(본문에 탭-투-복사 표준 멘트 블록 · v44부터 인라인 버튼 2개: 멘트 복사 · 상품 열기 / 대리인 보드 열기)을 보낸다.
 *        미설정이면 조용히 스킵(no-op). 공용 단톡방 알림에는 helperToken 이 든 개인 전용 링크를 절대 넣지 않는다.
 *      - 관리자 전용 액션 helper_token / helper_token_revoke (Google 관리자 또는 adminKey)
 *        · 편집기 수동 함수 generateHelperToken · revokeHelperToken · testTelegramNotify.
 * v42: 관리자 보드 '실제 배정' 동기화
 *      - whoami 응답에 radiusKm(숫자, 기본 8)을 항상 포함한다(대리인·관리자 공통).
 *      - list 응답은 role==='admin' 일 때만(helperToken 대리인 호출에는 절대 없음) `agents` 배열을 함께 내려준다.
 *        `권한` 탭의 활성(active=1)·role=helper 행을 { name, role, regions, radiusKm, active } 로만 추린다.
 *        개인정보·비밀 보호를 위해 email · helperToken · telegramChatId 는 절대 담지 않는다.
 * v41 (배포 v20): 당근 매물 상태(판매완료·삭제) 자동 감지 — checkListingStatusesNow (시간 기반 트리거 30분)
 *      - 공개 매물 페이지(https://www.daangn.com/articles/{id}) HTML 의 본문 "product":{...} JSON 안
 *        status(Ongoing | Reserved | Closed)만 읽는다. 연관 상품의 Closed/Reserved 는 보지 않는다.
 *      - Closed → status 'closed' + reason '당근 판매완료 자동 감지' · HTTP 404/명확한 삭제 문구 →
 *        status 'closed' + reason '당근 게시글 삭제 자동 감지' · updatedAt 갱신.
 *      - Reserved 는 자동 종료하지 않고 Ongoing·오류·파싱 불확실도 아무것도 바꾸지 않는다.
 *      - 1회 최대 20건 · 요청 간 350ms 대기 · 실제로 종료된 건이 있을 때만 텔레그램 1통(버튼 1개).
 * v43 (배포 v22): 구매자 웹 푸시 결과 알림
 *      - 새 시트 탭 `구매자푸시`(viewToken | endpoint | p256dh | auth | updatedAt)를 없을 때만 만든다(수동 헬퍼 ensureBuyerPushSheet).
 *      - buyer_push_subscribe(공개, 로그인 불필요): body.tokens(최대 5개 viewToken) 중 삭제되지 않은 실제 요청과 일치하는 것만 저장.
 *        같은 viewToken+endpoint 는 upsert, 요청(토큰)당 최대 5대 기기, 전체 2000행 상한. 유효 토큰이 없으면 invalid_token.
 *      - buyer_push_unsubscribe(공개): endpoint 구독 행을 모두 삭제한다.
 *      - status 로 상태가 opened(바로구매 열림) 또는 closed(거절됨)로 '바뀔 때만' 그 요청의 viewToken 구독자에게
 *        기존 Cloudflare Worker POST /push/send(X-Push-Secret)로 1회 발송한다(열림/거절 문구·url 은 ?t=<viewToken> 조회 링크).
 *        발송 실패·만료 구독 정리는 모두 try/catch 로 격리되어 상태 저장 응답은 절대 실패하지 않는다.
 * v44: 텔레그램 새 요청 알림 — 표준 멘트 탭-투-복사 블록 + '멘트 복사 · 상품 열기' 브리지 버튼
 *      - 메시지 본문 아래에 shared.js buildMent 와 같은 표준 멘트([제목] · [예약중-{구매코드}])를 <pre> 블록으로 넣는다(HTML 이스케이프).
 *      - '멘트 복사 · 상품 열기' 버튼은 open.html?u=<당근 상품 URL>&code=<코드>&title=<상품명> 으로 연결한다
 *        (유효한 https daangn.com URL 일 때만 · 아니면 버튼 1개만 유지 · open.html 은 호스트 화이트리스트로 오픈 리다이렉트 차단).
 *      - 기존 '대리인 보드 열기' 버튼은 그대로 나란히 둔다(공용 방에는 helperToken 금지).
 * v45: 텔레그램 본문의 '멘트 (탭해서 복사):' + <pre>…</pre> 블록 제거(아래 '멘트 복사 · 상품 열기' 버튼이 같은 멘트를 대신한다).
 *      - 본문은 지역·상품·가격·구매코드·담당만. buildMentText_ 는 open.html·shared.js buildMent 와의 문구 일치 검증용으로 남긴다.
 * v46: 텔레그램 알림 인라인 버튼 2행 — 텔레그램 안에서 상태 변경 원스톱(`💬 문의 중` / `✅ 바로구매 열림`)
 *      - 1행은 v44 그대로(멘트 복사 · 상품 열기 | 대리인 보드 열기). 2행은 callback_data `st:ask:<id>` / `st:open:<id>`(UTF-8 64바이트 이하).
 *      - doPost 는 본문에 callback_query 가 있으면 텔레그램 웹훅 update 로 보고 handleTelegramCallback_ 로 분기한다(기존 /exec API 와 분리).
 *        · 웹훅 URL 쿼리 시크릿(tg_secret) = 스크립트 속성 TELEGRAM_WEBHOOK_SECRET(16자 이상 · 상수 시간 비교). 없으면 전부 거절.
 *          (Apps Script 웹앱은 HTTP 헤더 X-Telegram-Bot-Api-Secret-Token 을 읽을 수 없어 쿼리 시크릿으로 검증한다.)
 *        · 관리자 개인 chat_id(스크립트 속성 TELEGRAM_ADMIN_CHAT_ID, 쉼표 구분 · 비면 TELEGRAM_CHAT_ID)에서 온 것만 처리.
 *        · 상태 쓰기는 setStatus_ 와 같은 열(E 상태 · P reason 비움 · N updatedAt)을 쓰고, opened 로 바뀔 때만 notifyBuyerPush_ 로 구매자 푸시를 보낸다.
 *        · answerCallbackQuery 토스트 + editMessageText 로 메시지를 현재 상태(상태 줄 · 현재 상태 버튼 ✓)로 다시 그린다. 중복 클릭·삭제된 요청도 안전 처리.
 *      - 배포 후 1회: 편집기에서 setTelegramWebhook_() 실행(시크릿 자동 생성 → setWebhook · allowed_updates callback_query). 해제는 deleteTelegramWebhook_().
 * v48: '멘트 복사 · 상품 열기' 클릭(open.html) 만으로 문의 중 자동 전환
 *      - 버튼 URL(open.html)에 그 요청 id 로만 쓸 수 있는 서명 `&id=<id>&sig=<hex32>` 를 붙인다. 서명 = HMAC-SHA256(키: 스크립트 속성
 *        TELEGRAM_OPEN_SIGN_SECRET, 없으면 첫 사용 때 자동 생성, 실패 시 TELEGRAM_WEBHOOK_SECRET 폴백) 의 앞 16바이트 hex.
 *        URL 에는 tg_secret·관리자 토큰을 절대 넣지 않는다(서명 값만).
 *      - open.html 은 로드하자마자(멘트 복사·당근 이동과 동시에) `action=mark_asking&id=&sig=` 를 sendBeacon/keepalive fetch 로
 *        논블로킹 발사한다. 멘트 복사·이동은 상태 전환 요청의 성패와 무관하게 절대 기다리지 않는다.
 *      - doGet/doPost 공개 액션 `mark_asking`: 서명 검증(상수 시간 비교) 통과 + 현재 상태가 waiting 일 때만 asking 으로 바꾼다
 *        (asking/opened/closed 는 덮어쓰지 않고 그대로 skipped 응답). 상태를 바꿀 때 알림 발송 시 저장해 둔 chat_id·message_id 로
 *        editMessageText 를 호출해 본문 `상태: 💬 문의 중` 줄과 `✓ 문의 중` 버튼으로 갱신한다.
 *      - 발송한 알림 메시지의 chat_id·message_id 는 스크립트 속성 `TG_NOTICE_<id>`(최근 200건 · 요청당 최대 6개)에만 보관한다.
 * v49: 텔레그램 /start 딥링크로 대리인 개인 chat_id 자동 연결
 *      - setTelegramWebhook_ 의 allowed_updates 에 message 를 추가한다(callback_query + message).
 *      - doPost 는 본문에 message 가 있으면 handleTelegramMessage_ 로 분기한다(웹훅 쿼리 시크릿 tg_secret 를 먼저 검증).
 *        · 개인 채팅(private)의 `/start <페이로드>` 만 처리하고 그 밖의 메시지는 조용히 무시한다({ ok:true, ignored:true }).
 *        · 페이로드는 활성 helper 행의 helperToken(24~128자 URL-safe · 딥링크는 64자 이하)과 상수 시간 비교로만 맞춘다.
 *          admin 행 토큰은 절대 연결하지 않는다(role=helper · active=1 행만).
 *        · 일치하면 그 행의 `권한` 탭 telegramChatId 열(머리글 이름으로 탐색 · 없으면 J열에 자동 생성)에 String(chat.id)를 쓰고
 *          확인 메시지(이름·담당 권역)를 보낸다. 일치하는 활성 행이 없으면 어느 토큰이 틀렸는지 밝히지 않고 일반 실패 안내만 보낸다.
 *        · 토큰·chat id 는 로그·응답·안내 문구에 남기지 않는다.
 *      - 배포 후 1회: 편집기에서 setTelegramWebhook_() 를 다시 실행해야 텔레그램이 message 업데이트를 보낸다.
 * v50: 대리인 자동 신청(apply.html) — 손 안 댄 대리인 온보딩
 *      - 공개 POST `{ action:"helper_apply", name, email, region1, region2?, hp_field }`.
 *        필수는 활동명(1~20자)·이메일 형식·유효 지역 1곳 이상(시·도 + 시·군·구 정규화 · region2 는 선택이며 같은 지역이면 하나로 합침).
 *        같은 이메일의 신청 대기/등록 중복 거절 + 허니팟 필드(hp_field) + 10분당 신청 수 제한(HELPER_APP_RATE_MAX) + LockService 직렬화.
 *      - 새 시트 탭 `대리인신청`(appId | email | name | regions | status | createdAt | updatedAt)에
 *        신청 기록(appId = app_<hex8>)을 남기고, `권한` 탭에 role=pending · active=FALSE 대기 행을 추가한다.
 *        regions 는 쉼표 구분 두 곳까지(예: "대구 북구, 대구 중구") — 기존 matchesAgentRegions_ 가 그대로 매칭한다.
 *        대기 행은 active=FALSE 이고 permissionRowToAuth_ 가 pending/rejected 행을 항상 비활성으로 보므로
 *        로그인·전용 링크·담당 배정·푸시·텔레그램 대상 어디에도 잡히지 않는다.
 *      - 관리자 개인 텔레그램(TELEGRAM_ADMIN_CHAT_ID, 비면 TELEGRAM_CHAT_ID)으로만 [새 대리인 신청] 알림을 보낸다(인라인 버튼
 *        `✅ 승인` callback_data `h_ok:<appId>` / `❌ 거절` callback_data `h_no:<appId>`). 봇·관리자 chat id 가 없으면 조용히 스킵.
 *      - 텔레그램 콜백 h_ok:/h_no: 는 handleTelegramCallback_ 의 웹훅 시크릿(tg_secret)·관리자 개인 chat id 검증을 통과한 요청만 처리한다.
 *        · 승인: 권한 행을 role=helper · active=TRUE 로 바꾸고 40자 helperToken 을 발급(이미 유효한 토큰이 있으면 재사용)한 뒤
 *          메시지를 `✅ 승인 완료`로 고치고, 관리자에게 전용 링크(helper.html?k=<helperToken>)가 든 전달용 메시지를 1통 보낸다.
 *          두 번 눌러도 중복 행·토큰 재발급·전달용 메시지 재발송 없음(idempotent).
 *        · 거절: 권한 행 role=rejected · active=FALSE, 신청 상태 rejected, 메시지에 `❌ 거절됨` 표시(승인된 신청은 거절하지 않음).
 *      - 응답·apply.html 에 helperToken·관리자 비밀값을 절대 넣지 않는다(전용 링크는 관리자 텔레그램 메시지에만).
 * v51: 대리인 보드(helper.html v56) 전용 웹 푸시 구독 액션 — helper_push_subscribe / helper_push_unsubscribe
 *      - helper.html 의 `브라우저 알림 켜기` 가 쓰는 대리인 전용 구독 경로다. 인증은 getAuthContextAny_ 로
 *        ?k= 전용 링크의 helperToken(활성 role=helper 행만 · 상수 시간 비교) 또는 Google ID 토큰(활성 대리인·관리자)만 허용하고
 *        adminKey 는 거부한다. 토큰·endpoint·키는 응답·로그에 돌려주지 않는다.
 *      - 구독은 대리인 전용 `푸시구독` 탭(email 기준 · 구매자 `구매자푸시` 탭과 분리)에만 저장하고,
 *        해제는 인증된 대리인 자신의 email + endpoint 행만 삭제한다(다른 대리인 구독은 건드리지 않음).
 *      - 기존 push_subscribe / push_unsubscribe 는 이전 페이지 호환을 위해 그대로 둔다.
 *      - 새 요청 add 완료 시 notifyPush_(담당 active 대리인·관리자 · matchesRegions_ 반경 8km)가 텔레그램(notifyTelegram_)과
 *        각자 try/catch 로 발송되어 한 채널 실패가 다른 채널·add 응답을 막지 않는다. Worker 404/410 만료 구독은 자동 정리한다.
 * v52: 대리인 승인 전달용 메시지에 텔레그램 1탭 알림 연결 딥링크 추가 — buildHelperForwardMessage_
 *      - 관리자가 `[✅ 승인]` 을 누르면 가는 전달용 메시지에 기존 전용 보드 링크(helper.html?k=<helperToken>)와 함께
 *        `https://t.me/daangnbaro_bot?start=<helperToken>` (helper.html v55 의 TG_BOT_USERNAME·TG_START_TOKEN_RE 와 같은 값)을
 *        넣어, 대리인이 링크를 눌러 시작(Start) 한 번이면 텔레그램 알림이 연결되게 한다.
 *      - 토큰이 텔레그램 start 페이로드 상한(24~64자)을 넘으면 딥링크는 넣지 않고 보드 링크만 보낸다.
 *      - 텔레그램을 안 쓰는 대리인을 위해 보드 하단 `브라우저 알림 켜기` 안내 한 줄을 함께 남긴다. (v54: v60 보드 배치에 맞춰 '보드 하단' 으로 통일)
 *      - 토큰은 여전히 관리자 텔레그램 메시지에만 나오고 응답·로그·공개 화면에는 남지 않는다.
 * v53: 관리자 보드(당근 관리자 보드 미니앱) `텔레그램 발송` — 대리인 개인 텔레그램으로 안내문 재발송
 *      - 관리자 전용 액션 helper_resend_tg { email } — adminKey(또는 관리자 Google ID 토큰)만 허용, helperToken 인증·일반 대리인은 forbidden_role.
 *      - `권한` 탭의 활성 role=helper 행에서 helperToken 과 telegramChatId(J열 · 머리글 이름으로 탐색)를 서버 내부에서만 읽어,
 *        미니앱 `안내문 복사` 와 같은 문구(buildHelperOnboardingMessage_ — 보드 하단 [브라우저 알림 켜기])를 @daangnbaro_bot 개인 채팅으로 보낸다.
 *      - telegramChatId 가 없으면 not_connected, helperToken 이 없으면 no_token, 봇 토큰이 없으면 not_configured — 발송하지 않는다.
 *      - 응답·로그·화면에 helperToken·telegramChatId·봇 토큰을 담지 않는다.
 * v54 (배포 예정 v34): 텔레그램 웹훅 302 재시도 멱등성 + 알림 미연결 대리인 폴백 경고 + 안내문 문구 통일
 *      - 웹훅 update_id 중복 차단: handleTelegramCallback_ · handleTelegramMessage_ 가 웹훅 시크릿 검증 뒤
 *        CacheService.getScriptCache() 에 `dgr_tg_update_<update_id>` 를 600초 TTL 로 기록한다. 같은 update_id 가 10분 안에
 *        다시 오면 시트·텔레그램을 건드리지 않고 { ok:true, duplicate:true } 로 바로 돌려준다(재시도로 인한 중복 확인 메시지·상태 덮어쓰기 방지).
 *        CacheService 를 쓸 수 없으면 중복 차단만 건너뛰고 평소대로 처리한다.
 *      - helper_resend_tg 30초 쿨다운: 같은 이메일로 발송이 성공하면 `dgr_tg_resend_<email>` 을 30초 TTL 로 기록하고,
 *        그 안에 다시 요청하면 발송하지 않고 { ok:false, error:'cooldown', retryAfterSec:30 } 을 돌려준다.
 *      - [알림 미연결 대리인 배정] 폴백 경고: add_ 로 새 요청이 들어왔을 때 담당 지역·반경이 일치하는 활성 role=helper 중
 *        telegramChatId 도 없고 `푸시구독` 탭 구독도 없는 대리인이 있으면, 관리자 개인 텔레그램(TELEGRAM_ADMIN_CHAT_ID, 비면 TELEGRAM_CHAT_ID)으로
 *        활동명·구매코드가 담긴 경고 1통을 보낸다(이메일·토큰·chat id 는 담지 않음 · 실패해도 add 응답은 그대로 성공).
 *      - buildHelperForwardMessage_ 안내문 `보드 상단 [브라우저 알림 켜기]` → `보드 하단 [브라우저 알림 켜기]` (helper.html v60+ 실제 위치).
 *      - setTelegramWorkerWebhook_(): 텔레그램 setWebhook 을 Cloudflare Worker `/tg-webhook` 으로 바꾼다
 *        (url = TELEGRAM_WORKER_WEBHOOK_URL · secret_token = TELEGRAM_WEBHOOK_SECRET · allowed_updates = callback_query, message).
 *        Worker Secret TELEGRAM_WEBHOOK_SECRET 에도 같은 값을 넣어야 Worker 가 /exec?tg_secret=<값> 으로 전달한다.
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
/* v41: 자동 감지 종료 사유 — checkListingStatusesNow 가 기록한다. 수동 사유 칩(REASONS)에는 넣지 않는다. */
var LISTING_CLOSED_REASON = '당근 판매완료 자동 감지';
var LISTING_DELETED_REASON = '당근 게시글 삭제 자동 감지';
var LISTING_AUTO_REASONS = [LISTING_CLOSED_REASON, LISTING_DELETED_REASON];
var HELPER_URL = 'https://junghan1121.github.io/danggeun-buy-code/helper.html';
/* v52: 승인 전달 메시지의 텔레그램 1탭 알림 연결 딥링크 — 봇 @daangnbaro_bot (helper.html v55 의 TG_BOT_USERNAME 과 같은 값) */
var TELEGRAM_BOT_USERNAME = 'daangnbaro_bot';
/* v52: 텔레그램 /start 페이로드 상한(24~64자) — helper.html v55 의 TG_START_TOKEN_RE 와 같은 값 */
var TELEGRAM_START_TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;
/* v44: 텔레그램 '멘트 복사 · 상품 열기' 버튼이 여는 브리지 페이지(표준 멘트 복사 후 당근 상품으로 이동). */
var OPEN_PAGE_URL = 'https://junghan1121.github.io/danggeun-buy-code/open.html';
/* v44: 텔레그램 인라인 버튼 URL 안전 상한(문자 수). 넘으면 멘트 복사 없이 당근 상품 직접 링크로 폴백한다. */
var TELEGRAM_BUTTON_URL_MAX = 1000;
var STATUSES = ['waiting', 'asking', 'opened', 'closed'];
var MAX_ROWS = 2000;
var RATE_WINDOW_MS = 10 * 60 * 1000;
var RATE_MAX = 80;
/* v29: 권한 탭 */
var PERM_SHEET_NAME = '권한';
var PERM_HEADERS = ['email', 'role', 'name', 'regions', 'active', 'updatedAt'];
/* 아래 값들은 이 스크립트의 '프로젝트 설정 → 스크립트 속성'에만 저장한다. */
var GOOGLE_CLIENT_ID_PROP = 'GOOGLE_CLIENT_ID';
var ALLOWED_EMAILS_PROP = 'ALLOWED_EMAILS';   /* v28 허용 명단 — v29부터는 ADMIN_EMAILS가 비어 있을 때만 관리자 부트스트랩으로 쓴다 */
var ADMIN_EMAILS_PROP = 'ADMIN_EMAILS';       /* v29 관리자 부트스트랩 이메일(소문자, 콤마 구분) */
var GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo?id_token=';
var GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
var MINIAPP_ADMIN_KEY_PROP = 'MINIAPP_ADMIN_KEY';   /* v16 미니앱(피클) 관리자 전용 키 — 스크립트 속성에만 저장 */
var MINIAPP_ADMIN_KEY_MIN_LEN = 24;
/* v38: 대리인 웹 푸시 알림 */
var PUSH_SHEET_NAME = '푸시구독';
var PUSH_HEADERS = ['email', 'endpoint', 'p256dh', 'auth', 'updatedAt'];
var PUSH_SHARED_SECRET_PROP = 'PUSH_SHARED_SECRET'; /* Apps Script ↔ Cloudflare Worker 공유 기밀(스크립트 속성) */
var VAPID_PUBLIC_KEY_PROP = 'VAPID_PUBLIC_KEY';     /* 공개 VAPID Public Key(스크립트 속성) */
var PUSH_WORKER_URL = 'https://danggeun-meta-proxy.faction-ami.workers.dev/push/send';
var PUSH_MAX_PER_EMAIL = 10;
var PUSH_MAX_ROWS = 2000;
/* v43: 구매자 결과 웹 푸시 — 요청 1건(viewToken) 구독자에게 바로구매 열림·거절됨 알림 */
var BUYER_PUSH_SHEET_NAME = '구매자푸시';
var BUYER_PUSH_HEADERS = ['viewToken', 'endpoint', 'p256dh', 'auth', 'updatedAt'];
var BUYER_PUSH_MAX_PER_TOKEN = 5;
var BUYER_PUSH_MAX_ROWS = 2000;
var BUYER_PUSH_MAX_TOKENS = 5;
var BUYER_PAGE_URL = 'https://junghan1121.github.io/danggeun-buy-code/'; /* Worker PUSH_ALLOWED_URL_PREFIX 와 같은 앱 주소 */
/* v39 (배포 v18): 대리인별 전용 링크(?k=helperToken) + 텔레그램 봇 알림 */
var PERM_HELPER_TOKEN_COL = 9; /* 권한 I열 */
var PERM_HELPER_TOKEN_HEADER = 'helperToken';
var HELPER_TOKEN_RE = /^[A-Za-z0-9_-]{24,128}$/;
/* v49: `권한` 탭 telegramChatId 열(머리글로 찾고 없으면 J열에 자동 생성) — /start 딥링크로 대리인이 직접 연결한 개인 chat id */
var PERM_TELEGRAM_CHAT_ID_COL = 10; /* 권한 J열(K:L 입력 가이드 박스는 건드리지 않는다) */
var PERM_TELEGRAM_CHAT_ID_HEADER = 'telegramChatId';
var TELEGRAM_START_PAYLOAD_RE = /^[A-Za-z0-9_-]{24,64}$/; /* helperToken 형식(24~128) 중 텔레그램 딥링크 start 파라미터 상한 64자 */
var TELEGRAM_START_FAIL_TEXT = '연결 코드를 확인하지 못했어요. 관리자에게 받은 전용 링크로 다시 시도해 주세요.';
var TELEGRAM_BOT_TOKEN_PROP = 'TELEGRAM_BOT_TOKEN'; /* 스크립트 속성에만 저장 — 비어 있으면 알림은 조용히 스킵 */
var TELEGRAM_CHAT_ID_PROP = 'TELEGRAM_CHAT_ID';     /* 스크립트 속성에만 저장 */
var TELEGRAM_API_BASE = 'https://api.telegram.org/bot';
/* v46: 텔레그램 상태변경 콜백 버튼 */
var TELEGRAM_ADMIN_CHAT_ID_PROP = 'TELEGRAM_ADMIN_CHAT_ID'; /* 콜백을 누를 수 있는 관리자 개인 chat id(쉼표 구분 · 비면 TELEGRAM_CHAT_ID 폴백) */
var TELEGRAM_WEBHOOK_SECRET_PROP = 'TELEGRAM_WEBHOOK_SECRET'; /* 웹훅 URL 쿼리 시크릿(tg_secret) — 16자 이상, 스크립트 속성에만 */
var TELEGRAM_WEBHOOK_SECRET_MIN_LEN = 16;
var TELEGRAM_CALLBACK_DATA_MAX = 64; /* Telegram callback_data UTF-8 바이트 상한 */
/* v48: open.html '멘트 복사 · 상품 열기' 클릭 시 문의 중 자동 전환 — 서명 토큰·알림 메시지 매칭 */
var TELEGRAM_OPEN_SIGN_SECRET_PROP = 'TELEGRAM_OPEN_SIGN_SECRET'; /* 서명 키(스크립트 속성 · 없으면 첫 사용 때 자동 생성) */
var MARK_ASKING_SIG_PREFIX = 'mark_asking:'; /* 서명 대상 문자열 = mark_asking:<id> */
var MARK_ASKING_SIG_LEN = 32;                /* hex 32자 = HMAC-SHA256 앞 16바이트(128비트) */
var MARK_ASKING_SIG_RE = /^[0-9a-f]{32}$/;
var TG_NOTICE_PROP_PREFIX = 'TG_NOTICE_';    /* 요청 id → 발송한 알림 메시지 [{c:chatId, m:messageId, h:helperUrl}] */
var TG_NOTICE_INDEX_PROP = 'TG_NOTICE_INDEX'; /* TG_NOTICE_* 키 목록(최근 TG_NOTICE_MAX_IDS 개만 보관) */
var TG_NOTICE_MAX_IDS = 200;
var TG_NOTICE_MAX_ENTRIES = 6;
var TG_UPDATE_CACHE_PREFIX = 'dgr_tg_update_';  /* v54: 텔레그램 웹훅 update_id 중복 차단 캐시 키 접두사 */
var TG_UPDATE_DEDUPE_TTL_SEC = 600;             /* v54: 같은 update_id 를 10분 동안 한 번만 처리 */
var HELPER_RESEND_CACHE_PREFIX = 'dgr_tg_resend_'; /* v54: helper_resend_tg 30초 쿨다운 캐시 키 접두사 */
var HELPER_RESEND_COOLDOWN_SEC = 30;            /* v54: helper_resend_tg 연타 방지 쿨다운(초) */
var TELEGRAM_WORKER_WEBHOOK_URL = 'https://danggeun-meta-proxy.faction-ami.workers.dev/tg-webhook'; /* v54: 텔레그램 웹훅을 받는 Cloudflare Worker 라우트 */
/* v50: 대리인 자동 신청(apply.html) — `대리인신청` 탭 · `권한` 대기 행 · 텔레그램 승인/거절 콜백 */
var HELPER_APP_SHEET_NAME = '대리인신청';
var HELPER_APP_HEADERS = ['appId', 'email', 'name', 'regions', 'status', 'createdAt', 'updatedAt'];
var HELPER_APP_COL_STATUS = 5;   /* 대리인신청 E열 status */
var HELPER_APP_COL_CREATED = 6;  /* 대리인신청 F열 createdAt */
var HELPER_APP_COL_UPDATED = 7;  /* 대리인신청 G열 updatedAt */
var HELPER_APP_STATUS_PENDING = 'pending';
var HELPER_APP_STATUS_APPROVED = 'approved';
var HELPER_APP_STATUS_REJECTED = 'rejected';
var HELPER_APP_ID_RE = /^app_[a-f0-9]{8}$/;
var HELPER_APP_MAX_ROWS = 1000;
var HELPER_APP_RATE_WINDOW_MS = 10 * 60 * 1000;
var HELPER_APP_RATE_MAX = 10;
var HELPER_APPLY_EMAIL_RE = /^[a-z0-9][a-z0-9._%+-]*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/* 스크립트 속성 읽기 — 비어 있으면 '' (이때는 해당 기능이 안전하게 거절된다). */
function scriptProp_(key) {
  try {
    var v = PropertiesService.getScriptProperties().getProperty(key);
    return v == null ? '' : String(v).trim();
  } catch (e) {
    return '';
  }
}

/* v16: 상수 시간 문자열 비교 — 길이·내용이 어디서 달라도 같은 순서로 끝까지 비교한다. */
function constantTimeEquals_(a, b) {
  var sa = String(a);
  var sb = String(b);
  var diff = sa.length ^ sb.length;
  var len = Math.max(sa.length, sb.length);
  for (var i = 0; i < len; i++) {
    var ca = i < sa.length ? sa.charCodeAt(i) : 0;
    var cb = i < sb.length ? sb.charCodeAt(i) : 0;
    diff |= (ca ^ cb);
  }
  return diff === 0;
}

/* v16: 미니앱(피클) 관리자 전용 키 검증.
   - 스크립트 속성 MINIAPP_ADMIN_KEY 와 비교한다. 양쪽 모두 문자열이고 24자 이상이어야 하며
     아니면 항상 false(속성이 비어 있으면 이 인증 경로는 잠긴다).
   - 키 값은 로그·응답에 남기지 않는다. */
function verifyMiniappAdminKey_(key) {
  if (typeof key !== 'string') return false;
  var provided = key.trim();
  if (provided.length < MINIAPP_ADMIN_KEY_MIN_LEN) return false;
  var stored = scriptProp_(MINIAPP_ADMIN_KEY_PROP);
  if (!stored || stored.length < MINIAPP_ADMIN_KEY_MIN_LEN) return false;
  return constantTimeEquals_(provided, stored);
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

/* ===== v37: 동네 최대 2곳 + 반경 8km 직선거리 자동 배정 (당근 기준) =====
   외부 지도 API 호출 0 · 주요 시/도 + 구/군/시 중심 좌표(위도, 경도)만으로 Haversine 직선거리를 계산한다.
   키 규칙: "시/도 약칭 + 구/군/시" (예: "대구 북구", "서울 강남구", "경북 경주")
   - 구는 그대로("강남구"), 시·군은 접미사를 뗍니다("수원시"→"수원", "칠곡군"→"칠곡").
   - 세종·제주시는 시/도 키 하나("세종", "제주"). */
var REGION_COORDS_ = {
  /* 서울 25개 구 */
  '서울 종로구': [37.5729, 126.9794], '서울 중구': [37.5636, 126.9975], '서울 용산구': [37.5324, 126.9904],
  '서울 성동구': [37.5509, 127.0410], '서울 광진구': [37.5384, 127.0823], '서울 동대문구': [37.5744, 127.0400],
  '서울 중랑구': [37.6063, 127.0930], '서울 성북구': [37.5891, 127.0167], '서울 강북구': [37.6396, 127.0257],
  '서울 도봉구': [37.6688, 127.0471], '서울 노원구': [37.6540, 127.0568], '서울 은평구': [37.6176, 126.9227],
  '서울 서대문구': [37.5791, 126.9368], '서울 마포구': [37.5663, 126.9019], '서울 양천구': [37.5169, 126.8664],
  '서울 강서구': [37.5509, 126.8495], '서울 구로구': [37.4954, 126.8874], '서울 금천구': [37.4569, 126.8956],
  '서울 영등포구': [37.5264, 126.8963], '서울 동작구': [37.5124, 126.9393], '서울 관악구': [37.4784, 126.9516],
  '서울 서초구': [37.4837, 127.0324], '서울 강남구': [37.5172, 127.0473], '서울 송파구': [37.5145, 127.1050],
  '서울 강동구': [37.5301, 127.1238],
  /* 부산 16개 구/군 */
  '부산 중구': [35.1064, 129.0324], '부산 서구': [35.0979, 129.0243], '부산 동구': [35.1294, 129.0453],
  '부산 영도구': [35.0912, 129.0679], '부산 부산진구': [35.1629, 129.0533], '부산 동래구': [35.1958, 129.0858],
  '부산 남구': [35.1366, 129.0844], '부산 북구': [35.1972, 129.0056], '부산 해운대구': [35.1631, 129.1638],
  '부산 사하구': [35.1046, 128.9748], '부산 금정구': [35.2431, 129.0896], '부산 강서구': [35.2121, 128.9806],
  '부산 연제구': [35.1762, 129.0797], '부산 수영구': [35.1456, 129.1131], '부산 사상구': [35.1525, 128.9912],
  '부산 기장군': [35.2446, 129.2224],
  /* 대구 9개 구/군 */
  '대구 중구': [35.8694, 128.6068], '대구 동구': [35.8866, 128.6355], '대구 서구': [35.8717, 128.5591],
  '대구 남구': [35.8464, 128.5977], '대구 북구': [35.8859, 128.5829], '대구 수성구': [35.8582, 128.6305],
  '대구 달서구': [35.8299, 128.5326], '대구 달성군': [35.7747, 128.4310], '대구 군위군': [36.2429, 128.5728],
  /* 인천 10개 구/군 */
  '인천 중구': [37.4738, 126.6216], '인천 동구': [37.4738, 126.6432], '인천 미추홀구': [37.4637, 126.6505],
  '인천 연수구': [37.4102, 126.6787], '인천 남동구': [37.4473, 126.7319], '인천 부평구': [37.5080, 126.7218],
  '인천 계양구': [37.5374, 126.7378], '인천 서구': [37.5454, 126.6758], '인천 강화군': [37.7472, 126.4878],
  '인천 옹진군': [37.4467, 126.6369],
  /* 대전 5개 구 */
  '대전 동구': [36.3466, 127.4548], '대전 중구': [36.3255, 127.4214], '대전 서구': [36.3554, 127.3838],
  '대전 유성구': [36.3623, 127.3566], '대전 대덕구': [36.3465, 127.4156],
  /* 광주 5개 구 */
  '광주 동구': [35.1459, 126.9237], '광주 서구': [35.1517, 126.8895], '광주 남구': [35.1330, 126.9019],
  '광주 북구': [35.1740, 126.9118], '광주 광산구': [35.1395, 126.7936],
  /* 울산 5개 구/군 */
  '울산 중구': [35.5697, 129.3321], '울산 남구': [35.5440, 129.3301], '울산 동구': [35.5048, 129.4166],
  '울산 북구': [35.5824, 129.3609], '울산 울주군': [35.5223, 129.2425],
  /* 세종 */
  '세종': [36.4800, 127.2890],
  /* 경기도 주요 시 24곳 */
  '경기 수원': [37.2636, 127.0286], '경기 용인': [37.2411, 127.1776], '경기 성남': [37.4200, 127.1267],
  '경기 고양': [37.6584, 126.8320], '경기 화성': [37.1995, 126.8317], '경기 부천': [37.5034, 126.7660],
  '경기 남양주': [37.6360, 127.2165], '경기 안산': [37.3219, 126.8309], '경기 평택': [36.9921, 127.1129],
  '경기 안양': [37.3943, 126.9568], '경기 시흥': [37.3800, 126.8029], '경기 파주': [37.7599, 126.7802],
  '경기 김포': [37.6153, 126.7157], '경기 의정부': [37.7381, 127.0338], '경기 광주': [37.4294, 127.2551],
  '경기 하남': [37.5393, 127.2148], '경기 광명': [37.4786, 126.8644], '경기 군포': [37.3616, 126.9351],
  '경기 오산': [37.1499, 127.0773], '경기 구리': [37.5943, 127.1296], '경기 이천': [37.2720, 127.4350],
  '경기 안성': [37.0080, 127.2797], '경기 포천': [37.8949, 127.2003], '경기 양주': [37.7853, 127.0457],
  /* 강원·충북·충남 */
  '강원 춘천': [37.8813, 127.7300], '강원 원주': [37.3422, 127.9202], '강원 강릉': [37.7519, 128.8761],
  '충북 청주': [36.6424, 127.4890], '충북 충주': [36.9910, 127.9259], '충북 제천': [37.1326, 128.1910],
  '충남 천안': [36.8151, 127.1139], '충남 아산': [36.7898, 127.0018], '충남 서산': [36.7849, 126.4503],
  /* 전북·전남 */
  '전북 전주': [35.8242, 127.1480], '전북 익산': [35.9483, 126.9576], '전북 군산': [35.9677, 126.7366],
  '전남 여수': [34.7604, 127.6622], '전남 순천': [34.9506, 127.4872], '전남 목포': [34.8118, 126.3922],
  /* 경북 */
  '경북 경주': [35.8562, 129.2247], '경북 포항': [36.0190, 129.3435], '경북 구미': [36.1195, 128.3446],
  '경북 경산': [35.8251, 128.7414], '경북 안동': [36.5684, 128.7294], '경북 김천': [36.1398, 128.1136],
  '경북 칠곡': [35.9953, 128.4014],
  /* 경남 */
  '경남 창원': [35.2280, 128.6811], '경남 김해': [35.2342, 128.8894], '경남 진주': [35.1800, 128.1076],
  '경남 양산': [35.3350, 129.0373], '경남 거제': [34.8806, 128.6211], '경남 통영': [34.8544, 128.4330],
  /* 제주 */
  '제주': [33.4996, 126.5312], '제주 서귀포': [33.2541, 126.5601]
};
/* 시/도 전체 이름·약칭 → 좌표 키의 시/도 약칭. */
var COORD_SIDO_ = {
  '서울특별시': '서울', '서울': '서울', '서울시': '서울',
  '부산광역시': '부산', '부산': '부산', '부산시': '부산',
  '대구광역시': '대구', '대구': '대구', '대구시': '대구',
  '인천광역시': '인천', '인천': '인천', '인천시': '인천',
  '대전광역시': '대전', '대전': '대전', '대전시': '대전',
  '울산광역시': '울산', '울산': '울산', '울산시': '울산',
  '세종특별자치시': '세종', '세종시': '세종', '세종': '세종',
  '경기도': '경기', '경기': '경기',
  '강원특별자치도': '강원', '강원도': '강원', '강원': '강원',
  '충청북도': '충북', '충북': '충북', '충북도': '충북',
  '충청남도': '충남', '충남': '충남', '충남도': '충남',
  '전북특별자치도': '전북', '전라북도': '전북', '전북': '전북', '전북도': '전북',
  '광주광역시': '광주', '광주': '광주',
  '전라남도': '전남', '전남': '전남', '전남도': '전남',
  '경상북도': '경북', '경북': '경북', '경북도': '경북',
  '경상남도': '경남', '경남': '경남', '경남도': '경남',
  '제주특별자치도': '제주', '제주도': '제주', '제주': '제주'
};
var COORD_SIDO_PREFIXES_ = (function () {
  var keys = [];
  for (var k in COORD_SIDO_) {
    if (Object.prototype.hasOwnProperty.call(COORD_SIDO_, k)) keys.push(k);
  }
  keys.sort(function (a, b) { return b.length - a.length; });
  return keys;
})();
var COORD_RADIUS_DEFAULT_ = 8;

function coordNormRegion_(v) {
  var s = String(v == null ? '' : v);
  try { s = s.normalize('NFC'); } catch (e) {}
  return s.replace(/[>\u203A\u3009\uFF1E\/\\|·•,]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/* 판매 지역/담당 지역 문자열 → [위도, 경도] 또는 null */
function findRegionCoord_(regionStr) {
  var text = coordNormRegion_(regionStr);
  if (!text) return null;
  var tokens = text.split(' ');
  var first = tokens[0];
  var sido = '';
  var rest = tokens.slice(1);
  if (first === '광주시') {
    /* '광주시' 단독은 광주광역시가 아니라 경기도 광주시. */
    sido = '경기';
    rest = [first].concat(rest);
  } else if (Object.prototype.hasOwnProperty.call(COORD_SIDO_, first)) {
    sido = COORD_SIDO_[first];
  } else {
    for (var p = 0; p < COORD_SIDO_PREFIXES_.length; p++) {
      var name = COORD_SIDO_PREFIXES_[p];
      if (first.length > name.length && first.indexOf(name) === 0) {
        sido = COORD_SIDO_[name];
        rest = [first.slice(name.length)].concat(rest);
        break;
      }
    }
  }
  if (!sido) return null;
  if (sido === '세종') return REGION_COORDS_['세종'] || null;
  var sgg = '';
  for (var i = 0; i < rest.length; i++) {
    if (rest[i].length >= 2 && /[구군시]$/.test(rest[i])) { sgg = rest[i]; break; }
  }
  if (sgg) {
    var base = sgg;
    if (/[시군]$/.test(sgg)) base = sgg.slice(0, -1);
    if (base && base !== sido) {
      var key = sido + ' ' + base;
      if (Object.prototype.hasOwnProperty.call(REGION_COORDS_, key)) return REGION_COORDS_[key];
    }
  }
  if (Object.prototype.hasOwnProperty.call(REGION_COORDS_, sido)) return REGION_COORDS_[sido];
  return null;
}

function coordPair_(p) {
  if (!p) return null;
  if (Object.prototype.toString.call(p) === '[object Array]' && p.length >= 2) return [Number(p[0]), Number(p[1])];
  if (typeof p === 'object' && p.lat !== undefined && p.lng !== undefined) return [Number(p.lat), Number(p.lng)];
  return null;
}

/* Haversine 직선거리(km). 지구 반지름 6371km. 좌표는 [위도, 경도] 또는 { lat, lng }. */
function haversineKm_(a, b) {
  var pa = coordPair_(a);
  var pb = coordPair_(b);
  if (!pa || !pb || !isFinite(pa[0]) || !isFinite(pa[1]) || !isFinite(pb[0]) || !isFinite(pb[1])) return NaN;
  var toRad = function (d) { return d * Math.PI / 180; };
  var dLat = toRad(pb[0] - pa[0]);
  var dLng = toRad(pb[1] - pa[1]);
  var s = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos(toRad(pa[0])) * Math.cos(toRad(pb[0])) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 6371 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

/* 빈 칸·없음·숫자가 아니면 기본 8km, 0 이상 숫자면 그 값. */
function normalizeRadiusKm_(v) {
  if (v === null || v === undefined || String(v).trim() === '') return COORD_RADIUS_DEFAULT_;
  var n = Number(v);
  return (isFinite(n) && n >= 0) ? n : COORD_RADIUS_DEFAULT_;
}

/* v29: 판매 지역이 대리인 담당 지역(목록)에 들어가는지.
   - '*' 는 모든 지역에 일치.
   - 시/도가 있는 담당 지역: 시/도가 같고, 시/군/구가 있으면 판매 지역 앞 토큰과 정확히 같아야 한다.
     (시/도만 있으면 그 시/도 전체)
   - 시/도 없이 시/군/구만 적은 담당 지역(예: "수원시 영통구"): 두 토큰 이상일 때만 판매 지역 앞 토큰과 비교한다.
     단일 토큰("수성구" 등)은 다른 시/도 동명 구와 헷갈리므로 일치하지 않는다.
   - v37: 위 문자열 매칭에 더해, 두 지역 좌표가 radiusKm(기본 8km) 이내면 일치로 본다.
   - 빈 판매 지역은 '*' 외에는 일치하지 않는다. */
function matchesAgentRegions(itemRegion, agentRegions, radiusKm) {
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
  var radius = normalizeRadiusKm_(radiusKm);
  var itemCoord = findRegionCoord_(itemRegion);
  if (!itemCoord) return false;
  for (var j = 0; j < regions.length; j++) {
    var rc = findRegionCoord_(regions[j]);
    if (!rc) continue;
    if (haversineKm_(itemCoord, rc) <= radius) return true;
  }
  return false;
}

/* v37: 동네 최대 2곳 + 반경 8km 자동 매칭 공개 이름(기존 matchesAgentRegions 와 같은 규칙). */
function matchesRegions_(itemRegion, agentRegions, radiusKm) {
  return matchesAgentRegions(itemRegion, agentRegions, radiusKm);
}

/* 권한 탭 한 행 → 권한 문맥(활성 여부 포함). role 은 admin 이 아니면 agent(최소 권한). */
function permissionRowToAuth_(email, row) {
  if (!row) return null;
  var roleRaw = String(row[1] == null ? '' : row[1]).trim().toLowerCase();
  var role = roleRaw === 'admin' ? 'admin' : 'agent';
  var name = text_(row[2], 40) || (role === 'admin' ? '관리자' : '대리인');
  var regions = role === 'admin' ? ['*'] : parseRegionList_(row[3]);
  /* v37: 권한 탭에 radiusKm 열(머리글 이름으로 탐색)이 있으면 그 값, 없으면 기본 8km. */
  var radiusKm = normalizeRadiusKm_(row.length > PERM_HEADERS.length ? row[PERM_HEADERS.length] : '');
  /* v50: 대리인 자동 신청의 대기(pending)·거절(rejected) 행은 active 값과 무관하게 비활성으로 본다(권한·배정 대상에서 항상 제외). */
  var active = roleRaw !== 'pending' && roleRaw !== 'rejected' && isActiveFlag_(row[4]);
  return { ok: true, email: normEmail_(email), role: role, name: name, regions: regions, active: active, radiusKm: radiusKm };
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
    if (a.active) return { ok: true, email: em, role: a.role, name: a.name, regions: a.regions, radiusKm: a.radiusKm };
    if (inBoot) return { ok: true, email: em, role: 'admin', name: '관리자', regions: ['*'], radiusKm: COORD_RADIUS_DEFAULT_ };
    return { ok: false, error: 'forbidden_email' };
  }
  if (inBoot) return { ok: true, email: em, role: 'admin', name: '관리자', regions: ['*'], radiusKm: COORD_RADIUS_DEFAULT_ };
  return { ok: false, error: 'forbidden_email' };
}

/* v29: 이 권한으로 그 요청을 볼 수 있는지 — admin 은 전체, agent 는 담당 지역(문자열 + 반경 8km) 일치만. */
function canSeeItem_(auth, item) {
  if (!auth || !auth.ok) return false;
  if (auth.role === 'admin') return true;
  return matchesRegions_(item && item.toRegion, auth.regions, auth.radiusKm);
}

/* v29: 상태 변경 권한 — 볼 수 있는 요청과 같다(admin 전체 / agent 담당 지역). */
function canStatusItem_(auth, item) {
  return canSeeItem_(auth, item);
}

/* v29: 삭제 권한 — admin 전용. */
function canDeleteItem_(auth) {
  return !!(auth && auth.ok && auth.role === 'admin');
}

/* 요청 시트 — `권한`·`푸시구독`·`구매자푸시` 탭이 아닌 첫 시트(보통 `시트1`). */
function sheet_() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sheets = ss.getSheets();
  var sh = null;
  for (var i = 0; i < sheets.length; i++) {
    var nm = sheets[i].getName();
    if (nm !== PERM_SHEET_NAME && nm !== PUSH_SHEET_NAME && nm !== BUYER_PUSH_SHEET_NAME && nm !== HELPER_APP_SHEET_NAME) { sh = sheets[i]; break; }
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
  /* v39: I열(9열) helperToken 머리글을 보장한다(없을 때만 쓴다 — K:L열 입력 가이드 박스는 건드리지 않음). */
  ensureHelperTokenHeader_(sh);
  return sh;
}

/* 편집기에서 한 번 실행해 `권한` 탭 자동 생성을 점검·보장하는 수동 헬퍼. */
function ensurePermissionSheet() {
  var sh = permissionSheet_(true);
  return sh.getName();
}

/* v39: 권한 탭 머리글 이름 정규화(공백 제거·소문자). */
function permHeaderKey_(v) {
  return String(v == null ? '' : v).replace(/\s+/g, '').trim().toLowerCase();
}

/* v39: 권한 탭 머리글에서 helperToken 열(1-based)을 찾는다. 없으면 0. */
function helperTokenColInHeader_(header) {
  var list = header || [];
  for (var c = 0; c < list.length; c++) {
    var h = permHeaderKey_(list[c]);
    if (h === 'helpertoken' || h === 'helper_token' || h === '전용토큰' || h === '전용링크토큰' || h === '전용링크') return c + 1;
  }
  return 0;
}

/* v39: `권한` 탭 I열(9열)에 helperToken 머리글을 보장한다. 이미 머리글이 있으면 그 열 번호를 돌려준다. */
function ensureHelperTokenHeader_(sh) {
  var lastCol = Math.max(sh.getLastColumn(), PERM_HELPER_TOKEN_COL);
  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var col = helperTokenColInHeader_(header);
  if (col) return col;
  sh.getRange(1, PERM_HELPER_TOKEN_COL).setValue(PERM_HELPER_TOKEN_HEADER);
  return PERM_HELPER_TOKEN_COL;
}

/* v49: 권한 탭 머리글에서 telegramChatId 열(1-based)을 찾는다. 없으면 0. */
function telegramChatIdColInHeader_(header) {
  var list = header || [];
  for (var c = 0; c < list.length; c++) {
    var h = permHeaderKey_(list[c]);
    if (h === 'telegramchatid' || h === 'telegram_chat_id' || h === '텔레그램chatid') return c + 1;
  }
  return 0;
}

/* v49: `권한` 탭에 telegramChatId 머리글을 보장한다(없을 때만 쓴다).
   - 이미 머리글이 있으면 그 열 번호(1-based)를 돌려준다.
   - 없으면 J열(10열)이 비어 있을 때 그곳에 쓰고, J열에 다른 내용이 있으면 맨 끝 열 다음에 쓴다.
     기존 열과 K:L 입력 가이드 박스는 건드리지 않는다. */
function ensureTelegramChatIdHeader_(sh) {
  var lastCol = Math.max(sh.getLastColumn(), PERM_HELPER_TOKEN_COL, PERM_TELEGRAM_CHAT_ID_COL);
  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var col = telegramChatIdColInHeader_(header);
  if (col) return col;
  var jVal = String(plain_(header[PERM_TELEGRAM_CHAT_ID_COL - 1] == null ? '' : header[PERM_TELEGRAM_CHAT_ID_COL - 1])).trim();
  if (jVal === '') {
    sh.getRange(1, PERM_TELEGRAM_CHAT_ID_COL).setValue(PERM_TELEGRAM_CHAT_ID_HEADER);
    return PERM_TELEGRAM_CHAT_ID_COL;
  }
  var next = sh.getLastColumn() + 1;
  sh.getRange(1, next).setValue(PERM_TELEGRAM_CHAT_ID_HEADER);
  return next;
}

/* v39: helperToken 형식 검증 — 24~128자 URL-safe(영문·숫자·-·_). 안 맞으면 ''. */
function validHelperToken_(v) {
  var s = String(v == null ? '' : v).trim();
  return HELPER_TOKEN_RE.test(s) ? s : '';
}

/* v39: 권한 탭 한 행이 전용 링크 토큰 인증을 받을 수 있는 대리인 행인지.
   - role 은 정확히 helper 여야 한다 — admin 행에 토큰이 적혀 있어도 절대 허용하지 않는다.
   - active 활성 + helperToken 이 유효한 형식이어야 한다. */
function isHelperTokenRow_(row) {
  if (!row) return false;
  var role = String(row[1] == null ? '' : row[1]).trim().toLowerCase();
  if (role !== 'helper') return false;
  if (!isActiveFlag_(row[4])) return false;
  return !!validHelperToken_(row[7]);
}

/* v39: (순수) helperToken + 권한 탭 행들 → 권한 문맥.
   - 일치하는 활성 helper 행이 있을 때만 허용하고, 행마다 상수 시간 비교(constantTimeEquals_)로 본다.
   - 어느 경우에도 role 은 'agent'(대리인)로만 돌려주고 via:'helperToken' 을 붙인다(delete 등 관리자 전용 차단).
   - 응답 문맥에 토큰 값은 절대 담지 않는다. */
function resolveHelperTokenAuth_(token, rows) {
  var provided = validHelperToken_(token);
  if (!provided) return { ok: false, error: 'unauthorized' };
  var list = rows || [];
  var hit = null;
  for (var i = 0; i < list.length; i++) {
    var row = list[i];
    if (!isHelperTokenRow_(row)) continue;
    var stored = validHelperToken_(row[7]);
    if (!stored) continue;
    if (constantTimeEquals_(provided, stored) && !hit) hit = row;
  }
  if (!hit) return { ok: false, error: 'unauthorized' };
  var a = permissionRowToAuth_(hit[0], hit);
  if (!a || !a.active) return { ok: false, error: 'unauthorized' };
  return {
    ok: true,
    email: normEmail_(hit[0]),
    role: 'agent',
    name: a.name,
    regions: a.regions,
    radiusKm: a.radiusKm,
    via: 'helperToken'
  };
}

/* v39: helperToken → 권한 문맥(시트 조회 포함). */
function getAuthContextByHelperToken_(token) {
  return resolveHelperTokenAuth_(token, readPermissionRows_());
}

/* v39: 새 helperToken 생성 — UUID(하이픈 제거) 2개를 이어 붙인 40자 hex(랜덤 122비트 이상). */
function newHelperToken_() {
  var t = '';
  for (var i = 0; i < 5; i++) {
    t = String(Utilities.getUuid()).replace(/-/g, '') + String(Utilities.getUuid()).replace(/-/g, '').slice(0, 8);
    if (HELPER_TOKEN_RE.test(t)) return t;
  }
  return t;
}

/* v39: 관리자 전용 — `권한` 탭에서 대리인(role=helper) 행의 전용 링크 토큰을 발급한다.
   - 이미 유효한 토큰이 있으면 그대로 돌려주고(rotate=true 일 때만 새로 발급), 없으면 새로 만든다.
   - role=admin 행·없는 이메일은 거절한다. 토큰은 관리자 응답에만 담는다. */
function issueHelperToken_(email, rotate) {
  var target = normEmail_(email);
  if (!target) return { ok: false, error: 'invalid_email' };
  var sh = permissionSheet_(true);
  var lastCol = Math.max(sh.getLastColumn(), PERM_HELPER_TOKEN_COL);
  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var tokenCol = helperTokenColInHeader_(header) || PERM_HELPER_TOKEN_COL;
  var maxCol = Math.max(lastCol, tokenCol);
  var last = sh.getLastRow();
  if (last < 2) return { ok: false, error: 'not_found' };
  var values = sh.getRange(2, 1, last - 1, maxCol).getValues();
  var helperRow = -1;
  var helperTok = '';
  var otherRow = -1;
  var otherRole = '';
  var otherTok = '';
  var taken = [];
  for (var i = 0; i < values.length; i++) {
    var tk = validHelperToken_(plain_(values[i][tokenCol - 1]));
    if (tk) taken.push(tk);
    if (normEmail_(plain_(values[i][0])) !== target) continue;
    var rRole = String(values[i][1] == null ? '' : values[i][1]).trim().toLowerCase();
    if (rRole === 'helper') {
      if (helperRow < 0) { helperRow = i + 2; helperTok = tk; }
    } else if (otherRow < 0) {
      otherRow = i + 2;
      otherRole = rRole;
      otherTok = tk;
    }
  }
  /* 같은 이메일에 helper 행이 있으면 그 행, 없으면 처음 만난 행(role=admin 등)을 돌려 not_helper 로 거절한다. */
  var rowNum = helperRow > 0 ? helperRow : otherRow;
  var role = helperRow > 0 ? 'helper' : otherRole;
  var curToken = helperRow > 0 ? helperTok : otherTok;
  if (rowNum < 0) return { ok: false, error: 'not_found' };
  if (role !== 'helper') return { ok: false, error: 'not_helper' };
  if (curToken && !(rotate === true)) return { ok: true, email: target, token: curToken, rotated: false, link: HELPER_URL + '?k=' + curToken };
  var token = '';
  for (var k = 0; k < 5; k++) {
    token = newHelperToken_();
    if (taken.indexOf(token) < 0) break;
  }
  sh.getRange(rowNum, tokenCol).setValue(cell_(token));
  return { ok: true, email: target, token: token, rotated: true, link: HELPER_URL + '?k=' + token };
}

/* v39: 관리자 전용 — 대리인 행의 helperToken 을 지워 전용 링크를 즉시 차단한다. */
function revokeHelperToken_(email) {
  var target = normEmail_(email);
  if (!target) return { ok: false, error: 'invalid_email' };
  var sh = permissionSheet_(true);
  var lastCol = Math.max(sh.getLastColumn(), PERM_HELPER_TOKEN_COL);
  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var tokenCol = helperTokenColInHeader_(header) || PERM_HELPER_TOKEN_COL;
  var maxCol = Math.max(lastCol, tokenCol);
  var last = sh.getLastRow();
  if (last < 2) return { ok: false, error: 'not_found' };
  var values = sh.getRange(2, 1, last - 1, maxCol).getValues();
  for (var i = 0; i < values.length; i++) {
    if (normEmail_(plain_(values[i][0])) !== target) continue;
    if (String(values[i][1] == null ? '' : values[i][1]).trim().toLowerCase() !== 'helper') continue;
    sh.getRange(i + 2, tokenCol).setValue('');
    return { ok: true, email: target, revoked: true };
  }
  return { ok: false, error: 'not_found' };
}

/* v39: 편집기 수동 실행용 — 대리인 전용 링크 발급(rotate=true 면 기존 링크 폐기 후 재발급).
   사용 예: generateHelperToken('helper@example.com')  →  'https://.../helper.html?k=<토큰>' 반환 */
function generateHelperToken(email, rotate) {
  var res = issueHelperToken_(email, rotate === true || String(rotate).toLowerCase() === 'true');
  if (!res.ok) return 'error: ' + res.error;
  return res.link;
}

/* v39: 편집기 수동 실행용 — 대리인 전용 링크 토큰 폐기. */
function revokeHelperToken(email) {
  var res = revokeHelperToken_(email);
  return res.ok ? 'revoked: ' + res.email : 'error: ' + res.error;
}

/* v39: 편집기 수동 실행용 — 권한 탭 helperToken 현황(토큰 값은 앞 4자만 마스킹해 보여 준다). */
function helperTokenStatus() {
  ensureHelperTokenHeader_(permissionSheet_(true));
  var rows = readPermissionRows_();
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var role = String(rows[i][1] == null ? '' : rows[i][1]).trim().toLowerCase();
    var tk = validHelperToken_(rows[i][7]);
    out.push({
      email: normEmail_(rows[i][0]),
      role: role,
      active: isActiveFlag_(rows[i][4]),
      hasToken: !!tk,
      tokenHint: tk ? tk.slice(0, 4) + '…' : '',
      linkAllowed: isHelperTokenRow_(rows[i])
    });
  }
  return JSON.stringify(out);
}

/* =====================================================================
   v38 (배포 v17): 대리인 웹 푸시 알림
   - 시트 탭 `푸시구독`: email | endpoint | p256dh | auth | updatedAt
   - 공개 API 는 VAPID Public Key(push_config) 뿐이고, 구독 저장·삭제는 Google ID 토큰이 필수다.
   - add 완료 시 담당 대리인·관리자 구독으로 Worker POST /push/send 를 호출한다.
     발송 실패는 절대 add 응답을 실패시키지 않는다.
   ===================================================================== */

/* v38: `푸시구독` 탭 — 없을 때만 만들고 헤더를 보장한다. */
function pushSheet_(createIfMissing) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sh = ss.getSheetByName(PUSH_SHEET_NAME);
  if (!sh) {
    if (!createIfMissing) return null;
    sh = ss.insertSheet(PUSH_SHEET_NAME);
  }
  var first = sh.getLastRow() >= 1 ? String(sh.getRange(1, 1).getValue()) : '';
  if (first !== 'email') {
    if (sh.getMaxColumns() < PUSH_HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), PUSH_HEADERS.length - sh.getMaxColumns());
    }
    sh.getRange(1, 1, 1, PUSH_HEADERS.length).setValues([PUSH_HEADERS]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/* 편집기에서 한 번 실행해 `푸시구독` 탭 자동 생성을 점검·보장하는 수동 헬퍼. */
function ensurePushSheet() {
  var sh = pushSheet_(true);
  return sh.getName();
}

/* v38: 푸시 발송을 허용하는 브라우저 푸시 서비스 호스트인지(Worker 의 SSRF 허용 목록과 동일). */
function isAllowedPushEndpointUrl_(endpoint) {
  var s = String(endpoint == null ? '' : endpoint).trim();
  if (!s || s.length > 1000) return false;
  var m = s.match(/^https:\/\/([^\/?#:]+)(\/[^\s]*)?$/i);
  if (!m) return false;
  var host = m[1].toLowerCase();
  if (host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' || host === 'wns.windows.com') return true;
  if (/(^|\.)push\.apple\.com$/.test(host)) return true;
  if (/(^|\.)notify\.windows\.com$/.test(host)) return true;
  return false;
}

/* v38: base64url 키(p256dh·auth) 형식 검증 — 길이 범위와 문자 집합만 확인한다. */
function validPushKey_(v, minLen, maxLen) {
  var s = String(v == null ? '' : v).trim();
  if (s.length < minLen || s.length > maxLen) return '';
  return /^[A-Za-z0-9_\-]+={0,2}$/.test(s) ? s : '';
}

/* v38: 푸시구독 탭의 유효한 행 목록. 읽기 실패는 []. */
function readPushSubscriptions_() {
  try {
    var sh = pushSheet_(true);
    var last = sh.getLastRow();
    if (last < 2) return [];
    var values = sh.getRange(2, 1, last - 1, PUSH_HEADERS.length).getValues();
    var out = [];
    for (var i = 0; i < values.length; i++) {
      var email = normEmail_(plain_(values[i][0]));
      var endpoint = String(plain_(values[i][1])).trim();
      var p256dh = String(plain_(values[i][2])).trim();
      var authKey = String(plain_(values[i][3])).trim();
      if (!email || !isAllowedPushEndpointUrl_(endpoint)) continue;
      if (!validPushKey_(p256dh, 80, 120) || !validPushKey_(authKey, 16, 64)) continue;
      out.push({ email: email, endpoint: endpoint, p256dh: p256dh, auth: authKey });
    }
    return out;
  } catch (e) {
    return [];
  }
}

/* v38: 공개 설정 — VAPID Public Key 만 알려준다. */
function pushConfig_() {
  var key = scriptProp_(VAPID_PUBLIC_KEY_PROP);
  if (!key) return { ok: false, error: 'push_not_configured' };
  return { ok: true, publicKey: key };
}

/* v38: 구독 저장(같은 email+endpoint 는 upsert). 호출 전에 Google 토큰 인증을 마친다. */
function pushSubscribe_(auth, sub) {
  var email = normEmail_(auth && auth.email);
  if (!email) return json_({ ok: false, error: 'unauthorized' });
  var src = (sub && typeof sub === 'object') ? sub : {};
  var endpoint = String(src.endpoint == null ? '' : src.endpoint).trim();
  var keys = (src.keys && typeof src.keys === 'object') ? src.keys : src;
  var p256dh = validPushKey_(keys.p256dh, 80, 120);
  var authKey = validPushKey_(keys.auth, 16, 64);
  if (!isAllowedPushEndpointUrl_(endpoint) || !p256dh || !authKey) {
    return json_({ ok: false, error: 'invalid_subscription' });
  }
  var sh = pushSheet_(true);
  var last = sh.getLastRow();
  var values = last >= 2 ? sh.getRange(2, 1, last - 1, PUSH_HEADERS.length).getValues() : [];
  var now = Date.now();
  var foundRow = -1;
  var mine = [];
  for (var i = 0; i < values.length; i++) {
    var rowEmail = normEmail_(plain_(values[i][0]));
    var rowEndpoint = String(plain_(values[i][1])).trim();
    if (rowEmail === email && rowEndpoint === endpoint) foundRow = i + 2;
    if (rowEmail === email) mine.push({ row: i + 2, updatedAt: Number(plain_(values[i][4])) || 0 });
  }
  if (foundRow > 0) {
    /* 같은 기기 구독 갱신 — 키·시각만 바꾼다. */
    sh.getRange(foundRow, 3, 1, 3).setValues([[p256dh, authKey, now]]);
    return json_({ ok: true, subscribed: true });
  }
  if (values.length >= PUSH_MAX_ROWS) return json_({ ok: false, error: 'full' });
  if (mine.length >= PUSH_MAX_PER_EMAIL) {
    /* 한 계정당 구독은 최근 PUSH_MAX_PER_EMAIL 개만 유지한다. */
    mine.sort(function (a, b) { return a.updatedAt - b.updatedAt; });
    var drop = mine.slice(0, mine.length - (PUSH_MAX_PER_EMAIL - 1));
    drop.sort(function (a, b) { return b.row - a.row; });
    for (var d = 0; d < drop.length; d++) sh.deleteRow(drop[d].row);
  }
  sh.appendRow([cell_(email), cell_(endpoint), p256dh, authKey, now]);
  return json_({ ok: true, subscribed: true });
}

/* v38: 구독 해제 — 그 email+endpoint 행을 삭제한다. */
function pushUnsubscribe_(auth, body) {
  var email = normEmail_(auth && auth.email);
  if (!email) return json_({ ok: false, error: 'unauthorized' });
  var endpoint = String(body && body.endpoint != null ? body.endpoint : '').trim();
  if (!endpoint) return json_({ ok: false, error: 'invalid_subscription' });
  var sh = pushSheet_(true);
  var last = sh.getLastRow();
  if (last < 2) return json_({ ok: true, unsubscribed: true });
  var values = sh.getRange(2, 1, last - 1, PUSH_HEADERS.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    if (normEmail_(plain_(values[i][0])) === email && String(plain_(values[i][1])).trim() === endpoint) rows.push(i + 2);
  }
  rows.sort(function (a, b) { return b - a; });
  for (var j = 0; j < rows.length; j++) sh.deleteRow(rows[j]);
  return json_({ ok: true, unsubscribed: true });
}

/* v38: 만료된 구독 endpoint 행을 푸시구독 탭에서 정리한다. */
function removePushEndpoints_(endpoints) {
  if (!endpoints || !endpoints.length) return 0;
  var dead = {};
  for (var i = 0; i < endpoints.length; i++) dead[String(endpoints[i])] = true;
  var sh = pushSheet_(false);
  if (!sh) return 0;
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var values = sh.getRange(2, 1, last - 1, PUSH_HEADERS.length).getValues();
  var rows = [];
  for (var j = 0; j < values.length; j++) {
    if (dead[String(plain_(values[j][1])).trim()]) rows.push(j + 2);
  }
  rows.sort(function (a, b) { return b - a; });
  for (var k = 0; k < rows.length; k++) sh.deleteRow(rows[k]);
  return rows.length;
}

/* v38: 이 요청 지역을 담당하는 대리인·관리자(권한 탭 active=1 또는 부트스트랩 관리자) 이메일 목록. */
function pushRecipientEmails_(toRegion) {
  var out = [];
  function add(email) {
    var em = normEmail_(email);
    if (em && out.indexOf(em) < 0) out.push(em);
  }
  var rows = readPermissionRows_();
  for (var i = 0; i < rows.length; i++) {
    var em = normEmail_(rows[i][0]);
    if (!em || !isActiveFlag_(rows[i][4])) continue;
    var a = permissionRowToAuth_(em, rows[i]);
    if (!a) continue;
    if (a.role === 'admin') { add(em); continue; }
    if (matchesRegions_(toRegion, a.regions, a.radiusKm)) add(em);
  }
  var boot = adminBootstrapEmails_();
  for (var j = 0; j < boot.length; j++) add(boot[j]);
  return out;
}

/* v38: 이메일 목록의 구독만 골라 Worker 전송 형식으로 만든다(최대 200개). */
function pushSubscriptionsForEmails_(emails) {
  if (!emails || !emails.length) return [];
  var wanted = {};
  for (var i = 0; i < emails.length; i++) wanted[normEmail_(emails[i])] = true;
  var all = readPushSubscriptions_();
  var out = [];
  for (var j = 0; j < all.length; j++) {
    if (!wanted[all[j].email]) continue;
    out.push({ endpoint: all[j].endpoint, keys: { p256dh: all[j].p256dh, auth: all[j].auth } });
    if (out.length >= 200) break;
  }
  return out;
}

/* v38: 새 요청 add 완료 시 담당 대리인·관리자에게 웹 푸시를 보낸다.
   - 실패해도 절대 예외를 밖으로 던지지 않는다(add 응답 보호).
   - 호출 시점에 doPost 의 ScriptLock 을 이미 잡고 있다. */
function notifyPush_(item) {
  try {
    var secret = scriptProp_(PUSH_SHARED_SECRET_PROP);
    if (!secret) return;
    var src = item || {};
    var emails = pushRecipientEmails_(src.toRegion || '');
    if (!emails.length) return;
    var subs = pushSubscriptionsForEmails_(emails);
    if (!subs.length) return;
    var code = String(src.code || '');
    var title = text_(src.title, 80) || '당근 상품 바로구매 요청';
    var price = text_(src.price, 20);
    var toRegion = text_(src.toRegion, 60);
    var bodyText = title + (price ? ' \u00b7 ' + price : '') + (toRegion ? '\n' + toRegion : '');
    var payload = {
      title: '\uD83D\uDD14 새 당근 요청' + (code ? ' \u00b7 ' + code : ''),
      body: bodyText.slice(0, 300),
      url: HELPER_URL,
      tag: 'dgr-' + (safeId_(src.id) || code || String(Date.now()))
    };
    var resp = UrlFetchApp.fetch(PUSH_WORKER_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Push-Secret': secret },
      payload: JSON.stringify({ subscriptions: subs, payload: payload }),
      muteHttpExceptions: true
    });
    var rc = resp.getResponseCode();
    if (rc < 200 || rc >= 300) {
      try { console.error('push_send_http_' + rc); } catch (e1) {}
      return;
    }
    var data = null;
    try { data = JSON.parse(resp.getContentText()); } catch (e2) {}
    if (data && Object.prototype.toString.call(data.expiredEndpoints) === '[object Array]' && data.expiredEndpoints.length) {
      removePushEndpoints_(data.expiredEndpoints);
    }
  } catch (e) {
    try { console.error('push_notify_failed: ' + String((e && e.message) || e)); } catch (e3) {}
  }
}

/* =====================================================================
   v43 (배포 v22): 구매자 결과 웹 푸시 알림
   - 시트 탭 `구매자푸시`: viewToken | endpoint | p256dh | auth | updatedAt
   - 로그인 없이 viewToken 보유자만 구독 저장(buyer_push_subscribe) · 해제(buyer_push_unsubscribe).
   - 상태가 opened / closed 로 바뀔 때만 그 요청의 구독자에게 기존 Worker POST /push/send 로 1회 발송한다.
     알림 url 은 조회 링크(?t=<viewToken>) — Worker 의 허용 prefix 안이라 Worker 재배포가 필요 없다.
   ===================================================================== */

/* v43: `구매자푸시` 탭 — 없을 때만 만들고 헤더를 보장한다. */
function buyerPushSheet_(createIfMissing) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sh = ss.getSheetByName(BUYER_PUSH_SHEET_NAME);
  if (!sh) {
    if (!createIfMissing) return null;
    sh = ss.insertSheet(BUYER_PUSH_SHEET_NAME);
  }
  var first = sh.getLastRow() >= 1 ? String(sh.getRange(1, 1).getValue()) : '';
  if (first !== 'viewToken') {
    if (sh.getMaxColumns() < BUYER_PUSH_HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), BUYER_PUSH_HEADERS.length - sh.getMaxColumns());
    }
    sh.getRange(1, 1, 1, BUYER_PUSH_HEADERS.length).setValues([BUYER_PUSH_HEADERS]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/* 편집기에서 한 번 실행해 `구매자푸시` 탭 생성을 점검·보장하는 수동 헬퍼. */
function ensureBuyerPushSheet() {
  return buyerPushSheet_(true).getName();
}

/* v43: 구매자푸시 탭의 유효한 행 목록. 읽기 실패는 []. */
function readBuyerPushSubscriptions_() {
  try {
    var sh = buyerPushSheet_(true);
    var last = sh.getLastRow();
    if (last < 2) return [];
    var values = sh.getRange(2, 1, last - 1, BUYER_PUSH_HEADERS.length).getValues();
    var out = [];
    for (var i = 0; i < values.length; i++) {
      var token = String(plain_(values[i][0])).trim();
      var endpoint = String(plain_(values[i][1])).trim();
      var p256dh = String(plain_(values[i][2])).trim();
      var authKey = String(plain_(values[i][3])).trim();
      if (!VIEW_TOKEN_RE.test(token) || !isAllowedPushEndpointUrl_(endpoint)) continue;
      if (!validPushKey_(p256dh, 80, 120) || !validPushKey_(authKey, 16, 64)) continue;
      out.push({ viewToken: token, endpoint: endpoint, p256dh: p256dh, auth: authKey });
    }
    return out;
  } catch (e) {
    return [];
  }
}

/* v43: 구매자 푸시 구독 저장 — 공개(로그인 불필요), 삭제되지 않은 실제 요청의 viewToken 과 일치할 때만.
   - body.tokens(최대 5개) 중 유효한 토큰만 저장한다. 하나도 없으면 invalid_token.
   - 같은 viewToken+endpoint 는 upsert, 요청(토큰)당 최대 BUYER_PUSH_MAX_PER_TOKEN 대 기기, 전체 2000행 상한. */
function buyerPushSubscribe_(body) {
  var src = (body && typeof body === 'object') ? body : {};
  var rawTokens = Object.prototype.toString.call(src.tokens) === '[object Array]' ? src.tokens : (src.viewToken != null ? [src.viewToken] : []);
  var tokens = [];
  for (var t = 0; t < rawTokens.length && tokens.length < BUYER_PUSH_MAX_TOKENS; t++) {
    var tk = viewToken_(rawTokens[t]);
    if (tk && tokens.indexOf(tk) < 0) tokens.push(tk);
  }
  if (!tokens.length) return json_({ ok: false, error: 'invalid_token' });
  var sub = (src.subscription && typeof src.subscription === 'object') ? src.subscription : src;
  var endpoint = String(sub.endpoint == null ? '' : sub.endpoint).trim();
  var keys = (sub.keys && typeof sub.keys === 'object') ? sub.keys : sub;
  var p256dh = validPushKey_(keys.p256dh, 80, 120);
  var authKey = validPushKey_(keys.auth, 16, 64);
  if (!isAllowedPushEndpointUrl_(endpoint) || !p256dh || !authKey) {
    return json_({ ok: false, error: 'invalid_subscription' });
  }
  var rows = readRows_(sheet_());
  var valid = [];
  for (var i = 0; i < tokens.length; i++) {
    if (findByViewToken_(rows, tokens[i])) valid.push(tokens[i]);
  }
  if (!valid.length) return json_({ ok: false, error: 'invalid_token' });

  var bsh = buyerPushSheet_(true);
  var last = bsh.getLastRow();
  var values = last >= 2 ? bsh.getRange(2, 1, last - 1, BUYER_PUSH_HEADERS.length).getValues() : [];
  var now = Date.now();
  for (var v = 0; v < valid.length; v++) {
    var vtok = valid[v];
    var foundRow = -1;
    var mine = [];
    for (var r = 0; r < values.length; r++) {
      var rowTok = String(plain_(values[r][0])).trim();
      var rowEp = String(plain_(values[r][1])).trim();
      if (rowTok === vtok && rowEp === endpoint) foundRow = r + 2;
      if (rowTok === vtok) mine.push({ row: r + 2, updatedAt: Number(plain_(values[r][4])) || 0 });
    }
    if (foundRow > 0) {
      bsh.getRange(foundRow, 3, 1, 3).setValues([[p256dh, authKey, now]]);
      continue;
    }
    if (values.length >= BUYER_PUSH_MAX_ROWS) return json_({ ok: false, error: 'full' });
    if (mine.length >= BUYER_PUSH_MAX_PER_TOKEN) {
      mine.sort(function (a, b) { return a.updatedAt - b.updatedAt; });
      var drop = mine.slice(0, mine.length - (BUYER_PUSH_MAX_PER_TOKEN - 1));
      drop.sort(function (a, b) { return b.row - a.row; });
      for (var d = 0; d < drop.length; d++) {
        bsh.deleteRow(drop[d].row);
        values.splice(drop[d].row - 2, 1);
      }
    }
    var newRow = [cell_(vtok), cell_(endpoint), p256dh, authKey, now];
    bsh.appendRow(newRow);
    values.push(newRow);
  }
  return json_({ ok: true, subscribed: true, count: valid.length });
}

/* v43: 구매자 푸시 구독 해제 — 그 endpoint 행을 모두 삭제한다(endpoint 는 기기 구독마다 다른 추측 불가 주소). */
function buyerPushUnsubscribe_(body) {
  var src = (body && typeof body === 'object') ? body : {};
  var endpoint = String(src.endpoint == null ? '' : src.endpoint).trim();
  if (!endpoint) return json_({ ok: false, error: 'invalid_subscription' });
  var sh = buyerPushSheet_(false);
  if (!sh) return json_({ ok: true, unsubscribed: true });
  var last = sh.getLastRow();
  if (last < 2) return json_({ ok: true, unsubscribed: true });
  var values = sh.getRange(2, 1, last - 1, BUYER_PUSH_HEADERS.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    if (String(plain_(values[i][1])).trim() === endpoint) rows.push(i + 2);
  }
  rows.sort(function (a, b) { return b - a; });
  for (var j = 0; j < rows.length; j++) sh.deleteRow(rows[j]);
  return json_({ ok: true, unsubscribed: true });
}

/* v43: 만료된 구매자 구독 endpoint 행을 구매자푸시 탭에서 정리한다. */
function removeBuyerPushEndpoints_(endpoints) {
  if (!endpoints || !endpoints.length) return 0;
  var dead = {};
  for (var i = 0; i < endpoints.length; i++) dead[String(endpoints[i])] = true;
  var sh = buyerPushSheet_(false);
  if (!sh) return 0;
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var values = sh.getRange(2, 1, last - 1, BUYER_PUSH_HEADERS.length).getValues();
  var rows = [];
  for (var j = 0; j < values.length; j++) {
    if (dead[String(plain_(values[j][1])).trim()]) rows.push(j + 2);
  }
  rows.sort(function (a, b) { return b - a; });
  for (var k = 0; k < rows.length; k++) sh.deleteRow(rows[k]);
  return rows.length;
}

/* v43: 구매자 알림 payload — 열림/거절 문구 + url 은 조회 링크(?t=<viewToken>). (순수 함수) */
function buyerPushPayload_(item, kind) {
  var src = item || {};
  var code = String(src.code == null ? '' : src.code);
  var title = text_(src.title, 60) || '당근 상품 바로구매 요청';
  var token = viewToken_(src.viewToken);
  var isOpened = kind === 'opened';
  var head = isOpened ? '당근 바로구매 열림' : '당근 바로구매 요청 안내';
  var detail = isOpened ? '탭해서 바로 결제해 주세요!' : (text_(src.reason, 24) || '판매자가 거절했어요');
  return {
    title: head + (code ? ' (코드 ' + code + ')' : ''),
    body: (title + ' \u00b7 ' + detail).slice(0, 300),
    url: BUYER_PAGE_URL + (token ? '?t=' + encodeURIComponent(token) : ''),
    tag: ('dgr-buyer-' + (isOpened ? 'open' : 'closed') + '-' + (safeId_(src.id) || code || String(Date.now()))).slice(0, 64)
  };
}

/* v43: 상태 변경 시 그 요청(viewToken) 구독자에게 구매자 웹 푸시 1회 발송.
   - 실패해도 절대 예외를 밖으로 던지지 않는다(상태 저장 응답 보호).
   - 만료 구독(expiredEndpoints)은 구매자푸시 탭에서 자동 정리한다. */
function notifyBuyerPush_(item, kind) {
  try {
    var secret = scriptProp_(PUSH_SHARED_SECRET_PROP);
    if (!secret) return;
    var token = viewToken_(item && item.viewToken);
    if (!token) return;
    var all = readBuyerPushSubscriptions_();
    var subs = [];
    for (var i = 0; i < all.length; i++) {
      if (all[i].viewToken !== token) continue;
      subs.push({ endpoint: all[i].endpoint, keys: { p256dh: all[i].p256dh, auth: all[i].auth } });
      if (subs.length >= 50) break;
    }
    if (!subs.length) return;
    var payload = buyerPushPayload_(item, kind);
    var resp = UrlFetchApp.fetch(PUSH_WORKER_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Push-Secret': secret },
      payload: JSON.stringify({ subscriptions: subs, payload: payload }),
      muteHttpExceptions: true
    });
    var rc = resp.getResponseCode();
    if (rc < 200 || rc >= 300) {
      try { console.error('buyer_push_send_http_' + rc); } catch (e1) {}
      return;
    }
    var data = null;
    try { data = JSON.parse(resp.getContentText()); } catch (e2) {}
    if (data && Object.prototype.toString.call(data.expiredEndpoints) === '[object Array]' && data.expiredEndpoints.length) {
      removeBuyerPushEndpoints_(data.expiredEndpoints);
    }
  } catch (e) {
    try { console.error('buyer_push_notify_failed: ' + String((e && e.message) || e)); } catch (e3) {}
  }
}

/* =====================================================================
   v39 (배포 v18): 텔레그램 봇 새 요청 알림
   - 스크립트 속성 TELEGRAM_BOT_TOKEN · TELEGRAM_CHAT_ID 가 모두 있을 때만 발송한다(없으면 조용히 no-op).
   - 공용 단톡방 알림에는 helperToken 이 든 개인 전용 링크를 절대 넣지 않는다(대리인 보드 버튼은 HELPER_URL 고정).
   - (확장) `권한` 탭에 telegramChatId 열이 있으면 담당 대리인 행의 그 chat id 로 1:1 DM 도 보낸다.
     이때만 그 대리인의 helperToken 이 있으면 개인 전용 링크(?k=)를 쓸 수 있다.
   ===================================================================== */

/* v39: 텔레그램 HTML parse_mode 안전 이스케이프. */
function escapeTelegramHtml_(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/* v39: 이 지역 담당 대리인 1명(활성 대리인·관리자 중 담당 지역·반경 8km 일치, 가장 가까운 사람) — 알림 메시지의 '담당:' 줄용.
   v47: 관리자(role=admin) 행도 담당 후보에 넣는다 — 단 담당 지역은 권한 문맥의 ['*'] 가 아니라 시트 regions 열(인덱스 3)의
   실제 값만 쓰고, 비어 있거나 '*' 가 들어 있으면 모든 지역에 자동 배정되지 않도록 후보에서 뺀다. 권한 문맥(admin 전체 허용)은 그대로다. */
function findAssignedHelper_(toRegion) {
  var rows = readPermissionRows_();
  var best = null;
  var itemCoord = findRegionCoord_(toRegion);
  for (var i = 0; i < rows.length; i++) {
    var em = normEmail_(rows[i][0]);
    if (!em || !isActiveFlag_(rows[i][4])) continue;
    var a = permissionRowToAuth_(em, rows[i]);
    if (!a) continue;
    if (a.role === 'admin') {
      var adminRegions = parseRegionList_(rows[i][3]);
      if (!adminRegions.length || adminRegions.indexOf('*') >= 0) continue;
      a = { ok: true, email: em, role: 'admin', name: a.name, regions: adminRegions, active: true, radiusKm: a.radiusKm };
    }
    if (!matchesRegions_(toRegion, a.regions, a.radiusKm)) continue;
    var dist = null;
    if (itemCoord) {
      for (var j = 0; j < a.regions.length; j++) {
        var rc = findRegionCoord_(a.regions[j]);
        if (!rc) continue;
        var d = haversineKm_(itemCoord, rc);
        if (isFinite(d) && (dist === null || d < dist)) dist = d;
      }
    }
    var cand = { name: a.name || '대리인', email: em, distanceKm: dist };
    if (!best) { best = cand; continue; }
    if (cand.distanceKm !== null && (best.distanceKm === null || cand.distanceKm < best.distanceKm)) best = cand;
  }
  return best;
}

/* v44: (순수) 대리인 표준 멘트 — shared.js buildMent 와 같은 문구.
   - 제목 앞 [예약중-{구매코드}] 를 적어 달라고 요청하고, 코드가 비어 있으면 예전 '잠시 예약중 처리' 문구를 쓴다. */
function buildMentText_(title, code) {
  var cleanTitle = String(title == null ? '' : title).replace(/\s+/g, ' ').trim();
  var cleanCode = String(code == null ? '' : code).trim();
  var lines = ['안녕하세요!'];
  if (cleanTitle) lines.push('[' + cleanTitle + ']');
  lines.push('바로구매(택배) 구매를 원하는 타지역 구매자분이 계셔서 연락드려요.');
  if (cleanCode) {
    lines.push('구매자분이 바로 결제하실 예정이라, 제목 앞에 [예약중-' + cleanCode + '] 적어주시고 바로구매 열어 주실 수 있을까요?');
  } else {
    lines.push('구매자분이 바로 결제하실 예정이라, 잠시 예약중 처리 후 바로구매 열어 주실 수 있을까요?');
  }
  return lines.join('\n');
}

/* v44: (순수) 텔레그램 버튼용 당근 상품 URL 검증 — https 이고 호스트가 daangn.com(또는 그 하위 도메인)일 때만 통과.
   - http · javascript: · 다른 도메인 · userinfo(@) · 포트 · 공백/제어문자 · 500자 초과는 모두 '' (→ 버튼 미표시/직접 링크 폴백). */
function safeDaangnProductUrl_(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 500) return '';
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return '';
  var m = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[\/?#]|$)/i.exec(s);
  if (!m) return '';
  var host = m[1].toLowerCase();
  if (host !== 'daangn.com' && !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.daangn\.com$/.test(host)) return '';
  return s;
}

/* v48: open.html 자동 문의 중 전환 서명 키 — 스크립트 속성 TELEGRAM_OPEN_SIGN_SECRET.
   - 없으면(autoCreate !== false) 새로 만들어 저장한다(관리자 설정 불필요).
   - 저장이 실패했거나 이미 저장된 키가 없을 때는 TELEGRAM_WEBHOOK_SECRET(16자 이상)으로 폴백한다.
   - 둘 다 없으면 '' — 검증(validMarkAskingSig_)은 이때 조용히 거절한다(잠금 실패 = 안전). */
function telegramOpenSignSecret_(autoCreate) {
  var stored = scriptProp_(TELEGRAM_OPEN_SIGN_SECRET_PROP);
  if (stored.length >= 32) return stored;
  var webhook = scriptProp_(TELEGRAM_WEBHOOK_SECRET_PROP);
  if (webhook.length < TELEGRAM_WEBHOOK_SECRET_MIN_LEN) webhook = '';
  if (autoCreate === false) return webhook;
  var generated = newTelegramWebhookSecret_();
  try {
    PropertiesService.getScriptProperties().setProperty(TELEGRAM_OPEN_SIGN_SECRET_PROP, generated);
    return generated;
  } catch (e) {
    return webhook;
  }
}

/* v48: (순수) Byte[](Apps Script 는 부호 있는 -128..127) → 소문자 hex. */
function bytesToHex_(bytes) {
  var out = '';
  var list = bytes || [];
  for (var i = 0; i < list.length; i++) {
    var b = Number(list[i]) || 0;
    if (b < 0) b += 256;
    b = b & 0xff;
    var h = b.toString(16);
    out += h.length < 2 ? '0' + h : h;
  }
  return out;
}

/* v48: (순수) mark_asking 서명 — HMAC-SHA256(secret, 'mark_asking:<id>') 앞 16바이트를 hex 32자로.
   - 그 요청 id 1건의 waiting→asking 전환에만 쓸 수 있다(id 마다 서명이 다름 · 위조 불가). */
function markAskingSignature_(id, secret) {
  var sid = safeId_(id);
  var key = String(secret == null ? '' : secret);
  if (!sid || !key) return '';
  try {
    var raw = Utilities.computeHmacSha256Signature(MARK_ASKING_SIG_PREFIX + sid, key);
    if (!raw || !raw.length) return '';
    return bytesToHex_(raw).slice(0, MARK_ASKING_SIG_LEN);
  } catch (e) {
    return '';
  }
}

/* v48: 서명 검증 — hex 32자 형식 + 상수 시간 비교. 키가 없거나 형식이 틀리면 false. */
function validMarkAskingSig_(id, sig) {
  var sid = safeId_(id);
  if (!sid) return false;
  var provided = String(sig == null ? '' : sig).trim().toLowerCase();
  if (!MARK_ASKING_SIG_RE.test(provided)) return false;
  var secret = telegramOpenSignSecret_(false);
  if (!secret) return false;
  var expected = markAskingSignature_(sid, secret);
  if (expected.length !== provided.length) return false;
  return constantTimeEquals_(provided, expected);
}

/* v44: (순수) 텔레그램 '멘트 복사 · 상품 열기' 버튼 URL — open.html?u=<당근 URL>&code=<코드>&title=<상품명>[&id=<id>&sig=<hex32>].
   - 유효한 https 당근 상품 URL 이 아니거나 버튼 URL 상한(1000자)을 넘으면 '' (→ 호출부에서 직접 링크/버튼 1개로 폴백).
   - v48: id 가 유효하고 서명 키가 있으면 그 id 전용 서명(sig)을 붙인다. tg_secret·관리자 토큰은 절대 넣지 않는다. */
function buildOpenPageUrl_(link, title, code, id) {
  var listingUrl = safeDaangnProductUrl_(link);
  if (!listingUrl) return '';
  var q = 'u=' + encodeURIComponent(listingUrl)
    + '&code=' + encodeURIComponent(String(code == null ? '' : code).trim())
    + '&title=' + encodeURIComponent(String(title == null ? '' : title).replace(/\s+/g, ' ').trim());
  var sid = safeId_(id);
  if (sid) {
    var sig = markAskingSignature_(sid, telegramOpenSignSecret_(true));
    if (sig) q += '&id=' + encodeURIComponent(sid) + '&sig=' + sig;
  }
  var full = OPEN_PAGE_URL + '?' + q;
  return full.length <= TELEGRAM_BUTTON_URL_MAX ? full : '';
}

/* v46: (순수) UTF-8 바이트 수 — Telegram callback_data 64바이트 상한 검사용. */
function utf8ByteLength_(v) {
  var s = String(v == null ? '' : v);
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/* v46: (순수) 상태변경 버튼 callback_data — `st:ask:<id>`(문의 중) / `st:open:<id>`(바로구매 열림).
   - id 는 safeId_ 형식(영문·숫자·-·_, 4~48자)만. UTF-8 64바이트를 넘으면 '' (버튼 미표시). */
function telegramCallbackData_(action, id) {
  var act = action === 'ask' ? 'ask' : (action === 'open' ? 'open' : '');
  var safe = safeId_(id);
  if (!act || !safe) return '';
  var data = 'st:' + act + ':' + safe;
  return utf8ByteLength_(data) <= TELEGRAM_CALLBACK_DATA_MAX ? data : '';
}

/* v46: (순수) callback_data 파싱 → { status:'asking'|'opened', id } | null. 형식이 다르면 null. */
function parseTelegramCallback_(data) {
  var s = String(data == null ? '' : data);
  if (!s || utf8ByteLength_(s) > TELEGRAM_CALLBACK_DATA_MAX) return null;
  var m = /^st:(ask|open):([A-Za-z0-9_-]{4,48})$/.exec(s);
  if (!m) return null;
  return { status: m[1] === 'ask' ? 'asking' : 'opened', id: m[2] };
}

/* v39: (순수) 텔레그램 새 요청 알림 메시지 + 인라인 버튼.
   - item: { id, code, title, price, toRegion, link } · assigned: { name, distanceKm } | null
   - helperUrl: 대리인 보드 버튼 URL. 공용 단톡방에는 항상 HELPER_URL(helperToken 금지).
   - v44: 유효한 https 당근 상품 URL 이 있으면 '멘트 복사 · 상품 열기'(open.html 브리지) + '대리인 보드 열기' 2버튼,
     없으면 '대리인 보드 열기' 1버튼만 둔다.
   - v45: 본문의 '멘트 (탭해서 복사):' + <pre>…</pre> 블록은 뺀다(같은 멘트는 '멘트 복사 · 상품 열기' 버튼이 대신한다).
   - v46: 유효한 id 가 있으면 2행에 `💬 문의 중` | `✅ 바로구매 열림` callback 버튼을 둔다.
     currentStatus(수정 화면)가 오면 본문 끝에 `상태: …` 줄을 넣고 그 상태 버튼만 `✓` 로 바꾼다. */
function buildTelegramMessage_(item, assigned, helperUrl, currentStatus) {
  var src = item || {};
  var region = text_(src.toRegion, 60) || '지역 미정';
  var title = text_(src.title, 80) || '당근 상품 바로구매 요청';
  var price = text_(src.price, 20);
  var code = String(src.code == null ? '' : src.code);
  var lines = [];
  lines.push('<b>[새 바로구매 요청] ' + escapeTelegramHtml_(region) + '</b>');
  lines.push('상품: ' + escapeTelegramHtml_(title));
  if (price) lines.push('가격: ' + escapeTelegramHtml_(price));
  lines.push('구매코드: ' + escapeTelegramHtml_(code));
  if (assigned && assigned.name) {
    var distText = (assigned.distanceKm !== null && assigned.distanceKm !== undefined && isFinite(assigned.distanceKm))
      ? ' · ' + Number(assigned.distanceKm).toFixed(1) + 'km' : '';
    lines.push('담당: ' + escapeTelegramHtml_(assigned.name) + escapeTelegramHtml_(distText));
  } else {
    lines.push('담당: 미배정 (관리자 확인)');
  }
  var cur = safeStatus_(currentStatus);
  if (cur === 'asking') lines.push('상태: 💬 문의 중');
  else if (cur === 'opened') lines.push('상태: ✅ 바로구매 열림');
  else if (cur === 'closed') lines.push('상태: ⛔ 종료');
  var row = [];
  var listingUrl = safeDaangnProductUrl_(src.link);
  if (listingUrl) {
    /* v48: id 를 넘겨 open.html 이 클릭 즉시 문의 중으로 바꿀 수 있는 전용 서명 URL 을 만든다. */
    var bridgeUrl = buildOpenPageUrl_(listingUrl, title, code, src.id);
    if (bridgeUrl) row.push({ text: '멘트 복사 · 상품 열기', url: bridgeUrl });
    else row.push({ text: '당근 상품 바로가기', url: listingUrl });
  }
  row.push({ text: '대리인 보드 열기', url: String(helperUrl || HELPER_URL) });
  var keyboard = [row];
  var askData = telegramCallbackData_('ask', src.id);
  var openData = telegramCallbackData_('open', src.id);
  if (askData && openData) {
    keyboard.push([
      { text: cur === 'asking' ? '✓ 문의 중' : '💬 문의 중', callback_data: askData },
      { text: cur === 'opened' ? '✓ 바로구매 열림' : '✅ 바로구매 열림', callback_data: openData }
    ]);
  }
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard } };
}

/* v46: (순수) 허용된 관리자 개인 chat id 목록 — TELEGRAM_ADMIN_CHAT_ID(쉼표 구분), 비면 TELEGRAM_CHAT_ID.
   양의 정수 개인 채팅만 허용한다(그룹방·채널 @이름은 제외 → 공용방에서 누르면 거부). */
function telegramAdminChatIds_(rawAdmin, rawChat) {
  var raw = String(rawAdmin == null ? '' : rawAdmin).trim();
  if (!raw) raw = String(rawChat == null ? '' : rawChat).trim();
  var parts = raw.split(',');
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var id = String(parts[i] == null ? '' : parts[i]).trim();
    if (/^\d{5,20}$/.test(id) && out.indexOf(id) < 0) out.push(id);
  }
  return out;
}

/* v46: 이 chat id 가 허용된 관리자 개인 채팅인지(스크립트 속성 기준 · 상수 시간 비교). */
function isTelegramAdminChat_(chatId, adminRaw, chatRaw) {
  var id = String(chatId == null ? '' : chatId).trim();
  if (!id) return false;
  var list = telegramAdminChatIds_(
    adminRaw !== undefined ? adminRaw : scriptProp_(TELEGRAM_ADMIN_CHAT_ID_PROP),
    chatRaw !== undefined ? chatRaw : scriptProp_(TELEGRAM_CHAT_ID_PROP)
  );
  var hit = false;
  for (var i = 0; i < list.length; i++) {
    if (constantTimeEquals_(id, list[i])) hit = true;
  }
  return hit;
}

/* v46: 웹훅 URL 쿼리 시크릿(tg_secret) 검증 — TELEGRAM_WEBHOOK_SECRET 이 16자 이상으로 저장돼 있을 때만 통과(상수 시간 비교).
   비어 있거나 짧으면 모두 거절(잠금 실패 = 안전). */
function validTelegramWebhookSecret_(provided, storedRaw) {
  var p = String(provided == null ? '' : provided).trim();
  if (p.length < TELEGRAM_WEBHOOK_SECRET_MIN_LEN) return false;
  var stored = String(storedRaw !== undefined ? storedRaw : scriptProp_(TELEGRAM_WEBHOOK_SECRET_PROP)).trim();
  if (stored.length < TELEGRAM_WEBHOOK_SECRET_MIN_LEN) return false;
  return constantTimeEquals_(p, stored);
}

/* v39: 텔레그램 chat id 형식 검증(숫자 id 또는 @채널명). */
function validTelegramChatId_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (/^-?\d{5,20}$/.test(s)) return s;
  if (/^@[A-Za-z0-9_]{4,32}$/.test(s)) return s;
  return '';
}

/* v39: 텔레그램 발송 대상 목록.
   - (1) 스크립트 속성 TELEGRAM_CHAT_ID = 공용 방(또는 관리자) · direct:false → 항상 HELPER_URL.
   - (2) (확장) `권한` 탭 telegramChatId 열이 있는 활성 담당 대리인 · direct:true → helperToken 있으면 개인 링크. */
function telegramTargets_(toRegion) {
  var out = [];
  var seen = {};
  function add(chatId, direct, helperToken) {
    var id = validTelegramChatId_(chatId);
    if (!id || seen[id]) return;
    seen[id] = true;
    out.push({ chatId: id, direct: !!direct, helperToken: direct ? validHelperToken_(helperToken) : '' });
  }
  add(scriptProp_(TELEGRAM_CHAT_ID_PROP), false, '');
  var rows = readPermissionRows_();
  for (var i = 0; i < rows.length; i++) {
    var em = normEmail_(rows[i][0]);
    if (!em || !isActiveFlag_(rows[i][4])) continue;
    if (String(rows[i][1] == null ? '' : rows[i][1]).trim().toLowerCase() !== 'helper') continue;
    var chatId = validTelegramChatId_(rows[i][8]);
    if (!chatId) continue;
    var a = permissionRowToAuth_(em, rows[i]);
    if (!a || !matchesRegions_(toRegion, a.regions, a.radiusKm)) continue;
    add(chatId, true, rows[i][7]);
  }
  return out;
}

/* v39/v46: 봇 토큰 형식 검증(숫자ID:영문·숫자·-·_) — URL 경로에 들어가므로 형식이 맞을 때만 돌려준다. */
function telegramBotToken_() {
  var botToken = scriptProp_(TELEGRAM_BOT_TOKEN_PROP);
  return botToken && /^[0-9]{5,20}:[A-Za-z0-9_-]{20,100}$/.test(botToken) ? botToken : '';
}

/* v46: 텔레그램 Bot API 공통 호출(answerCallbackQuery · editMessageText · setWebhook 등).
   - bot 토큰이 든 URL 은 로그·응답에 남기지 않는다(메서드 이름·상태 코드만 기록). */
function telegramApiPost_(method, payload) {
  var botToken = telegramBotToken_();
  if (!botToken) return { ok: false, error: 'not_configured' };
  var m = String(method == null ? '' : method);
  if (!/^[A-Za-z]{3,40}$/.test(m)) return { ok: false, error: 'invalid_method' };
  var resp = UrlFetchApp.fetch(TELEGRAM_API_BASE + botToken + '/' + m, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload || {}),
    muteHttpExceptions: true
  });
  var rc = resp ? resp.getResponseCode() : 0;
  if (rc < 200 || rc >= 300) {
    try { console.error('telegram_' + m + '_http_' + rc); } catch (e1) {}
    return { ok: false, error: 'http_' + rc };
  }
  /* v48: 응답 본문(JSON)도 돌려준다 — sendMessage 의 result.message_id 를 저장해 두기 위해서(파싱 실패는 null). */
  var data = null;
  try { data = JSON.parse(resp.getContentText()); } catch (e2) { data = null; }
  return { ok: true, data: data };
}

/* v39: 텔레그램 Bot API sendMessage 1건. 실패는 예외 대신 { ok:false, error } 로 돌려준다.
   v48: 응답에 result.message_id 가 있으면 { ok:true, messageId: <숫자> } 로 함께 돌려준다. */
function sendTelegramMessage_(chatId, msg) {
  if (!telegramBotToken_()) return { ok: false, error: 'not_configured' };
  if (!chatId || !msg) return { ok: false, error: 'not_configured' };
  var payload = {
    chat_id: chatId,
    text: msg.text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: msg.reply_markup
  };
  var res = telegramApiPost_('sendMessage', payload);
  if (!res.ok && String(res.error || '').indexOf('http_') === 0) {
    try { console.error('telegram_send_' + res.error); } catch (e1) {}
  }
  if (!res.ok) return res;
  var out = { ok: true };
  try {
    var result = res.data && typeof res.data === 'object' ? res.data.result : null;
    var mid = result && typeof result === 'object' ? Number(result.message_id) : 0;
    if (isFinite(mid) && mid > 0) out.messageId = Math.floor(mid);
  } catch (e3) {}
  return out;
}

/* v46: 인라인 버튼 콜백에 토스트 응답(answerCallbackQuery). text 는 180자 이내. */
function answerTelegramCallback_(callbackQueryId, toastText) {
  var cqId = String(callbackQueryId == null ? '' : callbackQueryId).trim();
  if (!cqId || cqId.length > 200) return { ok: false, error: 'invalid_callback_id' };
  return telegramApiPost_('answerCallbackQuery', {
    callback_query_id: cqId,
    text: text_(toastText, 180),
    show_alert: false
  });
}

/* v46: 알림 메시지를 현재 상태로 다시 그린다(editMessageText · HTML · 같은 버튼). */
function editTelegramMessage_(chatId, messageId, msg) {
  if (!msg || !msg.text) return { ok: false, error: 'invalid_message' };
  var mid = Number(messageId);
  if (!isFinite(mid) || mid <= 0) return { ok: false, error: 'invalid_message_id' };
  return telegramApiPost_('editMessageText', {
    chat_id: String(chatId),
    message_id: Math.floor(mid),
    text: msg.text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: msg.reply_markup
  });
}

/* v54: Apps Script CacheService 짧은 TTL 캐시 — 쓸 수 없으면 null(해당 기능만 조용히 건너뜀). */
function scriptCache_() {
  try {
    return CacheService.getScriptCache();
  } catch (e) {
    return null;
  }
}

/* v54: 텔레그램 웹훅 update_id 중복 차단.
   - 같은 update_id 가 TG_UPDATE_DEDUPE_TTL_SEC(600초) 안에 두 번 오면 true(이미 처리한 update → 재처리하면 안 됨).
   - 처음 보는 update_id 는 캐시에 기록하고 false.
   - update_id 가 없거나 형식이 틀리면 중복 판단을 하지 않고 false(기존처럼 처리).
   - 저장소 오류·캐시 없음이면 false(중복 차단만 건너뛰고 처리는 계속). */
function markTelegramUpdateSeen_(update) {
  try {
    if (!update || typeof update !== 'object') return false;
    var raw = update.update_id;
    if (raw === null || raw === undefined || raw === '') return false;
    var id = String(raw).trim();
    if (!/^\d{1,20}$/.test(id)) return false;
    var cache = scriptCache_();
    if (!cache) return false;
    var key = TG_UPDATE_CACHE_PREFIX + id;
    var seen = cache.get(key);
    if (seen !== null && seen !== undefined) return true;
    cache.put(key, '1', TG_UPDATE_DEDUPE_TTL_SEC);
    return false;
  } catch (e) {
    return false;
  }
}

/* v46: 텔레그램 웹훅 콜백(callback_query) 처리 — 텔레그램 안에서 상태를 바꾼다.
   - 순서: ① 웹훅 쿼리 시크릿(tg_secret) ② 관리자 개인 chat_id(from·chat 둘 다) ③ callback_data 형식.
     셋 중 하나라도 실패하면 시트·Telegram API 를 건드리지 않고 거절한다(공용방·타인 클릭 차단).
   - 상태 쓰기는 setStatus_ 와 같은 열(E 상태 · P reason 비움 · N updatedAt)이며, opened 로 '바뀔 때만'
     기존 notifyBuyerPush_ 로 그 요청(viewToken) 구독자에게 구매자 웹 푸시 1회를 보낸다.
   - 이미 같은 상태(중복 클릭)면 시트를 쓰지 않고 '이미 … 상태예요' 토스트 + 메시지 현재 상태만 다시 그린다.
   - 삭제됐거나 없는 요청이면 '요청을 찾을 수 없어요' 토스트만(시트 무변경). */
function handleTelegramCallback_(e, update) {
  var secretIn = (e && e.parameter && (e.parameter.tg_secret || e.parameter.secret)) || '';
  if (!validTelegramWebhookSecret_(secretIn)) return json_({ ok: false, error: 'unauthorized' });
  /* v54: 같은 update_id 재전송(텔레그램 재시도)은 시트·텔레그램을 건드리지 않고 바로 돌려준다. */
  if (markTelegramUpdateSeen_(update)) return json_({ ok: true, duplicate: true });
  var cq = (update && update.callback_query) || {};
  var msg = cq.message || {};
  var chatId = String((msg.chat && msg.chat.id) != null ? msg.chat.id : '').trim();
  var fromId = String((cq.from && cq.from.id) != null ? cq.from.id : '').trim();
  if (!isTelegramAdminChat_(chatId) || !isTelegramAdminChat_(fromId)) return json_({ ok: false, error: 'forbidden_chat' });
  /* v50: 대리인 신청 승인/거절 버튼(h_ok: / h_no:) — 웹훅 시크릿 + 관리자 개인 chat_id 검증을 통과한 요청만 여기까지 온다. */
  var applyCb = parseHelperApplyCallback_(cq.data);
  if (applyCb) return handleHelperApplyDecision_(cq, chatId, applyCb);
  var parsed = parseTelegramCallback_(cq.data);
  if (!parsed) {
    answerTelegramCallback_(cq.id, '알 수 없는 버튼이에요');
    return json_({ ok: false, error: 'invalid_callback' });
  }
  var status = parsed.status;
  var id = parsed.id;
  var label = status === 'opened' ? '바로구매 열림' : '문의 중';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) {
    answerTelegramCallback_(cq.id, '잠시 후 다시 눌러 주세요');
    return json_({ ok: false, error: 'busy' });
  }
  try {
    var sh = sheet_();
    var rows = readRows_(sh);
    var r = findRow_(rows, id);
    if (r < 0) {
      answerTelegramCallback_(cq.id, '요청을 찾을 수 없어요 (삭제됐거나 없는 요청)');
      return json_({ ok: false, error: 'not_found' });
    }
    var prev = rowToItem_(rows[r - 2]);
    var now = Date.now();
    var duplicate = prev.status === status;
    if (!duplicate) {
      sh.getRange(r, 5).setValue(status);
      sh.getRange(r, 16).setValue('');
      sh.getRange(r, 14).setValue(now);
      if (status === 'opened') {
        notifyBuyerPush_({ id: prev.id, code: prev.code, title: prev.title, reason: '', viewToken: rowViewToken_(rows[r - 2]) }, 'opened');
      }
    }
    answerTelegramCallback_(cq.id, duplicate
      ? ('이미 ' + label + ' 상태예요')
      : (status === 'opened' ? '✅ 바로구매 열림 처리 완료' : '💬 문의 중 처리 완료'));
    var cur = rowToItem_(rows[r - 2]);
    cur.status = status;
    if (!duplicate) { cur.reason = ''; cur.updatedAt = now; }
    var render = buildTelegramMessage_(cur, findAssignedHelper_(cur.toRegion || ''), HELPER_URL, status);
    editTelegramMessage_(chatId, msg.message_id, render);
    return json_({ ok: true, id: id, status: status, duplicate: duplicate });
  } finally {
    lock.releaseLock();
  }
}

/* v49: (순수) 텔레그램 개인 채팅 메시지에서 /start 딥링크 페이로드를 꺼낸다.
   - /start 명령이 아니면 null → 호출부가 조용히 무시한다(일반 대화·다른 명령에 답하지 않음).
   - /start 명령이지만 페이로드가 없거나 형식(영문·숫자·-·_ 24~64자 — helperToken 형식 중 텔레그램 start 파라미터 64자 상한)이 아니면 ''
     → 호출부가 일반 실패 안내만 보낸다.
   - 형식이 맞으면 페이로드 문자열. */
function parseTelegramStartCommand_(text) {
  var s = String(text == null ? '' : text).trim();
  var m = /^\/start(?:@[A-Za-z0-9_]{1,64})?(?:\s+([\s\S]+))?$/.exec(s);
  if (!m) return null;
  var payload = String(m[1] == null ? '' : m[1]).trim();
  if (!TELEGRAM_START_PAYLOAD_RE.test(payload)) return '';
  return payload;
}

/* v49: (순수) 텔레그램 /start 연결 완료 안내 문구 — 이름·담당 권역을 HTML 이스케이프해 넣는다.
   - regions 는 parseRegionList_ 결과(예: ['대구 북구'] · ['*'] · []). */
function buildTelegramStartConfirmText_(name, regions) {
  var nm = escapeTelegramHtml_(text_(name, 40) || '대리인');
  var list = regions || [];
  var regionText = '미설정';
  if (list.length) regionText = list.indexOf('*') >= 0 ? '전체 지역' : list.join(', ');
  return '✅ ' + nm + '님, 당근 바로구매 알림이 연결됐어요!\n담당 권역(' + escapeTelegramHtml_(regionText) + ') 요청이 오면 여기로 바로 보내 드릴게요.';
}

/* v49: 텔레그램 웹훅 일반 메시지(message) 처리 — /start <helperToken> 딥링크로 대리인 개인 chat_id 를 연결한다.
   - 순서: ① 웹훅 쿼리 시크릿(tg_secret) ② 개인 채팅(private) + 숫자 chat id ③ /start <페이로드>.
     셋 중 하나라도 아니면 시트·Telegram API 를 건드리지 않고 조용히 무시한다({ ok:true, ignored:true }).
   - 페이로드가 /start 명령이지만 비었거나 형식이 틀리면 일반 실패 안내를 1통 보낸다.
   - 스크립트 잠금 안에서 `권한` 탭을 다시 읽어 활성 role=helper 행의 helperToken 과 상수 시간 비교로만 찾는다(admin 행 불가).
     일치하면 그 행의 telegramChatId 열(머리글 이름으로 탐색 · 없으면 J열에 자동 생성)에 String(chat.id)를 쓰고
     이름·담당 권역을 담은 확인 메시지를 보낸다. 일치하는 행이 없으면 어느 토큰이 틀렸는지 밝히지 않고 같은 일반 실패 안내만 보낸다.
   - 토큰·chat id 는 응답·로그·안내 문구에 남기지 않는다. */
function handleTelegramMessage_(e, update) {
  var secretIn = (e && e.parameter && (e.parameter.tg_secret || e.parameter.secret)) || '';
  if (!validTelegramWebhookSecret_(secretIn)) return json_({ ok: false, error: 'unauthorized' });
  /* v54: 같은 update_id 재전송(텔레그램 재시도)은 확인 메시지를 또 보내지 않고 바로 돌려준다. */
  if (markTelegramUpdateSeen_(update)) return json_({ ok: true, duplicate: true });
  var msg = (update && update.message) || {};
  var chat = msg.chat || {};
  if (String(chat.type == null ? '' : chat.type) !== 'private') return json_({ ok: true, ignored: true });
  var chatId = String(chat.id != null ? chat.id : '').trim();
  if (!/^\d{5,20}$/.test(chatId)) return json_({ ok: true, ignored: true });
  var payload = parseTelegramStartCommand_(msg.text);
  if (payload === null) return json_({ ok: true, ignored: true });
  if (!payload) {
    sendTelegramMessage_(chatId, { text: TELEGRAM_START_FAIL_TEXT });
    return json_({ ok: true, linked: false });
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
  var replyText = TELEGRAM_START_FAIL_TEXT;
  var linked = false;
  try {
    var sh = permissionSheet_(true);
    var lastCol = Math.max(sh.getLastColumn(), PERM_HELPER_TOKEN_COL, PERM_TELEGRAM_CHAT_ID_COL);
    var header = sh.getRange(1, 1, 1, lastCol).getValues()[0] || [];
    var tokenCol = helperTokenColInHeader_(header);
    var last = sh.getLastRow();
    var hitRow = -1;
    var hitName = '';
    var hitRegions = [];
    if (tokenCol && last >= 2) {
      var values = sh.getRange(2, 1, last - 1, Math.max(lastCol, tokenCol)).getValues();
      for (var i = 0; i < values.length; i++) {
        var row = values[i];
        var role = String(row[1] == null ? '' : row[1]).trim().toLowerCase();
        if (role !== 'helper') continue;
        if (!isActiveFlag_(row[4])) continue;
        var stored = validHelperToken_(plain_(row[tokenCol - 1]));
        if (!stored) continue;
        if (constantTimeEquals_(payload, stored) && hitRow < 0) {
          hitRow = i + 2;
          hitName = text_(plain_(row[2]), 40) || '대리인';
          hitRegions = parseRegionList_(plain_(row[3]));
        }
      }
    }
    if (hitRow > 0) {
      var chatCol = telegramChatIdColInHeader_(header);
      if (!chatCol) chatCol = ensureTelegramChatIdHeader_(sh);
      var target = sh.getRange(hitRow, chatCol);
      try { target.setNumberFormat('@'); } catch (eFmt) {}
      target.setValue(chatId);
      replyText = buildTelegramStartConfirmText_(hitName, hitRegions);
      linked = true;
    }
  } finally {
    lock.releaseLock();
  }
  sendTelegramMessage_(chatId, { text: replyText });
  return json_(linked ? { ok: true, linked: true } : { ok: true, linked: false });
}

/* =====================================================================
   v50: 대리인 자동 신청(apply.html) — helper_apply · 관리자 텔레그램 승인/거절
   - apply.html 이 공개 POST { action:'helper_apply', name, email, region1, region2?, hp_field } 를 보낸다.
     필수는 활동명·이메일·유효 지역 1곳 이상. 동네 2(region2)는 선택이며 같은 지역이면 하나로 합친다.
   - 검증을 통과하면 `대리인신청` 탭에 신청 기록(appId = app_<hex8>)을 남기고, `권한` 탭에 role='pending' · active=FALSE 대기 행을 추가한다.
     대기 행은 active=FALSE 이고 permissionRowToAuth_ 가 pending/rejected 행을 항상 비활성으로 보므로 로그인·전용 링크·담당 배정·
     푸시·텔레그램 대상 어디에도 잡히지 않는다.
   - 관리자 개인 텔레그램으로만 [새 대리인 신청] 알림을 보낸다(버튼 ✅ 승인 h_ok:<appId> / ❌ 거절 h_no:<appId>).
   - 승인: 권한 행 role='helper' · active=TRUE · 40자 helperToken(이미 유효한 토큰이 있으면 재사용) + 관리자에게 전용 링크가 든 전달용 메시지 1통.
     두 번 눌러도 중복 행·토큰 재발급·전달용 메시지 재발송 없음. 거절: role='rejected' · active=FALSE.
   - helperToken·관리자 비밀값은 응답·apply.html 에 절대 넣지 않는다(전용 링크는 관리자 텔레그램 메시지에만).
   ===================================================================== */

/* v50: (순수) 신청 이메일 기본 형식 검증 — 소문자로 정규화한 값을 넣는다. 형식이 아니면 ''. */
function validApplyEmail_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s || s.length > 254 || s.indexOf('..') >= 0) return '';
  return HELPER_APPLY_EMAIL_RE.test(s) ? s : '';
}

/* v50: 시/도 이름 긴 것부터 — 붙여 쓴 입력("대구광역시북구")의 앞부분을 찾을 때 쓴다. */
var APPLY_SIDO_NAMES_ = (function () {
  var keys = [];
  for (var k in SIDO_CANON_) {
    if (Object.prototype.hasOwnProperty.call(SIDO_CANON_, k)) keys.push(k);
  }
  keys.sort(function (a, b) { return b.length - a.length; });
  return keys;
})();

/* v50: (순수) 신청 지역 정규화 — 시/도 약칭 + 시/군/구(+동) 형식으로 맞춘다.
   - 구분자(> / | · ,)와 붙여 쓴 시/도를 정리한다. 예) "대구광역시 > 북구 산격동" → "대구 북구 산격동"
   - 시/도를 알 수 없거나 시·도만 있고 시/군/구가 없으면 '' (너무 넓은 지역은 받지 않는다 · 세종은 예외). */
function normalizeApplyRegion_(raw) {
  var s = text_(raw, 60);
  if (!s) return '';
  var norm = normRegionText_(s);
  if (!norm) return '';
  var tokens = norm.split(' ');
  var first = tokens[0];
  var sido = '';
  var rest = tokens.slice(1);
  if (Object.prototype.hasOwnProperty.call(SIDO_CANON_, first)) {
    sido = SIDO_CANON_[first];
  } else {
    for (var p = 0; p < APPLY_SIDO_NAMES_.length; p++) {
      var nm = APPLY_SIDO_NAMES_[p];
      if (first.length > nm.length && first.indexOf(nm) === 0) {
        sido = SIDO_CANON_[nm];
        rest = [first.slice(nm.length)].concat(rest);
        break;
      }
    }
  }
  if (!sido) return '';
  if (sido === '세종') return '세종';
  if (!rest.length) return '';
  var hasSgg = false;
  for (var i = 0; i < rest.length; i++) {
    if (rest[i].length >= 2 && /[구군시]$/.test(rest[i])) { hasSgg = true; break; }
  }
  if (!hasSgg) return '';
  return sido + ' ' + rest.slice(0, 4).join(' ');
}

/* v50: (순수) 신청 지역 목록(동네 1~2곳) 정규화 — 쉼표로 이은 두 곳까지 중복 없이 돌려준다.
   - 필수: region1(또는 예전 이름 region · regions 목록의 첫 항목). 없거나 형식이 틀리면 [].
   - 선택: region2(또는 regions 목록의 둘째 항목). 비었으면 무시하고, 값이 있는데 형식이 틀리면 [] (거절).
   - 두 곳이 같은 지역이면 하나만 남긴다. 예) { region1:'대구광역시 북구', region2:'대구 중구' } → ['대구 북구','대구 중구'] */
function normalizeApplyRegions_(src) {
  var s = (src && typeof src === 'object') ? src : {};
  var firstRaw = String(s.region1 == null ? '' : s.region1).trim() || String(s.region == null ? '' : s.region).trim();
  var secondRaw = String(s.region2 == null ? '' : s.region2).trim();
  if (!firstRaw && s.regions != null) {
    if (Object.prototype.toString.call(s.regions) === '[object Array]') {
      firstRaw = String(s.regions.length ? s.regions[0] : '').trim();
      if (!secondRaw) secondRaw = String(s.regions.length > 1 ? s.regions[1] : '').trim();
    } else {
      var parts = String(s.regions == null ? '' : s.regions).split(/[,;\n\r]+/);
      firstRaw = parts.length ? String(parts[0]).trim() : '';
      if (!secondRaw && parts.length > 1) secondRaw = parts.slice(1).join(' ').trim();
    }
  }
  var r1 = normalizeApplyRegion_(firstRaw);
  if (!r1) return [];
  var out = [r1];
  if (secondRaw) {
    var r2 = normalizeApplyRegion_(secondRaw);
    if (!r2) return [];
    if (r2 !== r1) out.push(r2);
  }
  return out;
}

/* v50: (순수) 대리인 신청 승인/거절 버튼 callback_data 파싱 — `h_ok:<appId>` | `h_no:<appId>`. 형식이 다르면 null. */
function parseHelperApplyCallback_(data) {
  var s = String(data == null ? '' : data);
  if (!s || utf8ByteLength_(s) > TELEGRAM_CALLBACK_DATA_MAX) return null;
  var m = /^h_(ok|no):(app_[a-f0-9]{8})$/.exec(s);
  if (!m) return null;
  return { decision: m[1] === 'ok' ? 'approve' : 'reject', appId: m[2] };
}

/* v50: (순수) 관리자 텔레그램 [새 대리인 신청] 메시지 + 승인/거절 인라인 버튼.
   최소 항목만 보여 준다: 활동명 · 이메일 · 지역(쉼표 구분 두 곳까지) · 상태. */
function buildHelperApplyTelegramMessage_(app, status) {
  var a = app || {};
  var st = status === HELPER_APP_STATUS_APPROVED ? HELPER_APP_STATUS_APPROVED
    : (status === HELPER_APP_STATUS_REJECTED ? HELPER_APP_STATUS_REJECTED : HELPER_APP_STATUS_PENDING);
  var lines = [];
  lines.push('<b>[새 대리인 신청]</b>');
  lines.push('활동명: ' + escapeTelegramHtml_(text_(a.name, 20) || '이름 없음'));
  lines.push('이메일: ' + escapeTelegramHtml_(String(a.email == null ? '' : a.email)));
  lines.push('지역: ' + escapeTelegramHtml_(text_(a.regions, 120) || '미입력'));
  if (st === HELPER_APP_STATUS_APPROVED) lines.push('상태: ✅ 승인 완료');
  else if (st === HELPER_APP_STATUS_REJECTED) lines.push('상태: ❌ 거절됨');
  else lines.push('상태: ⏳ 검토 대기');
  var msg = { text: lines.join('\n') };
  var appId = String(a.appId == null ? '' : a.appId);
  if (st === HELPER_APP_STATUS_PENDING) {
    var okData = 'h_ok:' + appId;
    var noData = 'h_no:' + appId;
    if (HELPER_APP_ID_RE.test(appId) && utf8ByteLength_(okData) <= TELEGRAM_CALLBACK_DATA_MAX && utf8ByteLength_(noData) <= TELEGRAM_CALLBACK_DATA_MAX) {
      msg.reply_markup = { inline_keyboard: [[{ text: '✅ 승인', callback_data: okData }, { text: '❌ 거절', callback_data: noData }]] };
    }
  } else {
    msg.reply_markup = { inline_keyboard: [] };
  }
  return msg;
}

/* v50: (순수) 승인 후 관리자가 대리인에게 그대로 전달할 전용 링크 메시지. 토큰이 형식에 맞지 않으면 null.
   v52: 전용 보드 링크와 함께 텔레그램 1탭 알림 연결 딥링크(t.me/<봇>?start=<helperToken>)도 넣는다. */
function buildHelperForwardMessage_(name, token) {
  var tk = validHelperToken_(token);
  if (!tk) return null;
  var nm = escapeTelegramHtml_(text_(name, 20) || '대리인');
  var link = HELPER_URL + '?k=' + encodeURIComponent(tk);
  var lines = [
    '✅ ' + nm + '님 대리인 승인이 완료됐어요!',
    '',
    '아래 전용 링크를 그대로 복사해서 ' + nm + '님에게 보내 주세요.',
    '',
    '1) 전용 대리인 보드',
    link
  ];
  if (TELEGRAM_START_TOKEN_RE.test(tk)) {
    lines.push('');
    lines.push('2) 텔레그램 알림 바로 연결 (링크를 누르고 시작(Start) 한 번)');
    lines.push('https://t.me/' + TELEGRAM_BOT_USERNAME + '?start=' + encodeURIComponent(tk));
  }
  lines.push('');
  lines.push('텔레그램을 안 쓰면 보드 하단 [브라우저 알림 켜기]를 누르면 돼요.');
  return { text: lines.join('\n') };
}

/* v53: (순수) 대리인에게 보내는 전용 링크 안내문 — 당근 관리자 보드 미니앱의 `안내문 복사` 와 같은 문구(v53).
   보드 하단 `브라우저 알림 켜기` 안내(v59+)에 맞춘다. 토큰이 형식에 맞지 않으면 null.
   텔레그램 HTML 모드로 보내므로 이름은 이스케이프한다. */
function buildHelperOnboardingMessage_(name, token) {
  var tk = validHelperToken_(token);
  if (!tk) return null;
  var nm = escapeTelegramHtml_(text_(name, 20) || '대리인');
  var lines = [
    '✅ ' + nm + '님 대리인 전용 링크 안내예요!',
    '',
    '1) 전용 대리인 보드',
    HELPER_URL + '?k=' + encodeURIComponent(tk),
    '',
    '2) 텔레그램 알림 바로 연결 (링크를 누르고 시작(Start) 한 번)',
    'https://t.me/' + TELEGRAM_BOT_USERNAME + '?start=' + encodeURIComponent(tk),
    '',
    '텔레그램을 안 쓰면 보드 하단 [브라우저 알림 켜기]를 누르면 돼요.'
  ];
  return { text: lines.join('\n') };
}

/* v53: 관리자 전용 — 대리인 개인 텔레그램(telegramChatId)으로 전용 링크 안내문을 다시 보낸다.
   - 활성 role=helper 행만 · helperToken 이 유효하고 telegramChatId 가 숫자(5~20자)일 때만 발송한다.
   - 응답에도 helperToken·telegramChatId 를 담지 않는다. */
function helperResendTelegram_(email) {
  var target = normEmail_(email);
  if (!target) return { ok: false, error: 'invalid_email' };
  var sh = permissionSheet_(true);
  var lastCol = Math.max(sh.getLastColumn(), PERM_HELPER_TOKEN_COL, PERM_TELEGRAM_CHAT_ID_COL);
  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var tokenCol = helperTokenColInHeader_(header);
  var chatCol = telegramChatIdColInHeader_(header);
  var maxCol = Math.max(lastCol, tokenCol || 0, chatCol || 0);
  var last = sh.getLastRow();
  if (last < 2) return { ok: false, error: 'not_found' };
  var values = sh.getRange(2, 1, last - 1, maxCol).getValues();
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    if (normEmail_(plain_(row[0])) !== target) continue;
    var role = String(row[1] == null ? '' : row[1]).trim().toLowerCase();
    if (role !== 'helper') continue;
    if (!isActiveFlag_(row[4])) continue;
    var tk = validHelperToken_(tokenCol ? plain_(row[tokenCol - 1]) : '');
    if (!tk) return { ok: false, error: 'no_token' };
    var rawChat = chatCol ? plain_(row[chatCol - 1]) : '';
    var chatId = String(rawChat == null ? '' : rawChat).trim();
    if (!/^\d{5,20}$/.test(chatId)) return { ok: false, error: 'not_connected' };
    var msg = buildHelperOnboardingMessage_(plain_(row[2]), tk);
    if (!msg) return { ok: false, error: 'no_token' };
    /* v54: 같은 이메일로 발송 성공 뒤 30초 동안은 다시 보내지 않는다(연타 쿨다운). */
    var cooldownKey = HELPER_RESEND_CACHE_PREFIX + target;
    var cache = scriptCache_();
    if (cache) {
      try {
        var cooling = cache.get(cooldownKey);
        if (cooling !== null && cooling !== undefined) return { ok: false, error: 'cooldown', retryAfterSec: HELPER_RESEND_COOLDOWN_SEC };
      } catch (eCool) {}
    }
    var sent = sendTelegramMessage_(chatId, { text: msg.text });
    if (!sent || !sent.ok) return { ok: false, error: (sent && sent.error) || 'send_failed' };
    if (cache) {
      try { cache.put(cooldownKey, '1', HELPER_RESEND_COOLDOWN_SEC); } catch (ePut) {}
    }
    return { ok: true, email: target, sent: true };
  }
  return { ok: false, error: 'not_found' };
}

/* v50: `대리인신청` 탭 — 없을 때만 만들고 헤더를 보장한다(기존 시트 구조는 건드리지 않는다). */
function helperApplySheet_(createIfMissing) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sh = ss.getSheetByName(HELPER_APP_SHEET_NAME);
  if (!sh) {
    if (!createIfMissing) return null;
    sh = ss.insertSheet(HELPER_APP_SHEET_NAME);
  }
  var first = sh.getLastRow() >= 1 ? String(sh.getRange(1, 1).getValue()) : '';
  if (first !== 'appId') {
    if (sh.getMaxColumns() < HELPER_APP_HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), HELPER_APP_HEADERS.length - sh.getMaxColumns());
    }
    sh.getRange(1, 1, 1, HELPER_APP_HEADERS.length).setValues([HELPER_APP_HEADERS]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/* 편집기에서 한 번 실행해 `대리인신청` 탭 생성을 점검·보장하는 수동 헬퍼. */
function ensureHelperApplySheet() {
  return helperApplySheet_(true).getName();
}

/* v50: 새 신청 ID — app_ + hex 8자(중복이면 최대 8회 다시 뽑는다). */
function newHelperAppId_(taken) {
  var used = taken || {};
  for (var i = 0; i < 8; i++) {
    var id = 'app_' + String(Utilities.getUuid()).replace(/-/g, '').toLowerCase().slice(0, 8);
    if (HELPER_APP_ID_RE.test(id) && !used[id]) return id;
  }
  return '';
}

/* v50: 이미 쓰는 helperToken 과 겹치지 않는 새 40자 hex 토큰. 실패하면 ''. */
function newUniqueHelperToken_(taken) {
  var used = taken || [];
  for (var k = 0; k < 5; k++) {
    var t = newHelperToken_();
    if (validHelperToken_(t) && used.indexOf(t) < 0) return t;
  }
  return '';
}

/* v50: 공개 action helper_apply 처리(doPost 가 락을 잡고 부른다). 결과 객체를 돌려준다. */
function helperApply_(src) {
  var s = (src && typeof src === 'object') ? src : {};
  /* 허니팟 — 사람에게는 보이지 않는 칸. 채워져 있으면 아무것도 저장하지 않고 성공처럼 응답한다. */
  if (String(s.hp_field == null ? '' : s.hp_field).trim()) return { ok: true, received: true };
  var emailRaw = String(s.email == null ? '' : s.email).trim();
  if (!emailRaw || emailRaw.length > 254) return { ok: false, error: 'invalid_email' };
  var email = validApplyEmail_(normEmail_(emailRaw));
  if (!email) return { ok: false, error: 'invalid_email' };
  var name = text_(s.name, 20).replace(/^[=+\-@\s]+/, '').trim();
  if (!name) return { ok: false, error: 'invalid_name' };
  var regions = normalizeApplyRegions_(s);
  if (!regions.length) return { ok: false, error: 'invalid_region' };
  var region = regions.join(', ');

  /* 같은 이메일이 이미 대리인·관리자·검토 대기 중이면 거절(거절된 신청만 다시 신청할 수 있다). */
  var permRows = readPermissionRows_();
  for (var i = 0; i < permRows.length; i++) {
    if (normEmail_(plain_(permRows[i][0])) !== email) continue;
    var role = String(permRows[i][1] == null ? '' : permRows[i][1]).trim().toLowerCase();
    if (role === 'rejected') continue;
    return { ok: false, error: 'duplicate_apply' };
  }

  var ash = helperApplySheet_(true);
  var aLast = ash.getLastRow();
  var apps = aLast >= 2 ? ash.getRange(2, 1, aLast - 1, HELPER_APP_HEADERS.length).getValues() : [];
  var now = Date.now();
  var recent = 0;
  var taken = {};
  for (var a = 0; a < apps.length; a++) {
    taken[String(plain_(apps[a][0])).trim()] = true;
    var st = String(plain_(apps[a][HELPER_APP_COL_STATUS - 1])).trim().toLowerCase();
    if (normEmail_(plain_(apps[a][1])) === email && st === HELPER_APP_STATUS_PENDING) return { ok: false, error: 'duplicate_apply' };
    if ((Number(plain_(apps[a][HELPER_APP_COL_CREATED - 1])) || 0) > now - HELPER_APP_RATE_WINDOW_MS) recent++;
  }
  if (apps.length >= HELPER_APP_MAX_ROWS) return { ok: false, error: 'full' };
  if (recent >= HELPER_APP_RATE_MAX) return { ok: false, error: 'rate_limited' };
  var appId = newHelperAppId_(taken);
  if (!appId) return { ok: false, error: 'server_error' };

  var iso = new Date(now).toISOString();
  var app = { appId: appId, email: email, name: name, regions: region };
  ash.appendRow([appId, email, name, region, HELPER_APP_STATUS_PENDING, now, now]);
  /* `권한` 탭에는 안전한 대기 행만 — role=pending · active=FALSE (토큰 없음 · 로그인/배정/알림 대상 제외). */
  var psh = permissionSheet_(true);
  var pRow = psh.getLastRow() + 1;
  psh.getRange(pRow, 1, 1, PERM_HEADERS.length).setValues([[email, HELPER_APP_STATUS_PENDING, name, region, false, iso]]);

  notifyHelperApplyTelegram_(app);
  return { ok: true, received: true };
}

/* v50: 관리자 개인 텔레그램으로만 [새 대리인 신청] 알림(설정 없으면 조용히 스킵 · 실패는 격리). */
function notifyHelperApplyTelegram_(app) {
  try {
    if (!telegramBotToken_()) return 0;
    var ids = telegramAdminChatIds_(scriptProp_(TELEGRAM_ADMIN_CHAT_ID_PROP), scriptProp_(TELEGRAM_CHAT_ID_PROP));
    if (!ids.length) return 0;
    var msg = buildHelperApplyTelegramMessage_(app, HELPER_APP_STATUS_PENDING);
    if (!msg.reply_markup) return 0;
    var sent = 0;
    for (var i = 0; i < ids.length; i++) {
      try {
        var r = sendTelegramMessage_(ids[i], msg);
        if (r && r.ok) sent++;
      } catch (e1) {}
    }
    return sent;
  } catch (e) {
    try { console.error('helper_apply_telegram_failed: ' + String((e && e.message) || e)); } catch (e2) {}
    return 0;
  }
}

/* v50: 승인 — `권한` 행을 role=helper · active=TRUE 로 바꾸고 helperToken 을 보장한다.
   - 우선순위: 활성 helper 행 > pending 행 > 그 밖의 행. 이미 활성 helper + 토큰이 있으면 아무것도 쓰지 않고 그 토큰을 돌려준다(idempotent).
   - allowCreate=false 이면 새 행을 만들지 않는다(중복 승인 클릭 시 행 중복 방지).
   - allowReactivate=false 이면 비활성 행을 다시 켜지 않는다(이미 승인된 버튼을 다시 눌러 관리자가 꺼 둔 대리인이 되살아나지 않게). */
function activateHelperPermission_(app, allowCreate, allowReactivate) {
  var email = normEmail_(app && app.email);
  if (!email) return { token: '', generated: false, changed: false };
  var sh = permissionSheet_(true);
  var lastCol = Math.max(sh.getLastColumn(), PERM_HELPER_TOKEN_COL, PERM_TELEGRAM_CHAT_ID_COL);
  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var tokenCol = helperTokenColInHeader_(header);
  if (!tokenCol) tokenCol = ensureHelperTokenHeader_(sh);
  var maxCol = Math.max(lastCol, tokenCol);
  var last = sh.getLastRow();
  var values = last >= 2 ? sh.getRange(2, 1, last - 1, maxCol).getValues() : [];
  var taken = [];
  var pick = -1;
  var pickRank = 0;
  var pickRole = '';
  var pickToken = '';
  for (var i = 0; i < values.length; i++) {
    var tk = validHelperToken_(plain_(values[i][tokenCol - 1]));
    if (tk) taken.push(tk);
    if (normEmail_(plain_(values[i][0])) !== email) continue;
    var rRole = String(values[i][1] == null ? '' : values[i][1]).trim().toLowerCase();
    var rank = rRole === 'helper' ? 3 : (rRole === HELPER_APP_STATUS_PENDING ? 2 : 1);
    if (rank > pickRank) {
      pick = i + 2;
      pickRank = rank;
      pickRole = rRole;
      pickToken = tk;
    }
  }
  var iso = new Date().toISOString();
  if (pick > 0) {
    var rowActive = isActiveFlag_(values[pick - 2][4]);
    if (pickRole === 'helper' && rowActive && pickToken) return { token: pickToken, generated: false, changed: false };
    if (allowReactivate === false) return { token: '', generated: false, changed: false };
    var tok = pickToken || newUniqueHelperToken_(taken);
    if (!tok) return { token: '', generated: false, changed: false };
    sh.getRange(pick, 2).setValue('helper');
    sh.getRange(pick, 5).setValue(true);
    sh.getRange(pick, 6).setValue(iso);
    if (!pickToken) sh.getRange(pick, tokenCol).setValue(tok);
    return { token: tok, generated: !pickToken, changed: true };
  }
  if (!allowCreate) return { token: '', generated: false, changed: false };
  var newTok = newUniqueHelperToken_(taken);
  if (!newTok) return { token: '', generated: false, changed: false };
  var newRow = last + 1;
  sh.getRange(newRow, 1, 1, PERM_HEADERS.length).setValues([[email, 'helper', text_(app.name, 20) || '대리인', text_(app.regions, 120), true, iso]]);
  sh.getRange(newRow, tokenCol).setValue(newTok);
  return { token: newTok, generated: true, changed: true };
}

/* v50: 거절 — 같은 이메일의 대기(pending) 행을 우선 골라 role='rejected' · active=FALSE 로 바꾼다(이미 helper/admin 인 행은 건드리지 않는다). */
function setHelperPermissionState_(email, role, active, now) {
  var em = normEmail_(email);
  if (!em) return false;
  var sh = permissionSheet_(true);
  var last = sh.getLastRow();
  if (last < 2) return false;
  var values = sh.getRange(2, 1, last - 1, PERM_HEADERS.length).getValues();
  var pick = -1;
  var pickRank = 0;
  for (var i = 0; i < values.length; i++) {
    if (normEmail_(plain_(values[i][0])) !== em) continue;
    var cur = String(values[i][1] == null ? '' : values[i][1]).trim().toLowerCase();
    if (cur === 'helper' || cur === 'admin') continue;
    var rank = cur === HELPER_APP_STATUS_PENDING ? 2 : 1;
    if (rank > pickRank) { pick = i + 2; pickRank = rank; }
  }
  if (pick < 0) return false;
  sh.getRange(pick, 2).setValue(role);
  sh.getRange(pick, 5).setValue(!!active);
  sh.getRange(pick, 6).setValue(new Date(now || Date.now()).toISOString());
  return true;
}

/* v50: 텔레그램 h_ok:/h_no: 콜백 처리 — handleTelegramCallback_ 의 웹훅 시크릿·관리자 개인 chat_id 검증을 통과한 뒤에만 불린다. */
function handleHelperApplyDecision_(cq, chatId, parsed) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) {
    answerTelegramCallback_(cq.id, '잠시 후 다시 눌러 주세요');
    return json_({ ok: false, error: 'busy' });
  }
  try {
    var ash = helperApplySheet_(true);
    var aLast = ash.getLastRow();
    var ar = -1;
    var app = null;
    if (aLast >= 2) {
      var avals = ash.getRange(2, 1, aLast - 1, HELPER_APP_HEADERS.length).getValues();
      for (var i = 0; i < avals.length; i++) {
        if (String(plain_(avals[i][0])).trim() !== parsed.appId) continue;
        ar = i + 2;
        app = {
          appId: parsed.appId,
          email: normEmail_(plain_(avals[i][1])),
          name: text_(plain_(avals[i][2]), 20),
          regions: plain_(avals[i][3]),
          status: String(plain_(avals[i][HELPER_APP_COL_STATUS - 1])).trim().toLowerCase()
        };
        break;
      }
    }
    if (!app) {
      answerTelegramCallback_(cq.id, '신청을 찾을 수 없어요');
      return json_({ ok: false, error: 'not_found' });
    }
    var msgId = Number(cq.message && cq.message.message_id) || 0;
    var now = Date.now();
    if (parsed.decision === 'reject') {
      if (app.status === HELPER_APP_STATUS_APPROVED) {
        answerTelegramCallback_(cq.id, '이미 승인된 신청이에요');
        if (msgId > 0) editTelegramMessage_(chatId, msgId, buildHelperApplyTelegramMessage_(app, HELPER_APP_STATUS_APPROVED));
        return json_({ ok: false, error: 'already_approved' });
      }
      var alreadyRejected = app.status === HELPER_APP_STATUS_REJECTED;
      if (!alreadyRejected) {
        ash.getRange(ar, HELPER_APP_COL_STATUS).setValue(HELPER_APP_STATUS_REJECTED);
        ash.getRange(ar, HELPER_APP_COL_UPDATED).setValue(now);
        setHelperPermissionState_(app.email, HELPER_APP_STATUS_REJECTED, false, now);
      }
      answerTelegramCallback_(cq.id, alreadyRejected ? '이미 거절된 신청이에요' : '❌ 거절 처리 완료');
      if (msgId > 0) editTelegramMessage_(chatId, msgId, buildHelperApplyTelegramMessage_(app, HELPER_APP_STATUS_REJECTED));
      return json_({ ok: true, appId: parsed.appId, status: HELPER_APP_STATUS_REJECTED, duplicate: alreadyRejected });
    }
    if (app.status === HELPER_APP_STATUS_APPROVED) {
      /* idempotent — 두 번 눌러도 행 추가·토큰 재발급·전달용 메시지 재발송 없음. 비활성 행도 되살리지 않는다. */
      var again = activateHelperPermission_(app, false, false);
      answerTelegramCallback_(cq.id, '이미 승인된 신청이에요');
      if (msgId > 0) editTelegramMessage_(chatId, msgId, buildHelperApplyTelegramMessage_(app, HELPER_APP_STATUS_APPROVED));
      return json_({ ok: true, appId: parsed.appId, status: HELPER_APP_STATUS_APPROVED, duplicate: true, linkSent: false });
    }
    var act = activateHelperPermission_(app, true);
    if (!act || !act.token) {
      answerTelegramCallback_(cq.id, '승인 처리에 실패했어요. 잠시 후 다시 시도해 주세요');
      return json_({ ok: false, error: 'server_error' });
    }
    ash.getRange(ar, HELPER_APP_COL_STATUS).setValue(HELPER_APP_STATUS_APPROVED);
    ash.getRange(ar, HELPER_APP_COL_UPDATED).setValue(now);
    answerTelegramCallback_(cq.id, '✅ 승인 완료 · 전달용 메시지를 보냈어요');
    if (msgId > 0) editTelegramMessage_(chatId, msgId, buildHelperApplyTelegramMessage_(app, HELPER_APP_STATUS_APPROVED));
    var fwd = buildHelperForwardMessage_(app.name, act.token);
    var sent = fwd ? sendTelegramMessage_(chatId, fwd) : { ok: false };
    return json_({ ok: true, appId: parsed.appId, status: HELPER_APP_STATUS_APPROVED, duplicate: false, linkSent: !!(sent && sent.ok) });
  } finally {
    lock.releaseLock();
  }
}

/* v48: 발송한 텔레그램 알림 메시지의 chat_id·message_id 를 요청 id 별로 보관한다(스크립트 속성 전용).
   - 키: `TG_NOTICE_<id>`, 값: JSON [{ c: chatId, m: messageId, h: helperUrl(개인 전용 링크일 때만) }] — 요청당 최대 6개.
   - 최근 TG_NOTICE_MAX_IDS(200)개 id 만 남기고 오래된 키는 지운다(스크립트 속성 용량 보호).
   - 실패해도 알림 발송 add 응답에 영향을 주지 않는다. */
function telegramNoticeKey_(id) {
  return TG_NOTICE_PROP_PREFIX + safeId_(id);
}

function readTelegramNotices_(id) {
  var sid = safeId_(id);
  if (!sid) return [];
  var raw = scriptProp_(telegramNoticeKey_(sid));
  if (!raw) return [];
  try {
    var arr = JSON.parse(raw);
    if (!isFinite(arr.length)) return [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var e = arr[i] || {};
      var chat = String(e.c == null ? '' : e.c).trim();
      var mid = Math.floor(Number(e.m));
      if (!chat || !isFinite(mid) || mid <= 0) continue;
      out.push({ chatId: chat, messageId: mid, helperUrl: String(e.h == null ? '' : e.h) });
    }
    return out;
  } catch (err) {
    return [];
  }
}

function rememberTelegramNotice_(id, chatId, messageId, helperUrl) {
  try {
    var sid = safeId_(id);
    var chat = String(chatId == null ? '' : chatId).trim();
    var mid = Math.floor(Number(messageId));
    if (!sid || !chat || !isFinite(mid) || mid <= 0) return;
    var list = readTelegramNotices_(sid);
    var url = String(helperUrl == null ? '' : helperUrl).trim();
    if (url === HELPER_URL) url = ''; /* 공용 링크는 저장하지 않는다 */
    var updated = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].chatId === chat) {
        list[i].messageId = mid;
        list[i].helperUrl = url;
        updated = true;
        break;
      }
    }
    if (!updated) list.push({ chatId: chat, messageId: mid, helperUrl: url });
    if (list.length > TG_NOTICE_MAX_ENTRIES) list = list.slice(list.length - TG_NOTICE_MAX_ENTRIES);
    var arr = [];
    for (var j = 0; j < list.length; j++) {
      var rec = { c: list[j].chatId, m: list[j].messageId };
      if (list[j].helperUrl) rec.h = list[j].helperUrl;
      arr.push(rec);
    }
    var props = PropertiesService.getScriptProperties();
    props.setProperty(telegramNoticeKey_(sid), JSON.stringify(arr));
    rememberTelegramNoticeIndex_(sid, props);
  } catch (e0) {}
}

function rememberTelegramNoticeIndex_(sid, props) {
  try {
    var raw = props.getProperty(TG_NOTICE_INDEX_PROP);
    var ids = [];
    if (raw) {
      try {
        var a = JSON.parse(raw);
        if (a && isFinite(a.length)) ids = a;
      } catch (e1) { ids = []; }
    }
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      var v = String(ids[i] == null ? '' : ids[i]);
      if (v && v !== sid && out.indexOf(v) < 0) out.push(v);
    }
    out.push(sid);
    while (out.length > TG_NOTICE_MAX_IDS) {
      var drop = out.shift();
      try { props.deleteProperty(telegramNoticeKey_(drop)); } catch (e2) {}
    }
    props.setProperty(TG_NOTICE_INDEX_PROP, JSON.stringify(out));
  } catch (e3) {}
}

/* v48: open.html 이 보낸 `mark_asking` 처리 — '멘트 복사 · 상품 열기' 클릭 즉시 문의 중으로 바꾼다.
   - 인증: 그 요청 id 전용 HMAC 서명(sig, constantTimeEquals_ 비교)만 — 로그인·tg_secret 불필요(URL 에도 넣지 않는다).
   - idempotent: 현재 상태가 waiting 일 때만 asking 으로 쓰고, asking/opened/closed 는 덮어쓰지 않고 skipped 로 응답한다.
   - 바꿀 때만 알림 발송 시 저장해 둔 chat_id·message_id 로 알림 메시지를 다시 그린다(editMessageText · 상태 줄 + ✓ 문의 중).
     저장된 메시지가 없으면(이 기능 이전에 보낸 알림) 상태만 바꾸고 조용히 끝낸다. 구매자 푸시 없음(opened 만 발송). */
function markAskingFromOpenPage_(params) {
  var p = params || {};
  var id = safeId_(p.id);
  var sig = String(p.sig == null ? '' : p.sig).trim().toLowerCase();
  if (!id || !MARK_ASKING_SIG_RE.test(sig)) return json_({ ok: false, error: 'invalid_request' });
  if (!validMarkAskingSig_(id, sig)) return json_({ ok: false, error: 'forbidden_sig' });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
  try {
    var sh = sheet_();
    var rows = readRows_(sh);
    var r = findRow_(rows, id);
    if (r < 0) return json_({ ok: false, error: 'not_found' });
    var prev = rowToItem_(rows[r - 2]);
    if (prev.status !== 'waiting') {
      return json_({ ok: true, id: id, status: prev.status, skipped: true });
    }
    var now = Date.now();
    sh.getRange(r, 5).setValue('asking');
    sh.getRange(r, 16).setValue('');
    sh.getRange(r, 14).setValue(now);
    var cur = rowToItem_(rows[r - 2]);
    cur.status = 'asking';
    cur.reason = '';
    cur.updatedAt = now;
    var notices = readTelegramNotices_(id);
    if (notices.length) {
      var assigned = findAssignedHelper_(cur.toRegion || '');
      for (var i = 0; i < notices.length; i++) {
        try {
          var helperUrl = notices[i].helperUrl || HELPER_URL;
          var render = buildTelegramMessage_(cur, assigned, helperUrl, 'asking');
          editTelegramMessage_(notices[i].chatId, notices[i].messageId, render);
        } catch (e1) {}
      }
    }
    return json_({ ok: true, id: id, status: 'asking', changed: true });
  } finally {
    lock.releaseLock();
  }
}

/* v46: 편집기 수동 실행 1회 — 웹훅 시크릿(없으면 생성해 스크립트 속성에 저장)으로 setWebhook 를 등록한다.
   - URL: <웹앱 /exec URL>?tg_secret=<시크릿>. Apps Script 는 HTTP 헤더를 못 읽으므로 쿼리 시크릿으로 검증한다.
   - allowed_updates 는 callback_query + message(v49: 개인 채팅의 /start 딥링크 자동 연결).
   - 반환: 'telegram_webhook_set' | 'telegram_not_configured' | 'webapp_not_deployed' | 'telegram_setwebhook_...'
     (시크릿 값은 반환·로그에 남기지 않는다.) */
function setTelegramWebhook_(execUrlOverride) {
  var botToken = telegramBotToken_();
  if (!botToken) return 'telegram_not_configured';
  var secret = scriptProp_(TELEGRAM_WEBHOOK_SECRET_PROP);
  if (secret.length < TELEGRAM_WEBHOOK_SECRET_MIN_LEN) {
    secret = newTelegramWebhookSecret_();
    PropertiesService.getScriptProperties().setProperty(TELEGRAM_WEBHOOK_SECRET_PROP, secret);
  }
  var execUrl = String(execUrlOverride == null ? '' : execUrlOverride).trim();
  if (!execUrl) {
    try { execUrl = ScriptApp.getService().getUrl() || ''; } catch (e0) { execUrl = ''; }
  }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(execUrl)) return 'webapp_not_deployed';
  var hookUrl = execUrl + '?tg_secret=' + encodeURIComponent(secret);
  var resp = UrlFetchApp.fetch(TELEGRAM_API_BASE + botToken + '/setWebhook', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ url: hookUrl, allowed_updates: ['callback_query', 'message'], drop_pending_updates: true }),
    muteHttpExceptions: true
  });
  var rc = resp ? resp.getResponseCode() : 0;
  if (rc < 200 || rc >= 300) return 'telegram_setwebhook_http_' + rc;
  var ok = false;
  try { ok = JSON.parse(resp.getContentText()).ok === true; } catch (e1) { ok = false; }
  return ok ? 'telegram_webhook_set' : 'telegram_setwebhook_failed';
}

/* v54: 텔레그램 웹훅을 Cloudflare Worker(/tg-webhook)로 돌린다 — Worker 가 즉시 200 OK 를 돌려주고 Apps Script 로 비동기 전달한다.
   - setWebhook url = Worker 라우트(TELEGRAM_WORKER_WEBHOOK_URL) · secret_token = 스크립트 속성 TELEGRAM_WEBHOOK_SECRET(16자 이상, 없으면 새로 생성)
   - 텔레그램은 secret_token 을 X-Telegram-Bot-Api-Secret-Token 헤더로 보내고, Worker 는 같은 값(TELEGRAM_WEBHOOK_SECRET Worker Secret)의
     header 를 검증한 뒤 Apps Script /exec?tg_secret=<같은 값> 으로 전달한다. 따라서 Worker Secret 에 같은 값을 넣어야 한다.
   - 반환: 'telegram_webhook_set' | 'telegram_not_configured' | 'webhook_not_configured' | 'telegram_setwebhook_http_...' | 'telegram_setwebhook_failed'
     (시크릿 값은 반환·로그에 남기지 않는다.) */
function setTelegramWorkerWebhook_(workerUrlOverride) {
  var botToken = telegramBotToken_();
  if (!botToken) return 'telegram_not_configured';
  var secret = scriptProp_(TELEGRAM_WEBHOOK_SECRET_PROP);
  if (secret.length < TELEGRAM_WEBHOOK_SECRET_MIN_LEN) {
    secret = newTelegramWebhookSecret_();
    PropertiesService.getScriptProperties().setProperty(TELEGRAM_WEBHOOK_SECRET_PROP, secret);
  }
  var hookUrl = String(workerUrlOverride == null ? '' : workerUrlOverride).trim();
  if (!hookUrl) hookUrl = TELEGRAM_WORKER_WEBHOOK_URL;
  if (!/^https:\/\/[A-Za-z0-9.-]+\/tg-webhook$/.test(hookUrl)) return 'webhook_not_configured';
  var resp = UrlFetchApp.fetch(TELEGRAM_API_BASE + botToken + '/setWebhook', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ url: hookUrl, secret_token: secret, allowed_updates: ['callback_query', 'message'], drop_pending_updates: true }),
    muteHttpExceptions: true
  });
  var rc = resp ? resp.getResponseCode() : 0;
  if (rc < 200 || rc >= 300) return 'telegram_setwebhook_http_' + rc;
  var ok = false;
  try { ok = JSON.parse(resp.getContentText()).ok === true; } catch (e1) { ok = false; }
  return ok ? 'telegram_webhook_set' : 'telegram_setwebhook_failed';
}

/* v46: 수동 해제용 — deleteWebhook(콜백 버튼을 잠시 멈출 때). */
function deleteTelegramWebhook_() {
  var botToken = telegramBotToken_();
  if (!botToken) return 'telegram_not_configured';
  var resp = UrlFetchApp.fetch(TELEGRAM_API_BASE + botToken + '/deleteWebhook', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ drop_pending_updates: true }),
    muteHttpExceptions: true
  });
  var rc = resp ? resp.getResponseCode() : 0;
  if (rc < 200 || rc >= 300) return 'telegram_deletewebhook_http_' + rc;
  var ok = false;
  try { ok = JSON.parse(resp.getContentText()).ok === true; } catch (e1) { ok = false; }
  return ok ? 'telegram_webhook_deleted' : 'telegram_deletewebhook_failed';
}

/* v46: 웹훅 시크릿 새로 만들기 — UUID 2개를 이어 붙인 48자 hex(랜덤 190비트 이상). */
function newTelegramWebhookSecret_() {
  var a = String(Utilities.getUuid()).replace(/-/g, '');
  var b = String(Utilities.getUuid()).replace(/-/g, '');
  return (a + b).slice(0, 48);
}

/* v39: 새 요청 add 완료 시 텔레그램 알림.
   - 토큰·채팅 ID 미설정이면 조용히 스킵(no-op) · 어떤 실패도 add 응답에 영향을 주지 않는다. */
function notifyTelegram_(item) {
  try {
    var botToken = scriptProp_(TELEGRAM_BOT_TOKEN_PROP);
    var groupId = scriptProp_(TELEGRAM_CHAT_ID_PROP);
    if (!botToken || !groupId) return;
    var src = item || {};
    var assigned = findAssignedHelper_(src.toRegion || '');
    var targets = telegramTargets_(src.toRegion || '');
    for (var i = 0; i < targets.length; i++) {
      var t = targets[i];
      var helperUrl = (t.direct && t.helperToken) ? (HELPER_URL + '?k=' + encodeURIComponent(t.helperToken)) : HELPER_URL;
      var msg = buildTelegramMessage_(src, assigned, helperUrl);
      try {
        var sent = sendTelegramMessage_(t.chatId, msg);
        /* v48: 보낸 메시지의 message_id 를 요청 id 별로 저장 — open.html 의 mark_asking 이 이 메시지를 갱신한다. */
        if (sent && sent.ok && sent.messageId) rememberTelegramNotice_(src.id, t.chatId, sent.messageId, helperUrl);
      } catch (e1) {
        try { console.error('telegram_send_failed: ' + String((e1 && e1.message) || e1)); } catch (e2) {}
      }
    }
  } catch (e) {
    try { console.error('telegram_notify_failed: ' + String((e && e.message) || e)); } catch (e3) {}
  }
}

/* v54: 담당 지역·반경이 일치하는 활성 role=helper 중 알림 채널(telegramChatId + 웹 푸시 구독)이 모두 0건인 대리인 목록.
   - telegramChatId 는 `권한` 탭 telegramChatId 열(머리글로 탐색 · readPermissionRows_ index 8)을 telegramTargets_ 와 같은 규칙으로 본다.
   - 푸시 구독은 `푸시구독` 탭에 같은 이메일 행이 1개 이상 있으면 연결로 본다(탭이 없으면 구독 0건 · 탭은 만들지 않는다).
   - 활동명만 돌려준다(이메일·토큰·chat id 는 담지 않음). */
function findUnconnectedHelpers_(toRegion) {
  var out = [];
  var rows = readPermissionRows_();
  var pushCount = {};
  if (pushSheet_(false)) {
    var subs = readPushSubscriptions_();
    for (var s = 0; s < subs.length; s++) {
      var se = normEmail_(subs[s] && subs[s].email);
      if (se) pushCount[se] = (pushCount[se] || 0) + 1;
    }
  }
  for (var i = 0; i < rows.length; i++) {
    var em = normEmail_(rows[i][0]);
    if (!em || !isActiveFlag_(rows[i][4])) continue;
    var role = String(rows[i][1] == null ? '' : rows[i][1]).trim().toLowerCase();
    if (role !== 'helper') continue;
    var a = permissionRowToAuth_(em, rows[i]);
    if (!a || !matchesRegions_(toRegion, a.regions, a.radiusKm)) continue;
    var telegramConnected = validTelegramChatId_(rows[i][8]) !== '';
    var pushConnected = (pushCount[em] || 0) > 0;
    if (!telegramConnected && !pushConnected) out.push({ name: a.name || '대리인' });
  }
  return out;
}

/* v54: (순수) [알림 미연결 대리인 배정] 관리자 경고 메시지 — 활동명·구매코드·지역만 HTML 이스케이프해 담는다. */
function buildUnconnectedHelperAlert_(item, helpers) {
  var src = item || {};
  var names = [];
  var list = helpers || [];
  for (var i = 0; i < list.length; i++) {
    var nm = text_(list[i] && list[i].name, 40) || '대리인';
    if (names.indexOf(nm) < 0) names.push(nm);
  }
  if (!names.length) return null;
  var code = String(src.code == null ? '' : src.code);
  var region = text_(src.toRegion, 60) || '지역 미정';
  var title = text_(src.title, 80) || '당근 상품 바로구매 요청';
  var lines = [];
  lines.push('<b>[알림 미연결 대리인 배정]</b>');
  lines.push('요청: ' + escapeTelegramHtml_(title) + ' (구매코드 ' + escapeTelegramHtml_(code) + ')');
  lines.push('지역: ' + escapeTelegramHtml_(region));
  lines.push('대리인: ' + escapeTelegramHtml_(names.join(', ')));
  lines.push('이 대리인은 텔레그램·브라우저 알림이 연결되지 않아 새 요청 알림을 받지 못해요.');
  lines.push("관리자 보드에서 '안내문 복사'로 텔레그램 알림 연결을 안내해 주세요.");
  return { text: lines.join('\n') };
}

/* v54: 새 요청 add 완료 뒤 알림 미연결 대리인 폴백 경고 — 관리자 개인 텔레그램(TELEGRAM_ADMIN_CHAT_ID, 비면 TELEGRAM_CHAT_ID)으로만 보낸다.
   - 봇 토큰·관리자 chat 이 없거나 미연결 대리인이 없으면 조용히 스킵. 실패해도 add 응답에 영향을 주지 않는다. */
function notifyUnconnectedHelperAlert_(item) {
  try {
    if (!telegramBotToken_()) return;
    var src = item || {};
    var helpers = findUnconnectedHelpers_(src.toRegion || '');
    if (!helpers.length) return;
    var msg = buildUnconnectedHelperAlert_(src, helpers);
    if (!msg) return;
    var admins = telegramAdminChatIds_(scriptProp_(TELEGRAM_ADMIN_CHAT_ID_PROP), scriptProp_(TELEGRAM_CHAT_ID_PROP));
    for (var i = 0; i < admins.length; i++) {
      try {
        sendTelegramMessage_(admins[i], msg);
      } catch (e1) {
        try { console.error('tg_unlinked_alert_failed: ' + String((e1 && e1.message) || e1)); } catch (e2) {}
      }
    }
  } catch (e) {
    try { console.error('tg_unlinked_alert_failed: ' + String((e && e.message) || e)); } catch (e3) {}
  }
}

/* v39: 편집기 수동 실행용 — 텔레그램 설정(TELEGRAM_BOT_TOKEN · TELEGRAM_CHAT_ID)이 맞는지 테스트 메시지 1건 발송.
   반환: 'telegram_not_configured' | 'telegram_sent' | 'telegram_http_...' | 'telegram_error: ...' */
function testTelegramNotify() {
  var botToken = scriptProp_(TELEGRAM_BOT_TOKEN_PROP);
  var chatId = scriptProp_(TELEGRAM_CHAT_ID_PROP);
  if (!botToken || !chatId) return 'telegram_not_configured';
  var msg = buildTelegramMessage_({
    code: '0000',
    title: '테스트 알림 · 새 요청이 들어오면 이렇게 보여요',
    price: '0원',
    toRegion: '대구광역시 북구',
    link: 'https://www.daangn.com/kr/buy-sell/'
  }, { name: '테스트', distanceKm: null }, HELPER_URL);
  try {
    var r = sendTelegramMessage_(chatId, msg);
    return r.ok ? 'telegram_sent' : ('telegram_' + (r.error || 'failed'));
  } catch (e) {
    return 'telegram_error: ' + String((e && e.message) || e);
  }
}

/* 권한 탭의 데이터 행(2행부터). 읽기 실패는 [] — 부트스트랩 관리자만 통과하고 나머지는 잠긴다(안전). */
function readPermissionRows_() {
  try {
    var sh = permissionSheet_(true);
    var last = sh.getLastRow();
    if (last < 2) return [];
    /* v37: radiusKm 열이 추가되어 있으면 머리글 이름으로 찾아 각 행 끝(index 6)에 붙여 돌려준다.
       없거나 머리글이 다르면 '' → permissionRowToAuth_ 가 기본 8km 를 쓴다. 시트 구조는 바꾸지 않는다.
       v39: helperToken(I열, index 7)과 선택 telegramChatId(확장용, index 8)도 머리글로 찾는다. */
    var lastCol = Math.max(PERM_HEADERS.length, sh.getLastColumn());
    var values = sh.getRange(1, 1, last, lastCol).getValues();
    var header = values[0] || [];
    var radiusCol = -1;
    var helperTokenCol = -1;
    for (var c = 0; c < header.length; c++) {
      var h = permHeaderKey_(header[c]);
      if (radiusCol < 0 && (h === 'radiuskm' || h === 'radius' || h === '반경' || h === '반경km' || h === '당근반경km')) radiusCol = c;
      if (helperTokenCol < 0 && (h === 'helpertoken' || h === 'helper_token' || h === '전용토큰' || h === '전용링크토큰' || h === '전용링크')) helperTokenCol = c;
    }
    /* v49: telegramChatId 열도 머리글 이름으로 찾는다(없으면 -1 → 빈 값). */
    var chatIdCol = telegramChatIdColInHeader_(header) - 1;
    var rows = [];
    for (var r = 1; r < values.length; r++) {
      var row = values[r].slice(0, PERM_HEADERS.length);
      row.push(radiusCol >= 0 ? values[r][radiusCol] : '');
      row.push(helperTokenCol >= 0 ? String(plain_(values[r][helperTokenCol])).trim() : '');
      row.push(chatIdCol >= 0 ? String(plain_(values[r][chatIdCol])).trim() : '');
      rows.push(row);
    }
    return rows;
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

/* v16: 미니앱(피클) 전용 관리자 권한 문맥 — adminKey 가 유효할 때만 돌려준다. */
function miniappAdminAuth_() {
  return { ok: true, email: 'miniapp-admin', role: 'admin', name: '관리자(미니앱)', regions: ['*'], radiusKm: COORD_RADIUS_DEFAULT_ };
}

/* v16: Google ID 토큰 또는 미니앱 adminKey 로 권한 문맥을 만든다.
   - adminKey 가 유효하면 Google ID 토큰 없이 관리자로 인증한다.
   - adminKey 가 있는데 틀렸고 id_token 도 없으면 unauthorized(키 값은 응답·로그에 남기지 않음).
   - adminKey 가 없으면 기존 Google ID 토큰 검증(getAuthContext)을 그대로 쓴다. */
function getAuthContextWithAdminKey_(idToken, adminKey) {
  var rawKey = typeof adminKey === 'string' ? adminKey.trim() : '';
  if (rawKey) {
    if (verifyMiniappAdminKey_(rawKey)) return miniappAdminAuth_();
    if (!idToken) return { ok: false, error: 'unauthorized' };
  }
  return getAuthContext(idToken);
}

/* v39: 요청 인증 통합 — helperToken 이 오면 그것만 검증한다(무효면 다른 자격 증명이 있어도 unauthorized).
   helperToken 이 없으면 기존 Google ID 토큰·미니앱 adminKey 경로 그대로(무회귀). */
function getAuthContextAny_(idToken, adminKey, helperToken) {
  var raw = typeof helperToken === 'string' ? helperToken.trim() : '';
  if (raw) {
    var h = getAuthContextByHelperToken_(raw);
    if (h.ok) return h;
    return { ok: false, error: 'unauthorized' };
  }
  return getAuthContextWithAdminKey_(idToken, adminKey);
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
  var s = text_(v, 24);
  return REASONS.indexOf(s) >= 0 || LISTING_AUTO_REASONS.indexOf(s) >= 0 ? s : '';
}
/* 보낸 reason 값 자체가 화이트리스트 밖이면 거절한다. 빈 문자열·누락은 허용(해제). */
function isValidReason_(v) {
  var s = text_(v, 24);
  return s === '' || REASONS.indexOf(s) >= 0 || LISTING_AUTO_REASONS.indexOf(s) >= 0;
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

/* v42: 관리자 list 응답에 딸려 보내는 활성 대리인 목록(대리인 보드 카드의 '배정 가능' 표시용).
   - `권한` 탭의 활성(active=1) · role=helper 행만 — 관리자 행·비활성 행은 뺀다.
   - 개인정보·비밀 보호: email · helperToken · telegramChatId 는 절대 담지 않는다.
     반환 필드는 { name, role, regions, radiusKm, active } 5개뿐이다. */
function listAgentsForAdmin_() {
  var rows = readPermissionRows_();
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row) continue;
    if (String(row[1] == null ? '' : row[1]).trim().toLowerCase() !== 'helper') continue;
    if (!isActiveFlag_(row[4])) continue;
    var a = permissionRowToAuth_('', row);
    if (!a) continue;
    out.push({
      name: a.name,
      role: 'helper',
      regions: a.regions,
      radiusKm: a.radiusKm,
      active: true
    });
  }
  return out;
}

/* 시트 목록 응답 — 호출 전에 getAuthContext()로 권한 확인을 마친 경로에서만 부른다.
   v29: admin 은 삭제되지 않은 전체, agent 는 담당 지역과 일치하는 요청만 내려준다(서버 필터).
   v42: admin 응답에만 `agents`(활성 helper 목록 · email/helperToken 제외)를 함께 담는다. */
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
  var out = { ok: true, count: items.length, items: items, serverTime: Date.now() };
  if (auth && auth.ok && auth.role === 'admin' && auth.via !== 'helperToken') out.agents = listAgentsForAdmin_();
  return json_(out, cb);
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
    /* v48: open.html 자동 문의 중 전환 — id 전용 HMAC 서명(sig)만으로 waiting→asking (GET 쿼리 호환). */
    if (action === 'mark_asking') return markAskingFromOpenPage_(p);
    /* v38: 공개 설정 — VAPID Public Key만 로그인 없이 돌려준다. */
    if (action === 'push_config') return json_(pushConfig_(), cb);
    if (action !== 'list') return json_({ ok: false, error: 'unknown_action' }, cb);
    /* v28/v29: GET 목록 조회도 Google ID 토큰 + 권한 확인 필수. 토큰이 없거나 무효면 시트를 읽지 않고 unauthorized.
       v16: 쿼리 파라미터 adminKey 가 유효하면 미니앱 관리자로 인증한다.
       v39: 쿼리 파라미터 helperToken 이 있으면 helperToken 만 검증한다. */
    var authGet = getAuthContextAny_(p.id_token, p.adminKey, p.helperToken);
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
    /* v46: 텔레그램 봇 인라인 버튼 콜백 — 웹훅 URL 쿼리 시크릿 + 관리자 chat_id 를 확인한 뒤 상태를 바꾼다.
       일반 /exec API 요청에는 callback_query 가 없으므로 기존 동작과 분리된다. */
    if (body && typeof body === 'object' && body.callback_query) return handleTelegramCallback_(e, body);
    /* v49: 텔레그램 봇 일반 메시지 — 개인 채팅의 `/start <helperToken>` 딥링크로 대리인 텔레그램 알림을 연결한다.
       일반 /exec API 요청에는 message 가 없으므로 기존 동작과 분리된다. */
    if (body && typeof body === 'object' && body.message) return handleTelegramMessage_(e, body);
    var action = String(body.action || '');
    /* v16: 미니앱(피클) 관리자 키 — POST 본문 또는 쿼리 파라미터 adminKey */
    var adminKey = body.adminKey != null ? body.adminKey : ((e && e.parameter && e.parameter.adminKey) || '');
    /* v39: 대리인 전용 링크 토큰 — POST 본문 또는 쿼리 파라미터 helperToken */
    var helperToken = body.helperToken != null ? body.helperToken : ((e && e.parameter && e.parameter.helperToken) || '');

    /* v32: 공개 읽기 전용 단건 상태 조회 — viewToken(token)이 일치하는 요청 1건만 최소 필드로. 로그인 불필요. */
    if (action === 'status_one') return statusOne_(body.token);
    /* v48: open.html 자동 문의 중 전환 — sendBeacon/keepalive fetch POST(text/plain) 호환. 서명 검증은 핸들러 안에서. */
    if (action === 'mark_asking') return markAskingFromOpenPage_(body);
    if (!action && e && e.parameter && String(e.parameter.action || '') === 'mark_asking') return markAskingFromOpenPage_(e.parameter);
    /* v50: 대리인 자동 신청(apply.html) — 공개 · 검증·중복 방지·대기 행 추가·관리자 텔레그램 알림을 락 안에서 처리한다. */
    if (action === 'helper_apply') {
      var applyLock = LockService.getScriptLock();
      if (!applyLock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
      try {
        return json_(helperApply_(body));
      } finally {
        applyLock.releaseLock();
      }
    }
    /* v38: 공개 설정 — VAPID Public Key만. */
    if (action === 'push_config') return json_(pushConfig_());
    /* v43: 구매자 웹 푸시 구독 저장·해제 — 로그인 없이 요청의 viewToken 보유자만. 쓰기 직렬화. */
    if (action === 'buyer_push_subscribe' || action === 'buyer_push_unsubscribe') {
      var buyerPushLock = LockService.getScriptLock();
      if (!buyerPushLock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
      try {
        if (action === 'buyer_push_subscribe') return buyerPushSubscribe_(body);
        return buyerPushUnsubscribe_(body);
      } finally {
        buyerPushLock.releaseLock();
      }
    }
    /* v51: 대리인 보드 전용 웹 푸시 구독 저장·해제 — helper_push_subscribe / helper_push_unsubscribe.
       helperToken(?k= 전용 링크 · 활성 role=helper 행만 · 상수 시간 비교) 또는 Google ID 토큰(활성 대리인·관리자)만 허용하고
       adminKey 는 거부한다. 저장·해제는 기존 pushSubscribe_/pushUnsubscribe_ 를 그대로 쓰며(대리인 전용 `푸시구독` 탭),
       응답에는 토큰·endpoint·키가 담기지 않는다. */
    if (action === 'helper_push_subscribe' || action === 'helper_push_unsubscribe') {
      var authHelperPush = getAuthContextAny_(body.id_token, '', helperToken);
      if (!authHelperPush.ok) return json_(authHelperPush);
      var helperPushLock = LockService.getScriptLock();
      if (!helperPushLock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
      try {
        if (action === 'helper_push_subscribe') return pushSubscribe_(authHelperPush, body.subscription || body);
        return pushUnsubscribe_(authHelperPush, body);
      } finally {
        helperPushLock.releaseLock();
      }
    }
    /* v38: 웹 푸시 구독 저장·해제 — Google ID 토큰 또는 v39 helperToken 인증 + 허용 명단(권한 active 또는 ADMIN/ALLOWED_EMAILS)만 허용.
       adminKey 는 이 경로에서 허용하지 않는다(기존 그대로). v51 의 helper_push_* 가 생긴 뒤로는 이전 페이지 호환용이다. */
    if (action === 'push_subscribe' || action === 'push_unsubscribe') {
      var authPush = getAuthContextAny_(body.id_token, '', helperToken);
      if (!authPush.ok) return json_(authPush);
      var pushLock = LockService.getScriptLock();
      if (!pushLock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
      try {
        if (action === 'push_subscribe') return pushSubscribe_(authPush, body.subscription || body);
        return pushUnsubscribe_(authPush, body);
      } finally {
        pushLock.releaseLock();
      }
    }
    /* v39: 관리자 전용 — 대리인 전용 링크 토큰 발급·폐기. helperToken 인증·일반 대리인은 forbidden_role. */
    if (action === 'helper_token' || action === 'helper_token_revoke') {
      var authTok = getAuthContextAny_(body.id_token, adminKey, helperToken);
      if (!authTok.ok) return json_(authTok);
      if (authTok.via === 'helperToken' || authTok.role !== 'admin') return json_({ ok: false, error: 'forbidden_role' });
      var tokLock = LockService.getScriptLock();
      if (!tokLock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
      try {
        if (action === 'helper_token') return json_(issueHelperToken_(body.email, body.rotate === true));
        return json_(revokeHelperToken_(body.email));
      } finally {
        tokLock.releaseLock();
      }
    }
    /* v53: 관리자 전용 — 대리인 개인 텔레그램으로 전용 링크 안내문 재발송. helperToken 인증·일반 대리인은 forbidden_role. */
    if (action === 'helper_resend_tg') {
      var authResend = getAuthContextAny_(body.id_token, adminKey, helperToken);
      if (!authResend.ok) return json_(authResend);
      if (authResend.via === 'helperToken' || authResend.role !== 'admin') return json_({ ok: false, error: 'forbidden_role' });
      var resendLock = LockService.getScriptLock();
      if (!resendLock.tryLock(8000)) return json_({ ok: false, error: 'busy' });
      try {
        return json_(helperResendTelegram_(body.email));
      } finally {
        resendLock.releaseLock();
      }
    }

    /* v29/v16: whoami — 로그인한 계정(또는 유효한 adminKey 의 미니앱 관리자, v39 helperToken 대리인)의 권한 문맥만 돌려준다
       (다른 사용자 행·권한 명단·helperToken 값은 내려주지 않음). */
    if (action === 'whoami') {
      var authWho = getAuthContextAny_(body.id_token, adminKey, helperToken);
      if (!authWho.ok) return json_(authWho);
      /* v42: radiusKm 은 숫자(기본 8) — 관리자·대리인 모두 항상 포함한다. */
      var whoOut = { ok: true, email: authWho.email, role: authWho.role, name: authWho.name, regions: authWho.regions, radiusKm: normalizeRadiusKm_(authWho.radiusKm) };
      if (authWho.via) whoOut.via = authWho.via;
      return json_(whoOut);
    }
    /* v29/v16: 목록 조회 — admin 전체 / agent 담당 지역만 서버 필터. */
    if (action === 'list') {
      var authList = getAuthContextAny_(body.id_token, adminKey, helperToken);
      if (!authList.ok) return json_(authList);
      return listResponse_('', authList);
    }
    /* v29: status 는 역할·지역을 실행 안에서 확인하고, delete 는 관리자만이다.
       PIN 파라미터는 받지 않는다(id_token 이나 유효한 adminKey 가 없으면 unauthorized).
       v39: helperToken 인증은 role=agent 로만 돌려주고 delete 는 무조건 forbidden_role. */
    var auth = null;
    if (action === 'status' || action === 'delete') {
      auth = getAuthContextAny_(body.id_token, adminKey, helperToken);
      if (!auth.ok) return json_(auth);
      if (action === 'delete' && (auth.via === 'helperToken' || !canDeleteItem_(auth))) return json_({ ok: false, error: 'forbidden_role' });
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
  /* v38: 새 요청 알림 — 담당 대리인·관리자에게 웹 푸시 발송(실패해도 add 응답은 그대로 성공). */
  notifyPush_({
    id: id,
    code: code,
    title: text_(src.title, 120) || '당근 상품 바로구매 요청',
    price: text_(src.price, 30),
    toRegion: text_(src.toRegion, 60)
  });
  /* v39: 텔레그램 봇 알림 — TELEGRAM_BOT_TOKEN·TELEGRAM_CHAT_ID 미설정이면 조용히 스킵, 실패해도 add 응답은 그대로 성공. */
  notifyTelegram_({
    id: id,
    code: code,
    title: text_(src.title, 120) || '당근 상품 바로구매 요청',
    price: text_(src.price, 30),
    toRegion: text_(src.toRegion, 60),
    link: url_(src.link)
  });
  /* v54: 담당 지역 활성 대리인의 알림 채널(텔레그램·웹 푸시)이 모두 0건이면 관리자에게 [알림 미연결 대리인 배정] 경고(실패해도 add 응답은 그대로 성공). */
  notifyUnconnectedHelperAlert_({
    id: id,
    code: code,
    title: text_(src.title, 120) || '당근 상품 바로구매 요청',
    toRegion: text_(src.toRegion, 60)
  });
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
  var prevStatus = item.status;
  sh.getRange(r, 5).setValue(status);
  /* 거절 사유는 'closed'일 때만 저장한다. 다른 상태로 바뀌면 비운다. */
  var curReason = rows[r - 2] ? safeReason_(rows[r - 2][15]) : '';
  var reason = '';
  if (status === 'closed') reason = hasReason ? safeReason_(body.reason) : curReason;
  sh.getRange(r, 16).setValue(reason);
  sh.getRange(r, 14).setValue(now);
  /* v43: 상태가 opened(바로구매 열림)·closed(거절됨)로 '바뀔 때만' 그 요청의 구매자에게 1회 웹 푸시.
     발송 실패는 notifyBuyerPush_ 안의 try/catch 로 격리되어 상태 저장 응답에 영향을 주지 않는다. */
  if (status === 'opened' && prevStatus !== 'opened') {
    notifyBuyerPush_({ id: item.id, code: item.code, title: item.title, reason: reason, viewToken: rowViewToken_(rows[r - 2]) }, 'opened');
  } else if (status === 'closed' && prevStatus !== 'closed') {
    notifyBuyerPush_({ id: item.id, code: item.code, title: item.title, reason: reason, viewToken: rowViewToken_(rows[r - 2]) }, 'closed');
  }
  return json_({ ok: true, id: id, status: status, reason: reason });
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

/* =====================================================================
   v41: 당근 매물 상태 자동 감지 — checkListingStatusesNow (30분 트리거)
   - 대상: deleted != 1 · status ∈ waiting/asking/opened · https://www.daangn.com/... 링크가 있는 행.
   - 1회 최대 20건 · 요청 간 350ms 대기 · muteHttpExceptions.
   - 본문 "product":{...} JSON 의 status 만 읽는다(연관 상품의 Closed/Reserved 에 속지 않음).
     Closed → closed + '당근 판매완료 자동 감지' / 404·삭제 문구 → closed + '당근 게시글 삭제 자동 감지'
     Reserved → 상태 유지(자동 종료 안 함) / Ongoing·오류·파싱 불확실 → 무변경.
   - 실제로 종료된 건이 있을 때만 TELEGRAM_BOT_TOKEN·TELEGRAM_CHAT_ID 가 있으면 텔레그램 1통.
   ===================================================================== */
var LISTING_FETCH_MAX = 20;
var LISTING_FETCH_DELAY_MS = 350;
var LISTING_ARTICLE_URL_BASE = 'https://www.daangn.com/articles/';
/* 일반 모바일 Chrome 웹 요청 — User-Agent 에 도구·서비스 이름을 넣지 않는다. */
var LISTING_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
/* 상품 JSON 이 없을 때만 보는 삭제·미존재 안내 문구. */
var LISTING_DELETED_TEXT_RE = /(매물을 찾을 수 없어요|삭제된 게시글|삭제된 매물|게시글이 삭제|게시글을 찾을 수 없|존재하지 않는 게시글|존재하지 않는 매물)/;

/* 링크에서 당근 글 번호만 뽑는다 — 없거나 daangn.com 이 아니면 ''.
   지원: https://www.daangn.com/articles/<id>?share=true · https://www.daangn.com/kr/buy-sell/<슬러그>-<id>/ */
function listingArticleIdFromLink_(link) {
  var u = url_(link);
  if (!u) return '';
  var m = /^https:\/\/(?:www\.)?daangn\.com\/(?:articles\/(\d{5,20})(?:[/?#]|$)|kr\/buy-sell\/(?:[^?#]*?-)?(\d{5,20})\/?(?:[?#]|$))/i.exec(u);
  if (!m) return '';
  return m[1] || m[2] || '';
}

/* 본문 "product":{...} JSON 블록을 중괄호 깊이로 잘라 JSON.parse — 없거나 깨지면 null. */
function extractProductJsonFromHtml_(html) {
  var h = String(html == null ? '' : html);
  if (!h) return null;
  var m = /"product"\s*:\s*\{/.exec(h);
  if (!m) return null;
  var start = m.index + m[0].length - 1;
  var depth = 0;
  var inStr = false;
  var esc = false;
  var end = -1;
  for (var i = start; i < h.length; i++) {
    var ch = h.charAt(i);
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return null;
  try {
    var obj = JSON.parse(h.slice(start, end + 1));
    return obj && typeof obj === 'object' ? obj : null;
  } catch (e) {
    return null;
  }
}

/* (순수) 매물 HTML → { ok:true, status:'Ongoing'|'Reserved'|'Closed' } | { ok:false, error }.
   dbId 가 본문 글 번호와 다르면 다른 글로 판단해 불확실(무변경)로 돌려준다. */
function parseListingStatusFromHtml_(html, articleId) {
  var product = extractProductJsonFromHtml_(html);
  if (!product) return { ok: false, error: 'no_product_json' };
  var dbId = String(product.dbId == null ? '' : product.dbId).trim();
  if (articleId && dbId && dbId !== String(articleId)) return { ok: false, error: 'dbid_mismatch' };
  var status = String(product.status == null ? '' : product.status).trim();
  if (status !== 'Ongoing' && status !== 'Reserved' && status !== 'Closed') return { ok: false, error: 'unknown_status' };
  return { ok: true, status: status };
}

/* (공개 웹) 매물 1건 확인 → { ok:true, outcome:'ongoing'|'reserved'|'closed'|'deleted' } | { ok:false, error }.
   404/410 은 삭제 · 2xx 는 본문의 product.status 우선 · 상품 JSON 이 없고 삭제 문구가 있을 때만 삭제. */
function fetchListingOutcome_(articleId) {
  var url = LISTING_ARTICLE_URL_BASE + encodeURIComponent(String(articleId));
  var resp = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: {
      'User-Agent': LISTING_USER_AGENT,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.5'
    },
    muteHttpExceptions: true,
    followRedirects: true
  });
  var code = resp ? resp.getResponseCode() : 0;
  if (code === 404 || code === 410) return { ok: true, outcome: 'deleted' };
  if (code < 200 || code >= 300) return { ok: false, error: 'http_' + code };
  var body = '';
  try { body = resp.getContentText() || ''; } catch (e1) { return { ok: false, error: 'empty_body' }; }
  if (!body) return { ok: false, error: 'empty_body' };
  var parsed = parseListingStatusFromHtml_(body, articleId);
  if (parsed.ok) {
    if (parsed.status === 'Closed') return { ok: true, outcome: 'closed' };
    if (parsed.status === 'Reserved') return { ok: true, outcome: 'reserved' };
    return { ok: true, outcome: 'ongoing' };
  }
  /* 상품 JSON 이 없을 때만 삭제 안내 문구를 본다(연관 상품 JSON·주변 문구 오탐 방지). */
  if (parsed.error === 'no_product_json' && LISTING_DELETED_TEXT_RE.test(body)) return { ok: true, outcome: 'deleted' };
  return { ok: false, error: parsed.error || 'unparsed' };
}

/* (순수) 자동 종료 알림 문구 — 종료된 건들을 한 통에 모아 보여 준다(버튼: 대리인 보드 열기 1개). */
function buildListingClosedTelegramMessage_(changes) {
  var items = changes || [];
  var lines = [];
  lines.push('<b>[당근 매물 종료 감지]</b>');
  for (var i = 0; i < items.length && i < 10; i++) {
    var it = items[i] || {};
    var label = it.reason === LISTING_DELETED_REASON ? '삭제됨' : '판매완료';
    lines.push('· ' + escapeTelegramHtml_(String(it.code == null ? '' : it.code)) + ' ' + escapeTelegramHtml_(text_(it.title, 40) || '당근 상품') + ' → ' + label);
  }
  if (items.length > 10) lines.push('외 ' + (items.length - 10) + '건');
  lines.push('요청 상태를 자동으로 종료 처리했습니다.');
  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: [[{ text: '대리인 보드 열기', url: HELPER_URL }]] }
  };
}

/* 실제로 종료된 건이 있을 때만 텔레그램 1통(설정 없으면 조용히 스킵 · 실패는 격리). */
function notifyListingClosedTelegram_(changes) {
  try {
    var botToken = scriptProp_(TELEGRAM_BOT_TOKEN_PROP);
    var chatId = scriptProp_(TELEGRAM_CHAT_ID_PROP);
    if (!botToken || !chatId) return;
    if (!changes || !changes.length) return;
    sendTelegramMessage_(chatId, buildListingClosedTelegramMessage_(changes));
  } catch (e) {
    try { console.error('listing_telegram_failed: ' + String((e && e.message) || e)); } catch (e2) {}
  }
}

/* 30분 트리거 함수 — 살아 있는 요청의 당근 매물 상태를 확인해 판매완료·삭제 건만 종료 처리한다.
   반환: 요약 객체({ checked, closed, deleted, reserved, ongoing, errors, changed[...] }).
   편집기에서 수동 실행해도 같은 요약이 실행 로그에 남는다. */
function checkListingStatusesNow() {
  var summary = { checked: 0, closed: 0, deleted: 0, reserved: 0, ongoing: 0, skipped: 0, errors: 0, changed: [] };
  try {
    var sh = sheet_();
    var rows = readRows_(sh);
    var candidates = [];
    for (var i = 0; i < rows.length && candidates.length < LISTING_FETCH_MAX; i++) {
      var r = rows[i];
      if (isDeleted_(r)) continue;
      var st = safeStatus_(r[4]) || 'waiting';
      if (st === 'closed') continue;
      var articleId = listingArticleIdFromLink_(plain_(r[8]));
      if (!articleId) continue;
      candidates.push({
        id: plain_(r[0]),
        code: String(r[1] == null ? '' : r[1]),
        title: plain_(r[5]),
        status: st,
        updatedAt: Number(r[13]) || 0,
        articleId: articleId
      });
    }

    var pending = [];
    for (var c = 0; c < candidates.length; c++) {
      var cand = candidates[c];
      summary.checked++;
      try {
        var res = fetchListingOutcome_(cand.articleId);
        if (res.ok && res.outcome === 'closed') {
          pending.push({ cand: cand, reason: LISTING_CLOSED_REASON });
        } else if (res.ok && res.outcome === 'deleted') {
          pending.push({ cand: cand, reason: LISTING_DELETED_REASON });
        } else if (res.ok && res.outcome === 'reserved') {
          summary.reserved++;
          try { console.log('listing_reserved ' + cand.code + ' ' + cand.articleId); } catch (e2) {}
        } else if (res.ok) {
          summary.ongoing++;
        } else {
          summary.skipped++;
          try { console.log('listing_check_skip ' + cand.code + ' ' + (res.error || 'unknown')); } catch (e3) {}
        }
      } catch (e) {
        summary.errors++;
        try { console.error('listing_check_failed ' + cand.code + ': ' + String((e && e.message) || e)); } catch (e4) {}
      }
      if (c < candidates.length - 1) Utilities.sleep(LISTING_FETCH_DELAY_MS);
    }

    if (pending.length) {
      var lock = LockService.getScriptLock();
      if (lock.tryLock(15000)) {
        try {
          var now = Date.now();
          var fresh = readRows_(sh);
          var applied = [];
          for (var p = 0; p < pending.length; p++) {
            var pc = pending[p].cand;
            var rowNum = findRow_(fresh, pc.id);
            if (rowNum < 0) continue;
            var fr = fresh[rowNum - 2];
            if (!fr || isDeleted_(fr)) continue;
            var freshStatus = safeStatus_(fr[4]) || 'waiting';
            if (freshStatus === 'closed') continue;
            /* 확인하는 사이 사람이 상태를 바꿨거나 행이 갱신됐으면 덮어쓰지 않는다. */
            if ((Number(fr[13]) || 0) !== pc.updatedAt) continue;
            sh.getRange(rowNum, 5).setValue('closed');
            sh.getRange(rowNum, 16).setValue(pending[p].reason);
            sh.getRange(rowNum, 14).setValue(now);
            var changed = { id: pc.id, code: pc.code, title: pc.title, reason: pending[p].reason, awayFrom: freshStatus, updatedAt: now };
            applied.push(changed);
            if (pending[p].reason === LISTING_DELETED_REASON) summary.deleted++;
            else summary.closed++;
          }
          summary.changed = applied;
          if (applied.length) {
            try { console.log('listing_closed ' + JSON.stringify(applied.map(function (x) { return x.code + ':' + x.reason; }))); } catch (e5) {}
          }
        } finally {
          lock.releaseLock();
        }
      } else {
        summary.skipped += pending.length;
        try { console.log('listing_check_busy'); } catch (e6) {}
      }
    }

    if (summary.changed.length) notifyListingClosedTelegram_(summary.changed);
  } catch (err) {
    summary.errors++;
    try { console.error('listing_check_error: ' + String((err && err.message) || err)); } catch (e7) {}
  }
  try { console.log('listing_status_check ' + JSON.stringify({ checked: summary.checked, closed: summary.closed, deleted: summary.deleted, reserved: summary.reserved, ongoing: summary.ongoing, skipped: summary.skipped, errors: summary.errors })); } catch (e8) {}
  return summary;
}
