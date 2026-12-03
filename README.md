# 🧹 X Ad Account Blocker (Jev)

웹 **X (`x.com` / `twitter.com`)** 타임라인에서 광고 트윗·제휴/홍보·스팸 계정을 **Jev (System One)** 모델로 실시간 판별해 숨기거나 배지로 표시해 주는 Chrome 확장 프로그램(Manifest V3)입니다.

LLM Gateway(`api.llmgateway.io`), Vercel AI Gateway, Pydantic AI Gateway, TypeSafe Direct 및 커스텀 게이트웨이를 지원합니다.

## 주요 기능

- **X 전용 동작**: `x.com` / `twitter.com`에서만 활성화되어 불필요한 API 호출이 없습니다.
- **LLM Gateway 지원**: 팝업에서 게이트웨이 프리셋·Base URL·모델(`jev-latest`)·API 키를 바로 설정하고 `Test` 버튼으로 연결을 확인할 수 있습니다.
- **3단계 확신도 처리**:
  - `p >= threshold`: 숨김 애니메이션(빨간 글로우 → 축소·접힘) 후 1줄 요약 바로 대체, 또는 빨간 배지 표시
  - `threshold - 0.20 <= p < threshold`: 숨기지 않고 `⚠️ 광고 애매함` 바로 원클릭 피드백 요청
  - `p < threshold - 0.20`: 정상 트윗으로 통과
- **실시간 피드백 학습**:
  - 모든 트윗 하단 액션바의 **`🚩 광고`** 버튼으로 Jev가 놓친 광고를 신고할 수 있습니다.
  - **`광고 아님` / `아님`** 버튼으로 오탐을 즉시 복구하고 정상 계정으로 등록할 수 있습니다.
  - 누적된 피드백(최근 12건)은 매 Jev 요청에 함께 전달되어 판정 정확도를 실시간으로 보정합니다.

## 설치 방법

1. Chrome 주소창에 `chrome://extensions` 입력
2. 우측 상단 **개발자 모드(Developer mode)** 활성화
3. **압축해제된 확장 프로그램을 로드합니다(Load unpacked)** → 이 폴더 선택
4. 툴바 아이콘 클릭 → **Gateway** 선택, **API key** 입력 후 **Test** 클릭
5. `x.com` 새로고침

## 에이전트 작업 안내

자세한 아키텍처와 설계 원칙은 [`AGENTS.md`](./AGENTS.md)를 참고하세요.
