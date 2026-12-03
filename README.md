<p align="center">
  <img src="./icons/icon.svg" width="84" height="84" alt="XClean logo" />
</p>

<h1 align="center">XClean</h1>

<p align="center">
  웹 <strong>X (<code>x.com</code> / <code>twitter.com</code>)</strong> 타임라인의 광고 트윗 · 제휴 스팸 · 홍보 계정을<br />
  <strong>Jev (System One)</strong> AI로 실시간 감지해 정리하는 Chrome 확장 프로그램 (Manifest V3)
</p>

---

## 주요 기능

- **X 전용 동작**: `x.com` / `twitter.com`에서만 활성화되어 불필요한 API 호출이 없습니다.
- **X-네이티브 다크 미니멀 UI**:
  - X 다크 테마(`#000000` / `#16181c` / `#1d9bf0`)와 자연스럽게 어우러지는 팝업 & 타임라인 인라인 바
  - 다크/라이트 모드 자동 감지 및 안전한 Trusted Types DOM 렌더링
- **LLM Gateway 지원**:
  - 팝업에서 게이트웨이 프리셋·Base URL·모델(`jev-latest`)·API 키를 바로 설정하고 `Test` 버튼으로 연결을 검증할 수 있습니다.
- **3단계 확신도 처리**:
  - `p >= threshold`: 숨김 애니메이션(로즈 글로우 → 축소·접힘) 후 1줄 `XClean` 요약 바로 대체, 또는 배지 표시
  - `max(0.45, threshold - 0.20) <= p < threshold`: 숨기지 않고 `광고 애매함` 바로 원클릭 피드백 요청
  - 그 외: 정상 트윗으로 통과
- **실시간 Few-shot 피드백 학습**:
  - 모든 트윗 하단 액션바의 **`광고`** 버튼으로 Jev가 놓친 광고를 신고하고 계정을 차단할 수 있습니다.
  - **`광고 아님` / `아님`** 버튼으로 오탐을 즉시 복구하고 정상 계정으로 저장합니다.
  - 최근 피드백 12건은 매 Jev 요청의 `state.user_feedback_examples`로 전달되어 판정 정확도를 즉시 보정합니다.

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

빌드 단계 없는 순수 ES Module Chrome 확장 프로그램입니다.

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
