# danggeun-meta-proxy (Cloudflare Worker · 무료 플랜)

`danggeun-buy-code` 구매자 페이지가 **당근 상품 링크**를 붙여넣었을 때
**판매자 지역(시/도·시/군/구·읍/면/동)** 과 **정확한 상품명·가격·대표 상품 사진(`image`)** 을 자동으로 채우도록,
당근 상품 HTML에서 메타 정보를 읽어 JSON으로 돌려주는 아주 작은 프록시입니다.

- 배포 주소: `https://danggeun-meta-proxy.faction-ami.workers.dev`
- Cloudflare 계정: `faction.ami@gmail.com` / 계정 ID `6c6a62fab9cf889aded665648cbb3919`
- 요금제: **Free (무료)** — 결제 카드 등록 없음, 요청 100,000건/일 한도
- **`bupumfinder` 저장소·사이트·Vultr 서버와는 완전히 분리된 별도 환경**입니다. (같은 계정·서버·도메인을 쓰지 않음)

## 엔드포인트

```
GET /?url=<당근 상품 URL>      → 매물 메타 JSON
GET /health                   → { "ok": true, "service": "danggeun-meta-proxy", "time": "..." }
OPTIONS /                     → CORS preflight (204)
POST /push/send               → 대리인 웹 푸시 발송 (X-Push-Secret 필요 · 아래 절)
POST /submit                  → 구매자 빠른 접수(queued) — 202 즉시 응답 · 아래 절
POST /tg-webhook              → 텔레그램 웹훅 프록시(v54) — 즉시 200 OK 뒤 Apps Script 로 비동기 전달 · 아래 절
```

### POST /push/send — 대리인 웹 푸시 (RFC 8291 · RFC 8292)

Apps Script가 새 요청(`action:"add"`)을 저장한 뒤 담당 대리인·관리자의 구독으로 이 엔드포인트를 부릅니다.

- 요청 헤더: `X-Push-Secret: <PUSH_SHARED_SECRET>` (누락 401 `unauthorized`, 불일치 403 `forbidden` · 상수 시간 비교)
- 요청 본문:
  ```json
  { "subscriptions": [ { "endpoint": "https://…", "keys": { "p256dh": "…", "auth": "…" } } ],
    "payload": { "title": "…", "body": "…", "url": "https://junghan1121.github.io/danggeun-buy-code/helper.html", "tag": "dgr-<id>" } }
  ```
- 응답: `{ "ok": true, "sent": 1, "failed": 0, "expiredEndpoints": ["https://…"] }` (허용되지 않은 endpoint는 보내지 않고 `failed`/`blocked`로 셈)
- 빈 구독 배열 `{ "subscriptions": [], "payload": {…} }`은 200 `{ ok:true, sent:0, failed:0, expiredEndpoints:[] }`.
- 구현: **순수 Web Crypto API**로 RFC 8291 `aes128gcm` 암호화(ECDH P-256 + HKDF-SHA-256 + AES-128-GCM, 단일 레코드) + RFC 8292 VAPID ES256 JWT(`Authorization: vapid t=…, k=…`). 외부 패키지 없음. `TTL: 86400`, `Urgency: high`.
- **SSRF 방지**: 발송 endpoint는 `https`이고 다음 호스트만 허용합니다 — `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `wns.windows.com`, `*.push.apple.com`, `*.notify.windows.com`. 포트·사용자 정보가 있는 주소와 리다이렉트(`redirect: manual`)는 거절합니다. `payload.url`은 `https://junghan1121.github.io/danggeun-buy-code/` 아래 주소만 허용합니다.
- **필요한 Worker Secret**: `PUSH_SHARED_SECRET`, `VAPID_PUBLIC_KEY`(base64url 87자), `VAPID_PRIVATE_KEY`(base64url 43자), `VAPID_SUBJECT`(예: `mailto:faction.ami@gmail.com`). 값은 Worker Secret과 금고에만 두고 저장소·응답·로그에 남기지 않습니다.
- Worker 배포 예시(임시 API 토큰으로 secret 등록 후 삭제):
  ```bash
  # 시크릿(예)
  curl -X PUT "https://api.cloudflare.com/client/v4/accounts/6c6a62fab9cf889aded665648cbb3919/workers/scripts/danggeun-meta-proxy/secrets" \
    -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' \
    -d '{"name":"PUSH_SHARED_SECRET","text":"<값>","type":"secret_text"}'
  # 코드 배포는 아래 '수정·재배포 방법'과 동일
  ```

### POST /submit — 구매자 빠른 접수(큐잉)

