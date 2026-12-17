# leadership · P03, P04, P05, P07

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/03-studio/index.json을 확인한다.
- 세부 계약은 docs/STUDIO.md, docs/AGENT_ENGINE.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [deployments](../03-studio/step1.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/deployments`, `src/domain/runs`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

사용자·AI·무리더, Manager 기본과 리더 5종 프리셋, Advisor·Reviewer, A–D 자율성 및 수명주기와 실행 상태를 구현한다. 지명 → 사용자 규칙 → 리더 → 적격 직무 → 질문 순으로 배정한다.

구현 위치 예시 `src/domain/routing` · 인터페이스 예시 `routeTask(task, eligibleMembers)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
사용자 리더에게 직접 보고하고 무리더 충돌은 사용자에게 돌린다. 비활성·교체·부적격 상황에서 승인 승계나 무단 백업 위임이 없다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
