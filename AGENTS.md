# AGENTS.md — danggeun-buy-code

Google Antigravity(모바일 포함)를 비롯한 모든 AI 에이전트가 이 저장소에서 작업할 때 지키는 규칙입니다. 작업 전에 이 파일과 `README.md`의 최신 버전 항목을 먼저 읽으세요.

## 서비스 한 줄 설명

당근 공식 **바로구매 + 4자리 구매코드**만 안내하는 정적 웹앱입니다. 구매자 페이지(`index.html`)에서 상품 링크로 바로구매 요청을 올려 구매코드를 받고, 대리인/관리자 보드(`helper.html`)에서 요청을 처리합니다. 두 페이지는 브라우저 `localStorage`와 **구글 시트 + Apps Script 웹앱**(`sync/Code.gs`)으로 연동됩니다. 당근·카카오 공식 서비스가 아닙니다.

## 라이브 URL과 배포

- 구매자: https://junghan1121.github.io/danggeun-buy-code/ (`index.html`)
- 대리인/관리자 보드: https://junghan1121.github.io/danggeun-buy-code/helper.html
- 실시간 2분할 미리보기: https://junghan1121.github.io/danggeun-buy-code/preview.html (구매자·대리인 화면을 iframe으로 나란히 — 검증용, `noindex`)
- 약관·개인정보: `terms.html`, `privacy.html`
- 배포: **public 저장소, `main` 푸시 → GitHub Pages 자동 빌드** (Settings > Pages, source `main` / root, HTTPS). 빌드 확인:
  - `gh api repos/junghan1121/danggeun-buy-code/pages/builds/latest --jq '{status,commit,error}'` → `status: "built"`, `commit`이 푸시한 SHA와 같은지 확인
  - 라이브 `index.html`·`helper.html`·`preview.html`이 HTTP 200인지 확인
- Cloudflare Worker(`worker/index.js` → `https://danggeun-meta-proxy.faction-ami.workers.dev`)와 Apps Script(`sync/Code.gs`)는 **이 저장소의 Pages 빌드와 별도**입니다. `main` 푸시로 자동 배포되지 않습니다.

## 파일 지도