구매자 페이지(`index.html` → `shared.js` `sendAdd`)가 새 요청(`action:"add"`)을 **Apps Script 대신 이 Worker로 먼저** 보냅니다.
Worker는 페이로드를 가장자리에서 검증만 하고 **`202 { ok:true, queued:true, id, code, viewToken }` 를 바로** 돌려준 뒤,
실제 Apps Script `/exec` 전달(구글 시트 쓰기 · 텔레그램 · 웹 푸시)은 **`ctx.waitUntil(...)` 안에서** 이어 갑니다.
(시트 쓰기가 3~5초 걸려도 구매자 화면은 1초 안에 끝난다.)

- 요청: `Origin: https://junghan1121.github.io` · `Content-Type: application/json` · 본문 `{ "action":"add", "item":{ … } }`
  (Apps Script `add` 와 같은 모양 — `id, code, ts, createdAt, title, price, image, link, toRegion, tip, fromRegion, source, viewToken?`)
- 응답: `202` `{ "ok":true, "queued":true, "id":"req_…", "code":"5153", "viewToken":"…" }` · `Cache-Control: no-store` · `Access-Control-Allow-Origin: https://junghan1121.github.io`
- **검증(400/403/413, 실패 시 전달하지 않음)**

  | 상황 | HTTP | `error` |
  | --- | --- | --- |
  | `Origin` 이 없거나 허용 출처가 아님 | 403 | `forbidden_origin` |
  | 본문이 16KB(UTF-8) 초과 | 413 | `payload_too_large` |
  | JSON 아님 · 객체 아님 | 400 | `invalid_json` |
  | `action !== "add"` | 400 | `invalid_action` |
  | `item` 없음 | 400 | `invalid_item` |
  | `item.id` 가 `[A-Za-z0-9_-]{4,48}` 아님 | 400 | `invalid_id` |
  | `item.code` 가 4자리 숫자(1000~9999) 아님 | 400 | `invalid_code` |
  | `item.viewToken` 이 있는데 `[A-Za-z0-9_-]{20,64}` 아님 | 400 | `invalid_view_token` |
  | `item.link` 가 있는데 `https` 당근(daangn.com·하위 도메인) 주소가 아님 | 400 | `invalid_link` |

- **정규화**: 허용한 필드만 넘깁니다(모르는 필드는 버림). `title` 120 · `price` 30 · `toRegion` 60 · `fromRegion` 60 · `source` 20 · `createdAt` 30 · `link` 500자, 제어문자·연속 공백 정리(`Code.gs` `text_` 와 같은 규칙), `image` 는 `https` 주소가 아니면 버림. `viewToken` 이 없으면 Worker가 32자 base62 토큰을 만들어 넘기고 그 값을 응답에도 담습니다(Apps Script `add_` 가 유효한 토큰을 그대로 저장).
- **전달 주소**: `env.SYNC_ENDPOINT`(Worker 변수, 선택) 가 `^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$` 와 맞으면 그 주소, 없거나 형식이 틀리면 `worker/index.js` 의 `DEFAULT_SYNC_ENDPOINT`(=`shared.js` 와 같은 공개 웹앱 주소 — 비밀 값 아님).
- **전달 방식**: `POST` `Content-Type: application/json` · `{ action:"add", item }` · 타임아웃 10초. 네트워크 오류·타임아웃·HTTP 5xx·`busy`·`server_error` 는 1.5초 뒤 **한 번 더** 시도합니다. `duplicate_code`·`full`·`rate_limited`·`invalid_item` 은 재시도해도 같으므로 바로 멈춥니다.
- **로그**: `{ "event":"submit_forward", "attempt", "status", "result" }` — 결과 코드(`ok` · `duplicate_ok` · `duplicate_code` · `timeout` · `fetch_failed` …)만 남기고 **viewToken·상품명·제목은 남기지 않습니다.**
- **중복 방지**: Apps Script `add_` 가 같은 `id` 재전송을 중복 행 없이 성공(`duplicate:true`)으로 돌려주므로, Worker 재시도·구매자 확인 재전송이 겹쳐도 행은 하나입니다.
- **구매자 쪽 확인**: `shared.js` `sendAdd` 는 Worker가 3초 안에 응답하지 않거나 실패(네트워크·CORS·HTTP ≥400·`{ok:false}`)하면 기존처럼 Apps Script `/exec` 로 **직접 폴백**합니다. `queued:true` 로 성공하면 4초·10초 뒤 `status_one` 으로 실제 시트 반영을 확인하고, 두 번 모두 `not_found` 면(= waitUntil 전달 실패·`duplicate_code` 등) 직접 경로로 다시 보냅니다(`duplicate_code` 면 기존처럼 새 4자리 코드로 재발급). 그 전 잠깐의 `status_one` `not_found` 는 삭제로 보지 않습니다(`queuedAt` 30초 유예).
- **배포**: Worker 코드 재배포만 필요합니다. 새 Secret 은 없습니다(`SYNC_ENDPOINT` 는 선택 변수). Apps Script `sync/Code.gs` 는 변경·재배포 불필요합니다.


