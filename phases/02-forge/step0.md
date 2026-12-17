# app-shell

AGENTS.md, docs/PRD.md, docs/FUNCTIONAL_SPEC.md, docs/ACCEPTANCE.md §3의 단계별 인수 기준, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, src/contracts.ts 및 현재 단계의 index.json을 읽는다.

Forge manifest와 두 Custom UI 진입점, 최소 권한과 빌드 스크립트를 구성한다. 실제 앱 ID 없이 임의 ID를 제출하지 않는다.

먼저 실패하는 회귀 테스트를 작성한다. 네트워크와 모델을 가짜 구현으로 대체한다. npm run check를 통과하고 새 테스트와 미검증 사항을 단계 요약에 기록한다. 실제 계정이 필요한 작업은 별도 명시한다.