| 경로 | 역할 |
| --- | --- |
| `index.html` | 구매자 페이지 (단일 파일, 인라인 CSS/JS) — 최신 `v61` (v61: 2027-01-02 AI 팀 점검 문구 정리 — 발급 배너 `보통 몇 시간 안에…` 약속 문구 제거, 숨어 있던 중복 `수수료 0원` 문구 2곳 삭제 후 요청 버튼 아래 `#fee-note` 한 곳만 표시, v60: 우하단 플로팅 `상담하기`도 이 브라우저 `localStorage dgr_item_*`의 가장 최신 내 요청(4자리 코드 · `sample`/`fromSync`/`dgr_del_*` 제외, 상품명이 비면 `당근 상품 바로구매 요청`)이 있으면 카드 `채팅 문의`와 같은 4줄 문구 자동 첨부 — 저장된 요청이 없으면 기존 태그 한 줄, `sessionStorage` `danggeun.happytalk.sourceTagSentKey`로 같은 세션 같은 코드 중복 방지·새 요청(새 코드)은 전송, 3초 전 닫으면 취소, v59: 해피톡 상담사 콘솔에서 부품파인더 문의와 구분되도록 문의 첫 줄에 `[당근바로구매 문의]` 태그 — 구매코드 문의는 4줄 문구 첫 줄에 포함, 플로팅 `상담하기` 일반 상담은 `happytalk:open` 3초 뒤 한 세션에 한 번만 전송·닫으면 취소, 전송 대기를 1.2/1.5초 → 3초로 조정, v58: Worker 빠른 접수 직후 `?t=` 조회가 잠깐 `not_found` 를 주면 삭제 안내 대신 `확인 중` + 3.2초 뒤 재확인 — 이 브라우저 요청의 `queuedAt` 30초 이내만 유예, v57: `내 요청` 카드를 관리자 보드 `전체 요청` 카드 톤으로 통일 — 상단 줄 구매코드 pill·접수 시각·상태 pill, 중단 줄 썸네일 60×60·상품명 15px/600 2줄·`가격 · 판매 지역` 13px 메타·`열기 ↗`(담당자 정보는 구매자 응답에 없어 미표시), v56: 상품 미리보기 카드를 관리자 보드 `전체 요청`·helper `v53` 카드 톤으로 통일 — 썸네일 60×60·상품명 15px/600 2줄·`가격 · 판매 지역` 한 줄 13px 메타·`수정` 버튼 유지, v55: 등록 완료 화면 상단 알림 유도 한 줄 배너 `🔔 바로구매 열리면 알려드릴까요? [알림 켜기]` — 이미 알림이 켜진 기기·미지원 브라우저에선 숨김, v54: 푸터 `고객 문의` 제거·발급 배너 구매코드 3군데 탭 시 인사 멘트 복사·`당근 열기` 시 인사 멘트 복사 후 이동, v53: 구매자 오픈카톡 링크 제거 — `?t=` 조회 카드 `카톡 문의` → 해피톡 `채팅 문의`·구매코드 자동 전송, v52: 등록 완료 화면 `채팅 문의`·구매코드 자동 전송, v51: 해피톡 채팅 SDK, v50: 구매자 결과 웹 푸시) |
| `helper.html` | 대리인/관리자 보드 (단일 파일) — 최신 `v60` (v60: 알림 두 버튼을 목록 아래 한 줄에 나란히 — `텔레그램 알림 켜기`(`#btn-tg-link`, 구 `텔레그램 알림 연결`)를 상단 신원 줄에서 `.push-row` 로 옮겨 `브라우저 알림`(`#btn-push`) 바로 옆에 붙임(`flex-wrap`·`gap:8px`, 30px·11.5px/600 틸 강조 pill — `?k=` 토큰 검증·`href` 로직 그대로), `#sync-status` 는 평소 숨기고(`마지막 동기화 HH:MM · 시트 N건` 제거) 실패·오류 때만 보여 주고 다음 성공에 비움, v59: `브라우저 알림` 버튼(`#btn-push`·`data-state` off/on/denied/unsupported/ios)을 상단 신원 줄에서 요청 목록 아래 슬림 보조 줄(`.push-row`)로 옮기고 작고 조용한 2차 스타일로 변경 — `텔레그램 알림 연결`(`#btn-tg-link`)을 1차 알림 선택지로 유지, 권한 거부 문구는 초기 로드에 띄우지 않고 권한 거부·iOS·미지원 상태에서 버튼을 누를 때만 한 줄 안내(거부 상태에서도 버튼 비활성화 안 함), 구독·해제 로직은 그대로, v58: 관리자 보드 상단 `대리인 관리` 패널(`<details id="agents-panel">`)·`localStorage dgr_agents` 등록/수정/삭제 폼·`regions.json` 드롭다운 로드·전용 CSS(`.agents-panel`·`.af-*`·`.agent-card*`) 삭제 — 카드 `담당: …` 배지는 유지(매칭은 서버 `list`의 `agents`만, 관리자 담당·`전담 대리인 없음 (관리자)`는 누를 동작 없이 표시만), v57: 맨 위 `← 구매자 요청 페이지` 링크(`.back-link` · `index.html` 이동)와 쓰지 않는 CSS 제거 — 제목·`다크 모드` 버튼·레이아웃 그대로, v56: 상단 신원 줄 `텔레그램 알림 연결` 옆 **`브라우저 알림 켜기`**(`#btn-push`·`data-state` off/on/denied/unsupported/ios) — 권한 거부·미지원·아이폰 홈 화면 추가 전 상태 문구, 탭 복귀 시 권한 재확인, 구독은 새 `helper_push_subscribe`/`helper_push_unsubscribe` + 구버전 `unknown_action` → `push_subscribe` 폴백, v55: `?k=` 전용 링크로 서버 확인을 마친 대리인에게만 `텔레그램 알림 연결` 슬림 링크 `#btn-tg-link`(t.me/daangnbaro_bot?start=<helperToken>) 표시 · v54: 보드가 보이고 로그인된 동안 20초마다 조용히 자동 갱신 — `syncBusy` 잠금·숨김 시 일시정지·10초 스로틀과 중복 없음, 바뀐 게 없으면 다시 그리지 않고 바뀌면 스크롤·펼친 멘트·포커스 보존, v52·v53: 요청 카드 상단을 당근 관리자 보드 `전체 요청` 카드와 같은 디자인·색·문구로 통일 — `표준 멘트 보기` 아래는 그대로). Google 로그인 또는 `?k=<helperToken>` 전용 링크, 관리자만 삭제 |
| `apply.html` | v1 대리인 자동 신청 페이지 (단일 파일, 모바일 우선 390px, **간소화**) — 활동명(닉네임)·구글 이메일·당근 동네 1(필수)·당근 동네 2(선택)만 받습니다. 동네는 `REGION_TREE`(`regions.json` 의 시·도 16개 → 시·군·구 255곳과 100% 같은 사본)로 시·도 → 시·군·구 드롭다운을 이어 고르고(같은 지역은 두 번 고를 수 없게 막음) 공개 POST `{action:"helper_apply", name, email, region1, region2, hp_field}` → Apps Script `/exec`(text/plain JSON)로 보냅니다. 버튼 아래 한 줄 안내 `결제·송금은 구매자가 직접 하며, 대리인은 안내 멘트 전달만 진행해요.` 외 체크박스·라디오·시간대 칩은 없습니다. 성공하면 `신청이 접수됐어요! 관리자 승인 후 전용 보드 링크를 전달해 드립니다.` 카드를 보여 줍니다. 허니팟 `hp_field` 포함 · helperToken·관리자 비밀값 없음 · `noindex` · 라이트/다크 · `shared.js?v=20270101-45`(테마·엔드포인트 재사용) |
| `shared.js` | 두 페이지 공용 헬퍼 (`buildMent`, 테마 토글, 지역 태그, `dgr_sync_config`, `syncPull`/`pushAdd`/`pushStatus`/`pushDelete`, viewToken 유틸 등). `index.html`·`helper.html`에서 `shared.js?v=20270101-45`로 로드 |
| `open.html` | v49 Android 당근 앱 직행 · v44 텔레그램 알림 브리지 — `멘트 복사 · 상품 열기` 버튼이 여는 페이지(표준 멘트 복사 후 당근 상품 이동 · `strictDaangnUrl` 화이트리스트). v49: Android UA는 `intent://<host><path><search>#Intent;scheme=https;package=com.towneers.www;S.browser_fallback_url=<encoded>;end`로 당근 앱을 바로 열고 앱이 없으면 fallback URL, iOS·PC는 `productUrl` 직접 이동. v48: 로드 즉시 `id`·`sig` 로 `mark_asking` 을 sendBeacon/keepalive 로 논블로킹 발사(waiting→asking 자동 · URL 에 `tg_secret` 없음) |
| `preview.html` | 구매자/대리인 2분할 미리보기 |
| `terms.html`, `privacy.html` | 이용약관·환불 기준(v25), 개인정보처리방침 |
| `regions.json` | 전국 시/도 → 시/군/구 → 읍/면/동 선택 데이터 |
| `assets/bunny-carrot-box.png` | 헤더 아이콘·파비콘 |
| `manifest.json`, `sw.js` | 대리인 보드 PWA·웹 푸시 (캐시 없음). v50부터 구매자 결과 알림도 같은 push 핸들러로 표시(`?t=` 조회 링크 · https 당근 상품 URL만 열기) |
| `sync/Code.gs`, `sync/README.md` | 구글 시트 + Apps Script 웹앱 백엔드 (시트 구조·API·권한 탭·배포 방법). 현재 소스 `v54`(v54: 텔레그램 웹훅 `update_id` CacheService 중복 차단 600초 · `helper_resend_tg` 30초 쿨다운 · `[알림 미연결 대리인 배정]` 관리자 폴백 경고 · `buildHelperForwardMessage_` `보드 하단` 문구 · `setTelegramWorkerWebhook_()` Worker `/tg-webhook` 등록, v52: 대리인 승인 전달용 메시지에 텔레그램 1탭 알림 연결 딥링크 `https://t.me/daangnbaro_bot?start=<helperToken>` 추가 — `buildHelperForwardMessage_` 가 `helper.html?k=…` 보드 링크와 함께 보내고, 64자 넘는 토큰은 딥링크 생략, `브라우저 알림 켜기` 안내 포함, v51: 대리인 보드 전용 웹 푸시 구독 액션 `helper_push_subscribe`/`helper_push_unsubscribe` — helperToken(활성 role=helper·상수 시간 비교) 또는 Google ID 토큰, `푸시구독` 탭 이메일 기준 저장·본인 행만 해제, 응답·로그 비밀값 미노출, v50: 대리인 자동 신청 — 공개 `helper_apply` · 새 탭 `대리인신청`(appId | email | name | regions | status | createdAt | updatedAt) · 공개 `helper_apply` 는 `name`·`email`·유효 지역 1곳 이상(`region1`, 선택 `region2` — 같으면 합침 · 쉼표로 이은 `대구 북구, 대구 중구` 까지)만 요구 · `권한` 탭에 role=pending·active=FALSE 대기 행(로그인·배정·전용 링크·푸시·텔레그램 대상 제외) · 관리자 개인 텔레그램 [새 대리인 신청] 알림(버튼 `✅ 승인` `h_ok:<appId>` / `❌ 거절` `h_no:<appId>` · 웹훅 시크릿+관리자 chat 검증) · 승인 시 role=helper·active=TRUE·40자 helperToken 발급(있으면 재사용·멱등) 후 전용 링크(`helper.html?k=…`) 전달용 메시지 1통 · 거절 시 role=rejected · v49: 텔레그램 `/start <helperToken>` 딥링크 자동 연결 — `allowed_updates` 에 `message` 추가 · `handleTelegramMessage_` · `권한` J열 `telegramChatId` 자동 생성/기록 · 텔레그램 2줄 버튼 — 1행 `멘트 복사 · 상품 열기` | `대리인 보드 열기`, 2행 상태변경 버튼 · 관리자 담당 배정은 시트 regions 기준, 구매자 푸시 `구매자푸시` 탭 · v48 `open.html` 클릭 시 서명된 `mark_asking` 으로 waiting→asking 자동 전환 + 알림 메시지 `✓ 문의 중` 갱신), **배포 버전 33** (다음 배포 = 34) |
| `worker/index.js`, `worker/README.md` | Cloudflare Worker: 당근 상품 메타 프록시 + 웹 푸시 발송 (`POST /push/send`) + 구매자 빠른 접수 (`POST /submit` — `add` 검증 뒤 202 `queued` 즉시 응답, Apps Script `/exec` 전달은 `ctx.waitUntil` · 테스트용 내부 함수 `__submitTest`) + v54 텔레그램 웹훅 프록시 (`POST /tg-webhook` — `X-Telegram-Bot-Api-Secret-Token` 헤더 검증 뒤 즉시 200 OK, `/exec?tg_secret=` 전달은 `ctx.waitUntil` · `__tgWebhookTest`) |
| `README.md` | 파일별 버전 이력·동작 설명 (변경 시 갱신) |
| `tests/telegram-button.test.mjs` | v44·v45·v46 텔레그램 알림·상태변경 콜백 + v47 관리자 담당 배정 + v48 `open.html` 자동 문의 중 전환(`mark_asking` 서명 검증·waiting→asking·다른 상태 무시) + v49 `open.html` Android `intent://` · v49 텔레그램 `/start <helperToken>` 딥링크 자동 연결 · v54 `helper.html` 20초 자동 갱신 단위 테스트 + v60 `helper.html` 동기화 상태 문구 숨김(정상·성공 때 숨김, 오류 때만 표시) (`node --test tests/telegram-button.test.mjs`, 55개) |
| `tests/worker-submit.test.mjs` | v45 Worker `POST /submit` 검증·CORS·`ctx.waitUntil` 전달·재시도/로그 마스킹 + `shared.js` Worker 우선 전송·직접 폴백·queued 확인/재전송·`index.html` 유예 (`node --test tests/worker-submit.test.mjs`, 17개) |
| `tests/happytalk-tag.test.mjs` | v59 해피톡 `[당근바로구매 문의]` 태그 — 구매코드 문의 4줄 문구 첫 줄 태그 · 일반 상담 `happytalk:open` 뒤 3초 한 세션 1회(`sessionStorage` 가드)·닫으면 취소 · 이미 열린 상담창 클릭 3초 뒤 전송 · SDK 준비 전 클릭 지연 · SDK 공개 설정 + v60 플로팅 `상담하기` 최신 저장 요청 4줄 자동 첨부(최신 `ts` 선택 · `sample`/`fromSync`/`dgr_del_*`/비4자리 제외 · 빈 상품명 기본값 · 같은 코드 중복 방지 · 새 코드 재전송 · 일반 태그 뒤 새 코드 · 카드 문의와 중복 없음) (`node --test tests/happytalk-tag.test.mjs`, 18개) |