### POST /tg-webhook — 텔레그램 웹훅 프록시 (v54)

텔레그램이 봇 업데이트를 보내는 웹훅 주소를 Apps Script `/exec` 대신 이 Worker 로 둡니다.
Apps Script `/exec` 는 구조상 항상 **302 Found** 를 돌려줘 텔레그램이 실패로 보고 같은 update 를 재시도하던 문제(`Wrong response from the webhook: 302 Found`)를 여기서 끊습니다.

- **검증**: `X-Telegram-Bot-Api-Secret-Token` 헤더(텔레그램 `setWebhook` 의 `secret_token` 값) 또는 `?secret=` 쿼리를 Worker Secret **`TELEGRAM_WEBHOOK_SECRET`** 과 상수 시간 비교합니다(누락 401 `unauthorized`, 불일치 403 `forbidden`, Secret 미설정 500 `tg_webhook_not_configured`). 값은 응답·로그에 남기지 않습니다.
- **응답**: 검증을 통과하면 본문을 확인한 뒤(JSON · 객체 · 64KB 이하) 텔레그램에는 **즉시 `200 ok`**(text/plain · `Cache-Control: no-store`)를 돌려줍니다. GET 등 다른 메서드는 405, 잘못된 JSON 은 400 `invalid_json`, 64KB 초과는 413 `payload_too_large`.
- **전달**: 검증된 update 원문 그대로 `POST` Apps Script `/exec?tg_secret=<같은 TELEGRAM_WEBHOOK_SECRET>` — `ctx.waitUntil` 안에서 보냅니다(타임아웃 10초 · 끝난 뒤 로그 `{ event:"tg_webhook_forward", attempt, status, result }` · update 내용·chat id·시크릿은 로그에 남기지 않음).
- **재시도**: 네트워크 오류·타임아웃·HTTP 5xx·`busy`·`server_error` 는 1.5초 뒤 한 번 더 시도합니다. `unauthorized`·`forbidden_chat` 같은 거절은 재시도하지 않습니다. Apps Script `Code.gs` v54 도 `update_id` 를 600초 캐시로 기록해 같은 update 가 다시 와도 한 번만 처리합니다(이중 방어).
- **필요한 Worker Secret**: `TELEGRAM_WEBHOOK_SECRET` — Apps Script 스크립트 속성 `TELEGRAM_WEBHOOK_SECRET` 과 **같은 값**을 넣습니다. 전달 주소는 `/submit` 과 같은 `SYNC_ENDPOINT`(선택 변수) 또는 기본 웹앱 주소를 씁니다.
- **웹훅 등록**: Apps Script 편집기에서 `setTelegramWorkerWebhook_()` 를 1회 실행하면 `setWebhook(url = https://danggeun-meta-proxy.faction-ami.workers.dev/tg-webhook, secret_token = TELEGRAM_WEBHOOK_SECRET, allowed_updates = [callback_query, message])` 로 등록됩니다. 기존 `setTelegramWebhook_()`(직접 `/exec` 주소)은 폴백용으로 남아 있습니다.


성공 응답 예시:

```json
{
  "ok": true,
  "title": "모뉴엘 로봇청소기 RM6500 판매합니다",
  "region": "대구광역시 서구 중리동",
  "rawRegion": "중리동",
  "regionParts": { "sido": "대구광역시", "sgg": "서구", "emd": "중리동" },
  "price": "25,000원",
  "image": "https://img.kr.gcp-karroter.net/origin/article/202612/....webp?f=webp&q=95&s=320x320&service=webapp&t=inside",
  "articleId": "1314699229",
  "category": "생활가전",
  "status": "Ongoing",
  "source": "https://www.daangn.com/kr/buy-sell/...",
  "fetchedAt": "2026-12-24T00:57:00.133Z"
}
```

실패는 숨기지 않고 `{ "ok": false, "error": "...", "message": "..." }` 로 돌려줍니다.

| 상황 | HTTP | `error` |
| --- | --- | --- |
| `url` 파라미터 없음 | 400 | `missing_url` |
| 당근 외 도메인 / https 아님 / 허용 경로 아님 | 400 | `invalid_host` · `invalid_protocol` · `invalid_path` · `invalid_url` |
| 당근이 404·410 (삭제된 매물) | 404 | `not_found` |
| 당근이 403·429·503 (봇 차단·요청 제한) | 502 | `upstream_blocked` |
| 타임아웃 | 504 | `upstream_timeout` |
| 본문에서 매물 정보를 못 찾음 | 502 | `parse_failed` |

