# proactive-reports · P04, P05, P08, P16, P17

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/05-collaboration/index.json을 확인한다.
- 세부 계약은 docs/AGENT_ENGINE.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [meetings](../05-collaboration/step2.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/delegation`, `src/domain/policy`, `src/domain/budget`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Critical·High·Normal·Low·Info별 즉시·리더·묶음·일별·기록 경로와 조건별 관심 이슈, 보류·상위 보고·재알림·백업을 구현한다.

구현 위치 예시 `src/domain/reports` · 인터페이스 예시 `routeReport(event, recipients, clock)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
가짜 시계로 중복·조용한 시간·긴급 예외·리더 부재·예산 소진을 검증한다. 수신권 없는 대상과 미승인 경로로 알리지 않고 반복 이벤트에서 추가 유료 호출이 없다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
