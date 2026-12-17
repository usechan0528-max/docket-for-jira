# my-work · P01, P12, P13

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/04-workspace/index.json을 확인한다.
- 세부 계약은 docs/WORKSPACE.md, docs/WIREFRAMES.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [private-tasks](../04-workspace/step0.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/personal`, `src/domain/requests`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Quick add, List·Board·Calendar·Timeline, Smart List와 마지막 보기를 제공한다. Jira 할당·요청·약속·의존·대기·차단·관심을 병합하고 후보 수락·병합·무시와 My Day 계획 적용을 구현한다.

구현 위치 예시 `ui/tasks` · 인터페이스 예시 `buildTaskView(items, relations, preferences)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
네 보기에서 같은 업무는 한 번만 센다. Today와 My Day, 시간대·반복·기한 충돌, 30/20/15/10/10/10/5 가중치와 수동 정렬을 검증한다. 후보와 제외 프로젝트는 확정 합계에 없다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
