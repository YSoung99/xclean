# AGENTS.md — XClean

이 프로젝트(**XClean**, GitHub: `YSoung99/xclean`, 로컬 경로: `/Users/jeong-youngsung/Developer/xclean`)는 **웹 X (`x.com` / `twitter.com`) 전용 광고·홍보 계정 감지 및 차단/표시 Chrome 확장 프로그램 (Manifest V3)** 입니다.
원본 `realzachi/typesafe-adblock`에서 출발해 **0ms 로컬 필터 + LLM Gateway(Jev) + X 전용 + 화이트리스트/키워드/피드백 관리 + X-네이티브 다크 미니멀 UI** 구조로 발전했습니다.

## 1. 핵심 구조 & 파일 맵

| 파일 | 역할 |
| --- | --- |
| `manifest.json` | MV3 매니페스트 (`XClean — AI Ad Filter for X`, `0.3.0`). `content_scripts`는 `x.com` / `twitter.com`에만 주입. `host_permissions`는 모든 HTTPS 및 `localhost` 게이트웨이 허용. |
| `icons/icon.svg` | XClean 브랜드 마크 벡터 원본 (다크 스쿼클 + 화이트 `X` + X 블루 스파클). |
| `icons/make_icons.py` | macOS PyObjC(`AppKit`) 기반 PNG 생성기 (Pillow 불필요). `icon16.png`, `icon32.png`, `icon48.png`, `icon128.png` 생성. |
| `src/typesafe.js` | Jev (`POST /v1/systemone`, `noul` 질문) 호출 모듈. 게이트웨이 프리셋(`GATEWAY_PRESETS`), URL 정규화(`resolveSystemOneUrl`), X 전용 판별 기준(`X_AD_CRITERIA`, 후보마다 반복되므로 압축 유지), 피드백 예시 포함 요청 빌더(`buildRequest`), 연결 테스트(`testConnection`). 모든 요청은 `fetchWithTimeout`(15초, `AbortSignal.timeout`)을 거치며 타임아웃은 최대 1회만 재시도. |
| `src/background.js` | MV3 서비스 워커. `chrome.storage.sync`에서 게이트웨이/모델/API 키/필터 옵션 로드, `chrome.storage.local`의 `xFeedbackExamples`를 함께 넘겨 `judgeCandidates` 호출, `totalBlocked`·`totalLocalSaved` 집계 및 X 블루(`#1d9bf0`) 탭 배지(`resetBadge` 포함) 관리. 시작 시 `chrome.storage.session.setAccessLevel(TRUSTED_AND_UNTRUSTED_CONTEXTS)`로 콘텐츠 스크립트에 세션 캐시 접근 허용. |
| `src/content.js` | X 메인 피드 트윗 전용 DOM 스캐너(`[data-testid="primaryColumn"] article[data-testid="tweet"]`), `TreeWalker` 기반 버튼 텍스트 오염 차단, 0ms 로컬 필터, LRU 판정 캐시 + 세션 캐시, 뷰포트 근접 AI 배치, 디바운스된 `MutationObserver`, 429 방지 버스트 브레이크, 고아 바 정리, SPA 배지 리셋, X-네이티브 인라인 UI. |
| `src/popup.html` / `popup.css` / `popup.js` | X 다크 테마 단일 스크롤 팝업 UI. 통계·절약 현황, 표시 방식/임계값/로컬 필터 토글, 접이식 **계정·키워드 관리**(화이트리스트 + 프로필 원클릭 추가, 차단 계정, 커스텀 키워드, JSON 백업/인라인 복원), **AI 학습 피드백** 개별 관리, **게이트웨이 & API** 설정. |
| `test/live-check.mjs` | X 트윗/홍보 계정 샘플 후보(`describeX` 형식)로 실제 API 판별을 확인하는 Node 스크립트. |

## 2. 중요한 설계 원칙 (유지해야 할 규칙)

