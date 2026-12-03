# AGENTS.md — XClean

이 프로젝트(**XClean**, GitHub: `YSoung99/xclean`, 로컬 경로: `/Users/jeong-youngsung/Developer/xclean`)는 **웹 X (`x.com` / `twitter.com`) 전용 광고·홍보 계정 감지 및 차단/표시 Chrome 확장 프로그램 (Manifest V3)** 입니다.
원본 `realzachi/typesafe-adblock`에서 출발해 **LLM Gateway + Jev + X 전용 + 사용자 피드백 학습 + X-네이티브 다크 미니멀 UI** 구조로 커스터마이징되었습니다.

## 1. 핵심 구조 & 파일 맵

| 파일 | 역할 |
| --- | --- |
| `manifest.json` | MV3 매니페스트 (`XClean — AI Ad Filter for X`). `content_scripts`는 `x.com` / `twitter.com`에만 주입. `host_permissions`는 모든 HTTPS 및 `localhost` 게이트웨이 허용. |
| `icons/icon.svg` | XClean 브랜드 마크 벡터 원본 (다크 스쿼클 + 화이트 `X` + X 블루 스파클). |
| `icons/make_icons.py` | macOS PyObjC(`AppKit`) 기반 PNG 생성기 (Pillow 불필요). `icon16.png`, `icon32.png`, `icon48.png`, `icon128.png` 생성. |
| `src/typesafe.js` | Jev (`POST /v1/systemone`, `noul` 질문) 호출 모듈. 게이트웨이 프리셋(`GATEWAY_PRESETS`), URL 정규화(`resolveSystemOneUrl`), X 전용 판별 기준(`X_AD_CRITERIA`), 피드백 예시 포함 요청 빌더(`buildRequest`), 연결 테스트(`testConnection`). |
| `src/background.js` | MV3 서비스 워커. `chrome.storage.sync`에서 게이트웨이/모델/API 키 로드, `chrome.storage.local`의 `xFeedbackExamples`를 함께 넘겨 `judgeCandidates` 호출, X 블루(`#1d9bf0`) 탭 배지 카운트 관리. |
| `src/content.js` | X DOM 스캐너 및 X-네이티브 인라인 UI. 트윗(`article[data-testid="tweet"]`)·추천 계정(`[data-testid="UserCell"]`) 추출, Trusted Types 준수 SVG/버튼 렌더링, 하단 액션바 `광고` 버튼, 3단계 확신도 처리, `animateHideX()` 숨김 애니메이션, 계정 차단/무시/피드백 저장. |
| `src/popup.html` / `popup.css` / `popup.js` | X 다크 테마(`#000000` / `#16181c` / `#1d9bf0`) 기반 팝업 UI. 통계 카드, 학습 현황 스트립, 세그먼트 Mode(`remove`/`highlight`), 임계값 슬라이더, 토스트 토글, 접이식 게이트웨이/API 설정 및 `Test` 버튼, 다시 스캔·학습 초기화. |
| `test/live-check.mjs` | X 트윗/홍보 계정 샘플 후보(`describeX` 형식)로 실제 API 판별을 확인하는 Node 스크립트. |

## 2. 중요한 설계 원칙 (유지해야 할 규칙)

1. **X 전용**: 일반 웹사이트 배너/iframe 광고 제거 기능은 의도적으로 삭제했습니다. `x.com` / `twitter.com` 외 사이트에서는 동작하지 않아야 합니다.
2. **X Trusted Types CSP 준수 (`src/content.js`)**:
   - `x.com`은 엄격한 Trusted Types 정책을 적용합니다. `src/content.js`에서는 **절대 `innerHTML`이나 `outerHTML`을 사용하지 마세요.**
   - 인라인 SVG 아이콘은 반드시 `document.createElementNS("http://www.w3.org/2000/svg", ...)`로 생성하고 텍스트는 `textContent`만 사용합니다.
3. **LLM Gateway 기본 지원**:
   - 기본값은 `LLM Gateway (https://api.llmgateway.io)` + 모델 `jev-latest`.
   - `Vercel AI Gateway`, `Pydantic AI Gateway`, `TypeSafe Direct`, `Custom Gateway` 프리셋도 유지합니다.
   - `Test` 버튼은 `/v1/models`(공개 엔드포인트인 경우 인증 검증 불가) 대신 실제 `POST /v1/systemone` 1문항 프로브(`testConnection`)를 사용합니다.
4. **X 가상화 타임라인 안전 숨김 + 애니메이션**:
   - X의 가상화 리스트에서 `el.remove()`를 호출하면 React 오류나 스크롤 튐이 발생할 수 있습니다.
   - 반드시 `animateHideX(el, bar)`로 로즈 글로우 펄스 → 축소·높이 접힘 애니메이션 후 `el.style.display = "none"` + 1줄 접힘 바(`XClean · @handle`)로 대체합니다.
5. **3단계 확신도 & 보수적 계정 차단**:
   - `p >= threshold`: 확실한 광고 → 설정된 모드대로 숨김 또는 배지 (**트윗 단위** 적용, 자동 판정만으로 계정 영구 차단 금지).
   - `max(0.45, threshold - 0.20) <= p < threshold`: 애매한 구간 → 숨기지 않고 `광고 애매함` 바 + `[광고 맞음] / [아님]` 버튼 표시.
   - `p < uncertainFloor`: 정상.
   - 계정 영구 차단(`xFlaggedAccounts`)은 사용자가 직접 `광고`, `광고 맞음`, `계정 차단`을 클릭했을 때만 등록합니다.
6. **실시간 Few-shot 피드백 루프**:
   - 사용자가 `광고` / `광고 맞음`을 누르면 `verdict: "ad"`, `광고 아님` / `아님`을 누르면 `verdict: "not_ad"`로 `chrome.storage.local.xFeedbackExamples`(최대 12건)에 저장합니다.
   - 모든 Jev 요청의 `state.user_feedback_examples`로 전달되어 다음 판정에 즉시 반영됩니다.
7. **신고 버튼 위치**:
   - 모든 트윗 하단 액션바(`[role="group"]`)에 미니멀한 `광고` 버튼을 인라인으로 붙여 X 다크/라이트 모드 모두에서 자연스럽게 보이도록 유지합니다.

## 3. 저장소 스키마 (호환성 유지)

- `chrome.storage.sync`: `provider`, `baseUrl`, `model`, `apiKey`, `enabled`, `threshold` (기본 `0.7`), `mode` (`"remove"` | `"highlight"`), `toast`
- `chrome.storage.local`:
  - `totalBlocked`: 누적 차단/표시 건수
  - `xFlaggedAccounts`: `{ [handle]: { p, forceHide } }` (소문자, `@` 제외)
  - `xIgnoredAccounts`: `{ [handle]: true }` (화이트리스트)
  - `xFeedbackExamples`: `[{ verdict: "ad"|"not_ad", author_handle, author_name, text, card_text, external_links }]` (최대 12건)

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
1. `chrome://extensions`에서 **XClean** 새로고침(`↻`) (경로 이동 시 `/Users/jeong-youngsung/Developer/xclean`으로 재로드)
2. `x.com` 탭 새로고침

## 5. 사용자 선호 / 커뮤니케이션 참고

- 한국어로 간결하게 소통합니다.
- 저장소는 `YSoung99/xclean` (`origin`)으로 연결되어 있습니다. 명시적인 요청이 있을 때만 원격 푸시를 실행합니다.
