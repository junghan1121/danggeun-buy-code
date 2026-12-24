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
```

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

이 Worker는 **당근 상품 메타(제목·가격·지역·사진) 조회 전용**입니다. 구매자 요청을 기기 간에 공유하는 저장소는 이 Worker가 아니라 **구글 시트 + Apps Script 웹앱**입니다 — `../sync/Code.gs` · `../sync/README.md` 참고. Worker에는 요청 데이터를 저장하지 않습니다. (`danggeun-buy-code` 안에서도 두 기능은 서로 분리되어 있습니다.)