1. **X 메인 피드 트윗 전용 (`isInMainFeed`)**:
   - 일반 웹사이트 배너/iframe 광고 제거 기능은 삭제되었으며, X 내에서도 사이드바(`sidebarColumn`, `aside`)의 "팔로우 추천", 트렌드, 사용자 추천(`UserCell`)은 건드리지 않고 **메인 피드(`primaryColumn`) 안의 `article[data-testid="tweet"]`만** 검사합니다.
   - `describeX`는 `TreeWalker`(`getCleanText`)를 사용해 XClean 자체 버튼(`광고`) 텍스트가 판별 본문에 섞이지 않도록 유지해야 합니다.
2. **X Trusted Types CSP 준수 (`src/content.js`, `src/popup.js`)**:
   - `x.com`은 엄격한 Trusted Types 정책을 적용합니다. `src/content.js`에서는 **절대 `innerHTML`이나 `outerHTML`을 사용하지 마세요.**
   - 인라인 SVG 아이콘은 반드시 `document.createElementNS("http://www.w3.org/2000/svg", ...)`로 생성하고 텍스트는 `textContent`만 사용합니다.
3. **판정 우선순위 (`collectCandidates`)**:
   1. **화이트리스트 (`xIgnoredAccounts`) 최우선**: 허용 계정은 로컬 필터·차단 목록·AI 판별에서 모두 제외하며 `광고` 신고 버튼도 붙이지 않습니다.
   2. **수동 차단 계정 (`xFlaggedAccounts`)**: 별도 바·배지·프리뷰를 띄우지 않고 타임라인에서 완전히 숨김 (`display: none`, `localSaved: true`, API 호출 없음; 팝업의 `차단 계정`에서 관리/해제 가능).
   3. **인메모리 LRU 판정 캐시 (`verdictCache`, 최대 500건, `countedKeys` 중복 집계 방지)**: X 가상화 DOM 재사용 시 재호출 없이 즉시 복원(`instant: true`). AI 판정만 `chrome.storage.session`의 `xcleanSessionVerdicts`(최근 300건, `preview` 제외, 1초 디바운스 저장)에 보관해 새로고침 후에도 재호출하지 않으며, 복원 시 현재 `threshold`로 action을 다시 계산합니다. `rescan` 시 삭제.
   4. **로컬 0ms 1차 필터 (`localFastFilter`)**: 공식 `Ad`/`Promoted`/`광고`/`프로모션`/`Sponsored` 라벨, 커스텀 키워드/도메인(`xCustomKeywords`), 기본 제휴 링크(`blockAffiliateDomains`)를 0ms 즉시 차단 (`localSaved: true`).
   5. **Jev AI 배치 판별**: 위 단계를 통과한 후보 중 **뷰포트 근처(`isNearViewport`, 위 1.5화면~아래 2.5화면)** 트윗만 `MAX_PER_BATCH = 30` 단위로 요청. 먼 트윗은 `judged`에 넣지 않아 스크롤로 가까워지면 자동 판별됩니다. 페이지 첫 배치 또는 대기 8건 이상은 `FAST_DEBOUNCE_MS = 250`, 이후는 `DEBOUNCE_MS = 600`.
4. **성능 규칙 (`src/content.js`)**:
   - 텍스트 추출은 `textContent`/`getCleanText`만 사용하고 `innerText`는 쓰지 않습니다(레이아웃 강제 재계산 방지).
   - `MutationObserver`는 추가된 루트를 `mutationRoots`에 모아 120ms 단위로 한 번만 스캔하고, `cleanupOrphanBars()`는 150ms 디바운스합니다. 고아 바 정리는 최상위 바만 대상으로 하며 바 내부 버튼은 건드리지 않습니다.
   - `collectCandidates`에서 만든 `describeX` 결과는 `descCache`(WeakMap)로 `flush()`에서 재사용합니다. `primaryColumn`은 `cachedPrimaryColumn`, 테마 팔레트는 3초 캐시(라우트 변경 시 무효화)를 씁니다.
5. **LLM Gateway 기본 지원**:
   - 기본값은 `LLM Gateway (https://api.llmgateway.io)` + 모델 `jev-latest`.
   - `Test` 버튼은 `POST /v1/systemone` 1문항 프로브(`testConnection`)를 사용합니다.