| `tests/helper-webpush.test.mjs` | v56·v59·v60 대리인 보드 웹 푸시 + v54 알림 미연결 대리인 폴백 경고 단위·통합 테스트 (`node --test tests/helper-webpush.test.mjs`, 15개) — helper.html 하단 한 줄 나란한 알림 버튼(`텔레그램 알림 켜기`·`브라우저 알림`)·상태·초기 무안내·탭 안내·iOS 안내·토큰 비저장, `helper_push_*` 인증(관리자/대기/비활성 거부·Google 토큰·adminKey 거부), 구독 격리, add 반경 8km 발송·텔레그램 공존·만료 정리, 채널 장애 독립성, 로그 비밀값 미노출, Worker `/push/send` 410·외부 URL 차단 |
| `tests/helper-apply.test.mjs` | v50 대리인 자동 신청 + v53·v54 `helper_resend_tg` 30초 쿨다운 단위·통합 테스트 (`node --test tests/helper-apply.test.mjs`, 32개) — `vm.Script` 문법 검사(Code.gs·shared.js·apply.html inline script) · apply.html 간소화 필수 항목·없어진 체크박스/라디오/시간대 미존재·성공 문구·비밀값 미노출 · `REGION_TREE` 와 `regions.json` 일치 + 255개 옵션 전부 정규화·매칭 통과 · 지역 정규화(`normalizeApplyRegion_`·`normalizeApplyRegions_`)·쉼표 두 지역 매칭·이메일·`h_ok:`/`h_no:` 파싱·텔레그램 최소 항목 메시지 · `helper_apply` 저장·검증 오류·중복·허니팟·속도 제한 · pending 행 격리(로그인·배정·푸시·텔레그램·관리자 agents) · 콜백 관리자 권한(시크릿·chat·from) · 승인(토큰 발급·전용 링크 전달·helperToken 인증) · 멱등성 · 거절·재신청 |
| `tests/audit-copy.test.mjs` | v54 문구·개인정보처리방침 정적 테스트 (`node --test tests/audit-copy.test.mjs`, 5개) — `index.html` 시간 약속 제거·`수수료 0원` 1곳 · `privacy.html` 문의 이메일 `faction.ami@gmail.com`·텔레그램 `chat_id`·브라우저 푸시 구독 정보·Telegram 국외이전 · `Code.gs` `보드 하단` 문구 · Worker `/tg-webhook` 라우트 · inline script 문법 |
> 관리자 미니앱(`mini-apps/danggeun-admin`)은 **이 저장소에 없습니다**. 피클(Pickle) 미니앱 쪽에서 별도로 관리하며 Apps Script `adminKey`로 인증합니다. 이 저장소 작업에서 찾지 마세요.

