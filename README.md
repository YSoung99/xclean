<p align="center">
  <img src="./icons/icon.svg" width="84" height="84" alt="XClean logo" />
</p>

<h1 align="center">XClean</h1>

<p align="center">
  웹 <strong>X (<code>x.com</code> / <code>twitter.com</code>)</strong> 타임라인의 광고 트윗 · 제휴 스팸 · 홍보 계정을<br />
  <strong>0ms 로컬 필터 + Jev (System One) AI</strong>로 실시간 감지해 정리하는 초경량 Chrome 확장 프로그램 (Manifest V3)
</p>

---

## 주요 기능

- **메인 피드 트윗 전용 초경량 구조**: 빌드 단계 없는 순수 ES Module JavaScript로 `x.com` / `twitter.com`의 **메인 피드 트윗**(`[data-testid="primaryColumn"] article[data-testid="tweet"]`)만 검사하며, 사이드바의 **팔로우 추천**·트렌드·사용자 목록(`UserCell`)은 건드리지 않습니다.
- **SPA 배지 초기화 & 429 요청 제한 방지 브레이크**: 탭/화면 전환 시 배지를 자동 초기화하고 언마운트된 고아 바를 정리하며, 짧은 시간 내 대량 숨김이 발생하면 잠시 대기해 X 검색 무한 로딩(429)을 방지합니다.
- **계정 화이트리스트 · 차단 계정 · 키워드 관리**:
  - **화이트리스트 (허용 계정)**: 허용한 계정은 로컬 필터·AI 판별 대상에서 최우선 제외되며 `광고` 신고 버튼도 숨겨집니다. X 프로필 페이지에서 팝업을 열면 `+ @handle 허용` 원클릭 추가 버튼이 표시됩니다.
  - **차단 계정 & 커스텀 키워드/도메인**: 팝업에서 `@handle`이나 스팸 키워드·도메인을 직접 추가/삭제하면 `x.com` 탭에 즉시 실시간 반영됩니다.
- **로컬 0ms 1차 즉시 필터 & 중복 호출 방지 캐시**:
  - 공식 `Ad` / `Promoted` / `광고` / `프로모션` 라벨, 기본 제휴 링크(`coupa.ng`, `amzn.to`, `s.click.aliexpress.com` 등), 커스텀 키워드는 AI API 호출 없이 0ms 즉시 차단해 API 비용과 지연을 절약합니다.
  - 스크롤 시 X 가상화 DOM 재사용으로 인해 이미 판정한 트윗을 다시 호출하거나 통계를 중복 집계하지 않도록 판정 캐시(최대 500건 LRU)를 유지합니다.
- **투명한 차단 사유 & 실시간 피드백 학습**:
  - **이미 차단된 계정(`차단 계정`)** 은 별도 바나 배지를 전혀 띄우지 않고 타임라인에서 완전히 숨깁니다(차단 해제는 팝업의 **차단 계정** 목록에서 가능).
  - **광고 의심 글**만 접힘 바에 `공식 Ad`, `제휴 링크`, `키워드`, `AI 92%` 사유 배지와 원본 미니 프리뷰를 표시합니다.
  - **AI 학습 피드백** 카드에서 최근 학습된 `광고` / `정상` 예시(최대 12건)를 개별 조회·삭제할 수 있습니다. (`피드백 초기화`는 허용/차단/키워드 목록을 유지한 채 학습 피드백만 비웁니다.)
- **빠르고 가벼운 스캔 & 적은 API 비용**:
  - X의 잦은 DOM 변경(카운터·영상·툴팁)은 120ms 단위로 묶어 한 번만 스캔하고, `innerText` 대신 `textContent`를 써서 스크롤 중 레이아웃 재계산을 일으키지 않습니다.
  - AI 판별은 화면 근처 트윗만 보내고, 멀리 있는 트윗은 스크롤로 가까워질 때 판별합니다. 판별 프롬프트를 압축해 30건 배치 요청 크기를 약 40% 줄였습니다.
  - AI 판정은 브라우저 세션 동안 `chrome.storage.session`에 보관해 새로고침해도 같은 트윗을 다시 호출하지 않으며, 게이트웨이가 15초 안에 응답하지 않으면 요청을 끊고 다음 배치를 이어갑니다.
- **3단계 확신도 · 숨김 글 원본 미니 프리뷰 · 일시 중지 즉시 복원**:
  - `p >= threshold`: 숨김 애니메이션(로즈 글로우 → 축소·접힘) 후 1줄 요약 바 + **원본 이미지 썸네일(호버 시 확대) & 2줄 본문 미리보기**를 함께 표시해 일반인 글 오탐 여부를 바로 확인하고 클릭 시 즉시 펼칠 수 있습니다. (팝업 **숨김 프리뷰** 토글로 ON/OFF 가능)
  - `max(0.45, threshold - 0.20) <= p < threshold`: `광고 애매함` 바로 원클릭 피드백 요청
  - 헤더 스위치를 **OFF**로 끄면 페이지 새로고침 없이 숨겨진 트윗과 버튼이 즉시 원상 복구됩니다.
- **JSON 백업 & 복원**: API 키를 제외한 허용/차단 계정, 키워드, 피드백, 필터 설정을 JSON으로 내보내거나 인라인 붙여넣기로 병합 복원할 수 있습니다.

## 지원 게이트웨이

| 프리셋 | 기본 Base URL | 기본 모델 |
| --- | --- | --- |
| LLM Gateway | `https://api.llmgateway.io` | `jev-latest` |
| Vercel AI Gateway | `https://ai-gateway.vercel.sh/typesafe` | `jev-latest` |
| Pydantic AI Gateway | `https://gateway-us.pydantic.dev/proxy/typesafe` | `jev-latest` |
| TypeSafe Direct | `https://api.typesafe.ai` | `jev-latest` |
| Custom Gateway | 사용자 지정 | `jev-latest` |

## 설치 방법

```bash
git clone https://github.com/YSoung99/xclean.git
```

1. Chrome 주소창에 `chrome://extensions` 입력
2. 우측 상단 **개발자 모드(Developer mode)** 활성화
3. **압축해제된 확장 프로그램을 로드합니다(Load unpacked)** → 클론한 `xclean` 폴더 선택
4. 툴바의 **XClean** 아이콘 클릭 → **게이트웨이 & API**에서 Gateway 선택 및 API 키 입력 → **Test** 클릭
5. `x.com` 새로고침

## 개발 & 검증

```bash
# JSON 및 JS 문법 검증
python3 -m json.tool manifest.json > /dev/null
python3 -m json.tool package.json > /dev/null
node --check src/typesafe.js src/background.js src/content.js src/popup.js test/live-check.mjs test/relay.mjs

# macOS AppKit 기반 아이콘 재생성 (16/32/48/128px)
npm run icons

# 실시간 API 판별 체크 (X 후보 데이터)
TYPESAFE_API_KEY=your_key npm run live-check
```

자세한 아키텍처와 에이전트 작업 규칙은 [`AGENTS.md`](./AGENTS.md)를 참고하세요.

## 라이선스 및 출처

- MIT License ([`LICENSE`](./LICENSE))
- [`realzachi/typesafe-adblock`](https://github.com/realzachi/typesafe-adblock)에서 포크/커스터마이징하여 X 전용 브랜드 **XClean**으로 재설계했습니다.