## 보안 규칙

- **SSRF 방지**: `?url=` 은 `https://www.daangn.com` 또는 `https://daangn.com` 의
  `/kr/buy-sell/...`, `/buy-sell/...`, `/kr/articles/...`, `/articles/...` 경로만 허용합니다.
  쿼리·해시·계정·포트는 버리고 정규화한 경로로만 요청하며, 리다이렉트가 당근 밖으로 나가면 차단합니다.
- **푸시 SSRF 방지**: `POST /push/send`는 `PUSH_SHARED_SECRET` 검증을 통과한 요청만 처리하고 위 허용 호스트에만 보냅니다.
- **CORS**: `Access-Control-Allow-Origin: https://junghan1121.github.io` 만 응답에 붙습니다. (OPTIONS 204)
- **캐시**: 성공 응답에 `Cache-Control: public, max-age=300`, 상위 당근 요청에도 `cacheTtl: 300`을 적용해 중복 호출을 줄입니다.

## 파싱 방식

1. 당근 상품 페이지의 `window.__remixContext = {...}</script>` JSON에서
   `loaderData` 안의 `product` 객체(`title`, `price`, `region{name1,name2,name3}`, `category`, `status`)를 찾습니다.
2. JSON 파싱이 실패하면 `"product":{...}` · `"region":{...}` 정규식으로, 그래도 없으면
   `og:title`·`karrot:embed_view_type:*` 메타 태그로 폴백합니다.
3. `region` 문자열은 `시/도 시/군/구 읍/면/동` 형태로 조합해 돌려줍니다.
4. `image` 는 `product.images[0]` → `og:image` → `twitter:image` 순으로 대표 사진 1장을 고릅니다. `https:` 주소가 아니거나 없으면 `null` 입니다. 당근 이미지 CDN(`img.kr.gcp-karroter.net` 등)은 `s=1440x1440` 같은 크기 파라미터를 지원하므로, 모바일 요약 카드 썸네일(72px)에 맞게 `s=320x320`으로 줄여 돌려줍니다. (CDN은 `access-control-allow-origin: *` 이고 hotlink를 막지 않아 브라우저 `<img referrerpolicy="no-referrer">`가 바로 불러올 수 있습니다.)

## 수정·재배포 방법

- **웹 편집기**: Cloudflare Dashboard → Compute → Workers & Pages → `danggeun-meta-proxy` → **Edit code** → `index.js` 수정 → **Deploy**.
- **API**: 계정에 `Workers Scripts: Edit` 권한의 API 토큰을 만들어
  ```bash
  curl -X PUT "https://api.cloudflare.com/client/v4/accounts/6c6a62fab9cf889aded665648cbb3919/workers/scripts/danggeun-meta-proxy" \
    -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    -F 'metadata={"main_module":"index.js","compatibility_date":"2026-12-01"};type=application/json' \
    -F 'index.js=@worker/index.js;type=application/javascript+module'
  ```
  (2026-12-24 최초 배포 때만 임시 토큰을 만들어 쓰고 바로 삭제했습니다. 토큰은 금고에 남아 있지 않습니다.)

## 한계 / 주의

- 당근이 Cloudflare Worker의 요청을 봇으로 차단하면 `upstream_blocked` / `parse_failed`로 정직하게 실패합니다. (2026-12-24 실제 매물 3건 정상 확인)
- 판매자 동네 이름이 `regions.json` 목록과 다르면(예: 행정동 `상중이동`) 프런트에서 시/도·시/군/구만 맞추고 읍/면/동은 **직접 입력** 칸에 채워 안내합니다.
- 페이지 구조가 바뀌면 파서가 깨질 수 있습니다. 그때는 1번(Remix JSON)부터 다시 확인하세요.

## 참고 — 요청 저장소(기기 간 동기화)와는 별개

이 Worker는 **당근 상품 메타(제목·가격·지역·사진) 조회 전용**과 빠른 접수 전달(`POST /submit`)을 맡습니다. 구매자 요청을 기기에 저장하고 공유하는 저장소는 이 Worker가 아니라 **구글 시트 + Apps Script 웹앱**입니다 — `../sync/Code.gs` · `../sync/README.md` 참고. Worker는 `/submit` 으로 받은 `add` 페이로드를 검증해 Apps Script 로 전달만 할 뿐, 요청 데이터를 저장하지 않습니다. (`danggeun-buy-code` 안에서도 두 기능은 서로 분리되어 있습니다.)