6. **X 가상화 타임라인 안전 숨김 + 원본 미니 프리뷰 + OFF 즉시 복구**:
   - `el.remove()` 대신 `animateHideX(el, bar, instant)`로 `el.style.display = "none"`을 적용합니다. 이미 차단된 계정(`accountBlocked: true`)은 바 없이 완전히 숨기고, **광고 의심** 글만 `XClean · @handle · 사유` 바와(`showPreview` ON 시) 하단 **원본 이미지 썸네일(42px, 호버 시 `#xclean-hover-preview` 확대) · 2줄 본문 요약**을 Trusted Types 준수 DOM API만으로 렌더링합니다.
   - `enabled: false` 변경 시 `clearAllXCleanUi()`로 페이지 새로고침 없이 즉시 원상 복구합니다.
7. **스토리지 루프 방지 & 비파괴적 초기화**:
   - `src/content.js`는 `chrome.storage.onChanged` 내부에서 `sync`/`local` 스토리지 쓰기를 절대 호출하지 않으며, 직렬화 비교 후 실제 변경 시에만 캐시 일부를 퍼지하고 재스캔합니다. 유일한 예외는 퍼지 후 디바운스로 다시 저장하는 `chrome.storage.session`의 `xcleanSessionVerdicts`이며, 리스너는 `session` 영역을 무시하므로 루프가 생기지 않습니다.
   - 팝업의 **피드백 초기화**(`#resetFeedback`)는 `xFeedbackExamples`만 비우고 화이트리스트(`xIgnoredAccounts`), 차단 계정(`xFlaggedAccounts`), 커스텀 키워드(`xCustomKeywords`)는 보존해야 합니다.
8. **macOS Chrome 팝업 호환 인라인 JSON 복원**:
   - macOS Chrome에서는 `<input type="file">` 네이티브 파일 선택창이 열릴 때 팝업이 즉시 닫히므로, JSON 가져오기는 반드시 팝업 내부의 인라인 `<textarea>` 붙여넣기 방식(`#importBox`)을 유지합니다.

## 3. 저장소 스키마

- `chrome.storage.sync`:
  - `provider`, `baseUrl`, `model`, `apiKey`, `enabled`, `threshold` (기본 `0.7`), `mode` (`"remove"` | `"highlight"`), `toast` (기본 `true`), `showPreview` (기본 `true`), `localFastFilter` (기본 `true`), `blockAffiliateDomains` (기본 `true`)
- `chrome.storage.local`:
  - `totalBlocked`: 누적 차단/표시 건수
  - `totalLocalSaved`: 로컬 필터/차단 계정으로 절약한 API 판정 건수
  - `xFlaggedAccounts`: `{ [handle]: { p, forceHide, reason? } }` (소문자, `@` 제외)
  - `xIgnoredAccounts`: `{ [handle]: true }` (화이트리스트)
  - `xCustomKeywords`: `string[]` (커스텀 차단 키워드·도메인)
  - `xFeedbackExamples`: `[{ verdict: "ad"|"not_ad", author_handle, author_name, text, card_text, external_links }]` (최대 12건)
- `chrome.storage.session` (브라우저 종료 시 삭제):
  - `xcleanSessionVerdicts`: `[[tweetKey, { action, p, reason?, source: "ai", handle }]]` (최근 300건, AI 판정만)

## 4. 개발 & 검증 방법

빌드 단계 없는 순수 ES Module Chrome 확장 프로그램입니다.

```bash
# 문법 및 매니페스트 검증
python3 -m json.tool manifest.json > /dev/null
python3 -m json.tool package.json > /dev/null
node --check src/typesafe.js src/background.js src/content.js src/popup.js test/live-check.mjs test/relay.mjs

# 아이콘 재생성
npm run icons
```

브라우저 반영:
1. `chrome://extensions`에서 **XClean** 새로고침(`↻`)
2. `x.com` 탭 새로고침

## 5. 사용자 선호 / 커뮤니케이션 참고

- 한국어로 간결하게 소통합니다.
- 저장소는 `YSoung99/xclean` (`origin`)으로 연결되어 있습니다. 명시적인 요청이 있을 때만 원격 푸시를 실행합니다.
