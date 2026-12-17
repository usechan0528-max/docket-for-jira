# work-coach · P05, P08, P11, P15

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/06-learning/index.json을 확인한다.
- 세부 계약은 docs/WORKSPACE.md, docs/AGENT_ENGINE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [work-insights](../06-learning/step4.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/insights`, `src/domain/reports`, `src/domain/memory`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

기본 또는 선택 에이전트와 5개 모드, 목표·기준값·확인일·거절·보류, 일간·주간·월간 개인 Messenger 보고와 PDF·Markdown·CSV 선택 내보내기를 구현한다.

구현 위치 예시 `ui/coach` · 인터페이스 예시 `planCoaching(consent, baseline, goals)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
Balanced 기본 주 3회 이내와 방해 금지를 확인한다. 수락만으로 일정·기억·권한이 바뀌지 않는다. 관리자 자동 공유 없이 선택 수신권을 확인하고 철회 시 예약도 중단한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