## 반드시 지킬 동작 (깨지면 회귀입니다)

1. **`내 요청` 0건이면 카드 통째로 숨김** — `renderMyRequests()`에서 항목이 없으면 `#my-requests`에 `hidden`을 붙이고 빈 상태 문구를 넣지 않습니다. 표시는 최근 5건.
2. **구매코드 pill 탭 → 4자리 코드만 복사 + 토스트 `구매코드 {코드} 복사됨!`** — v57부터 `내 요청` 각 카드는 **상단 줄(구매코드 pill · 접수 시각 · 오른쪽 끝 상태 pill) + 중단 줄(썸네일 60×60 · 상품명 · `가격 · 판매 지역` 메타 · `열기 ↗`)** 2줄이며, 상단 줄 왼쪽의 구매코드 pill(`.req-code`, 탭 가능한 `<button>`)을 누르면 코드만 복사하고 상태 pill은 아무 동작도 하지 않습니다. 발급 배너의 큰 코드(`#issued-code`)도 같습니다. 코드는 `1000~9999` 4자리 숫자(기존 영문 코드 표시·복사 호환 유지).
3. **상품 영역(썸네일·제목·메타) 탭 → 유효한 https 당근 URL만 새 탭으로 열기** — `safeDaangnProductUrl()`(daangn.com/co.kr, karrotmarket.com만 허용)을 통과한 URL만 `<a target="_blank" rel="noopener noreferrer">`. v49부터 같은 URL이 있는 카드에는 오른쪽 `열기 ↗` 표시(`.req-open`, 같은 링크·같은 `target`/`rel`)가 함께 붙고, URL이 없으면 그리지 않습니다. 구매자 응답에는 담당자(대리인) 이름·거리·배정 정보가 내려오지 않으므로 `담당: …` 줄을 지어내지 않습니다.
4. **구매자 `채팅 문의`(등록 완료 화면 v52 · `?t=` 조회 카드 v53) → 해피톡 상담창 + 구매코드 문구 자동 전송 / 구매코드 3군데·`당근 열기` → 인사 멘트 복사** — `btn-chat-notify`·`btn-lookup-kakao`를 누르면 `window.openHappytalkInquiry(text)`가 `ht.open()` 뒤 `ht.sendText()`로 `[당근바로구매 문의]` / `[상품명]` / `구매코드: XXXX` / `문의드립니다.` 4줄을 보냅니다(`buildHappytalkInquiryText`·`openHappytalkInquiryFor`). v59부터 상담사 콘솔(해피톡 Free, `siteId 1000428550` — 부품파인더와 같은 계정)이 `siteName`·`params.title`을 표시하지 않아(실측) 구분용 첫 줄 태그를 붙입니다. 플로팅 `상담하기`는 v60부터 이 브라우저 `localStorage dgr_item_*`의 가장 최신 내 요청(4자리 코드 · `sample`/`fromSync`/`dgr_del_*` 제외, 상품명이 비면 `당근 상품 바로구매 요청`)이 있으면 같은 4줄 문구를, 없으면 `[당근바로구매 문의]` 한 줄을 `happytalk:open` 뒤 3초에 보내고 3초 전에 닫으면 취소합니다. `sessionStorage` `danggeun.happytalk.sourceTagSentKey`(`general`/`code:XXXX` — 저장소를 못 쓰면 메모리)로 같은 세션에서 같은 코드는 중복 전송하지 않고 새 요청(새 코드)이면 보내며, 일반 태그는 한 세션에 한 번만 보냅니다. 보낸 뒤 세션 가드를 채웁니다. 채팅방 준비 전 `sendText`는 빈 문구로 사라지므로 `happytalk:open` 뒤 3초(이미 열려 있으면 클릭 후 3초)에 전송합니다. SDK가 없으면 문구를 동기 복사하고 토스트로 안내합니다. **v54부터 푸터 `고객 문의`(`#footer-happytalk`)·`window.openHappytalkChat()`은 없습니다 — 푸터에는 `이용약관 · 환불 기준`·`개인정보처리방침` 두 pill만 둡니다(다시 넣지 마세요).** 우하단 해피톡 플로팅 `상담하기` 버튼은 그대로입니다. v54부터 등록 완료 화면(`#issued-box`) 구매코드 3군데(큰 코드 `#issued-code` · 1단계 `[ 6232 ]` `#issued-bank-code` · 3단계 `6232` `#issued-chat-code`)를 탭하면(Enter/Space 포함) `buildBuyerGreetingText(code)`의 구매자 → 판매자 인사 멘트 3줄(`안녕하세요!` / `구매코드 [XXXX]로 바로구매 요청·결제한 구매자입니다.` / `확인 부탁드려요!`)을 복사하고 토스트 `인사 멘트 복사됨 · 당근 채팅에 붙여넣어 주세요!`를 띄웁니다. `당근 열기`(`#issued-open-url`·`#lookup-open-url`)도 같은 인사 멘트를 복사한 뒤 당근 상품으로 이동합니다(대리인 → 판매자 `[예약중-XXXX]` 멘트인 `open.html` 브리지와 섞지 않습니다). **구매자 페이지(`index.html`)에는 오픈카톡(`open.kakao.com`) 링크가 0건입니다 — 다시 넣지 마세요.** v45부터 `내 요청` 각 행의 원형 카톡 버튼은 없습니다.
   ```
   [당근바로구매 문의]
   [{상품명}]
   구매코드: {코드}
   문의드립니다.
   ```
