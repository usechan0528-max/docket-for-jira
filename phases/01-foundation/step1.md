# design-foundation · P01, P02, P06, P12, P14

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/01-foundation/index.json을 확인한다.
- 세부 계약은 docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md, docs/WIREFRAMES.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [forge-surfaces](../01-foundation/step0.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `ui/shell`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

ADS 토큰·아이콘·Jira 테마·AI 배지와 공통 목록, 상태, 상세 패널, 확인창, 오류·빈 상태를 구성한다. 개인·공용 표시와 내부 탐색, Query 캐시 초기화 경계를 정의한다.

구현 위치 예시 `ui/components` · 인터페이스 예시 `WorkspaceShell(props)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
Jira 탐색 중복 없이 테마·밀도·키보드 초점 복귀를 검증한다. 계정 또는 영역 변경 직후 이전 상세와 건수가 사라진다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