5. **v45 발급 배너 표시 중 입력 폼 숨김** — 발급 완료 배너(`#issued-box`)가 뜨면 입력 폼(링크·멘트·요청 버튼)을 숨기고 배너를 페이지 맨 위에 보여 줍니다. 배너 하단 `+ 다른 상품 요청하기`(`#btn-issued-new`)를 누르면 배너를 닫고 빈 입력 폼을 다시 열며 링크 입력칸에 포커스.
6. **10초 자동 갱신** — 구매자 `내 요청`은 화면이 보일 때만 10초마다 공개 단건 조회 `status_one`(최대 5건)으로 상태 배지를 갱신하고, `?t=<viewToken>` 조회 카드도 10초마다 다시 확인합니다. 숨김·오프라인일 때는 건너뜁니다.
7. **라이트/다크 모드** — `localStorage dgr_theme` + `<html data-theme>` + `#theme-toggle`, 기본은 `prefers-color-scheme`. 새 UI는 두 테마 모두에서 확인합니다.
8. **구매코드 중복 시 자동 재발급** — 서버 `duplicate_code`면 다른 4자리 코드로 최대 3회 재발급, 실패 시 `pendingSync=false` 후 수동 재시도 안내.
9. **권한은 항상 서버가 판단** — `helper.html`의 화면 숨김은 표시용일 뿐입니다. `list`·`status`·`delete`·`whoami`는 서버(`Code.gs`)의 역할·지역 필터를 그대로 따릅니다. `helper.html?k=<helperToken>` 토큰은 메모리에만 두고 `localStorage`·`sessionStorage`에 저장하지 않습니다.
10. **구매자 빠른 접수(Worker `/submit`, v45/v58)** — 구매자 `add`(`shared.js` `sendAdd`)는 Cloudflare Worker `POST /submit` 을 먼저 부르고(3초 타임아웃), `202 { ok:true, queued:true }` 면 즉시 성공 처리합니다. Worker 가 타임아웃·네트워크·CORS·HTTP ≥400·`{ok:false}` 이면 **기존 Apps Script `/exec` POST 로 반드시 폴백**해야 합니다(요청을 잃지 않게). `queued` 성공 뒤에는 4초·10초 `status_one` 확인에서 두 번 다 `not_found` 면 직접 경로로 재전송하고 `duplicate_code` 는 기존 새 코드 재발급을 유지합니다. `queuedAt` 30초 유예 동안의 `not_found` 는 삭제로 표시하지 않습니다.

11. **대리인 신청 대기 행은 항상 잠금** — `helper_apply` 는 `권한` 탭에 `role=pending` · `active=FALSE`(토큰 없음) 행만 추가하고, `permissionRowToAuth_` 는 `pending`/`rejected` 행을 `active` 값과 무관하게 비활성으로 봅니다. 승인(`h_ok`) 때만 `role=helper` · `active=TRUE` · 40자 `helperToken` 을 쓰고, 두 번 눌러도 행 추가·토큰 재발급·전달용 메시지 재발송이 없어야 합니다. `apply.html`·공개 응답에는 `helperToken`·관리자 비밀값을 절대 넣지 않습니다.

## 하지 말 것

- **민감정보 노출·로그 금지**: `helperToken`, `email`, `telegramChatId`, `kakaoLink`, 각종 시크릿을 화면·응답·콘솔·문서·저장소에 남기지 않습니다. `list` 응답의 `agents`는 **관리자 응답에만** 내려가며 필드는 `{ name, role, regions, radiusKm, active }`로 최소화합니다. 공개 저장소이므로 개인 이메일·전화번호 같은 개인정보를 커밋하지 않습니다.
- **비밀값 하드코딩 금지**: `GOOGLE_CLIENT_ID`(공개 OAuth 웹 클라이언트 ID만 `shared.js`의 `dgr_sync_config`에 허용), `ADMIN_EMAILS`/`ALLOWED_EMAILS`, `NOTIFY_TO`, `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID`, `MINIAPP_ADMIN_KEY`, VAPID 키, `PUSH_SHARED_SECRET`은 Apps Script 스크립트 속성·Cloudflare Worker Secret에만 둡니다.
- **요청하지 않은 문구·디자인 추가 금지**: 요청받은 동작을 최소한으로 바꿉니다. 문구·레이아웃을 임의로 손보지 말고, 바꿔야 하면 이유와 화면을 먼저 보고합니다.
- **관계없는 파일·코드 리포맷 금지**: 포맷팅·정렬·주석 정리만 하는 변경을 섞지 않습니다. **한 번에 한 가지 변경만.**
- **시트 구조 임의 변경 금지**: `시트1`의 헤더 행·열 순서(A~Q), `권한` 탭 열을 마음대로 바꾸지 않습니다. 스키마 변경이 필요하면 이유·호환 영향과 함께 보고합니다.
- **`sync/Code.gs` 임의 배포 금지**: Apps Script는 **새 버전 배포**가 필요하므로 클라우드 환경에서 배포하지 말고 변경 사항만 정리해 보고합니다. `worker/index.js`도 임의 배포하지 말고 변경점만 보고합니다.
- **force push·이미 푸시된 이력 재작성 금지.**

## 작업 순서

1. `git pull` (또는 `git fetch` 후 `origin/main` 최신 확인). 시작 시 `git status`가 깨끗한지 확인.
2. 변경 범위를 최소로 수정. 먼저 `README.md`의 해당 파일 버전 항목과 코드 주석 표기(`v##:`)를 읽고 맞춥니다.
3. 관련 파일만 스테이징해 **한국어 커밋 메시지**로 커밋합니다(예: `feat: v46 ...`, `fix: v46 ...`, `docs: ...`, `chore: ...`).
4. `main`에 푸시합니다(요청이 있으면 새 브랜치 → PR). `main` 푸시는 GitHub Pages 자동 빌드를 유발합니다.
5. Pages 빌드(`pages/builds/latest` → `built`, SHA 일치)와 라이브 `index.html`·`helper.html` HTTP 200을 확인합니다. 앱 코드 변경이면 바뀐 동작을 실제 화면에서 확인합니다.
6. 가능한 테스트를 실행합니다. 이 저장소에는 자동 테스트 러너가 없으므로, 핵심 동작은 Playwright 등으로 모바일 뷰포트(360·390·430px)와 PC(1280px)에서 확인하고 스크린샷은 `results/`에 남깁니다(**저장소에 커밋하지 않음**). 최소한 `내 요청` 0건 숨김, 코드 복사 토스트, 당근 URL 새 탭, 카톡 3줄 문구, 10초 갱신, 라이트/다크를 확인합니다.
7. **한국어로 짧게 보고**: 무엇을 바꿨는지, 커밋 SHA, 바뀐 파일, 검증 결과(빌드/라이브), 남은 일·미확인 사항.

## 버전 표기(v##)와 README 규칙

- 버전은 **파일별 `v##`** 입니다(현재 `index.html` v61, `helper.html` v60, `shared.js` v45, `open.html` v49, `apply.html` v1, `Code.gs` v54·배포 버전 33(다음 배포 34)). 구매자 페이지를 바꾸면 `index.html`의 다음 번호(예: `v57`)를 쓰고, 바뀐 줄에 `/* v57: ... */` 주석을 남깁니다.
- `README.md`의 `### 페이지 구성` 아래 해당 파일 항목 **맨 위에** 새 버전 요약 한 줄을 추가합니다. 기존 버전 기록은 지우지 않습니다.
- `shared.js`를 바꾸면 `index.html`·`helper.html`·`open.html`의 캐시버스터 `shared.js?v=...`를 갱신합니다(현재 `shared.js?v=20270101-45`).
- `sync/Code.gs`를 바꾸면 `sync/README.md`의 소스 버전·배포 버전 표기도 함께 맞추되, 실제 배포는 사용자가 Apps Script 편집기에서 새 버전을 만들어야 합니다.
- 커밋은 기능·버전 단위로 작게 나누고, 메시지는 한국어로 씁니다.
