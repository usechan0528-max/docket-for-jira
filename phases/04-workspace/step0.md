# private-tasks · P05, P13, P18, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/04-workspace/index.json을 확인한다.
- 세부 계약은 docs/WORKSPACE.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- Track B는 [Safety Center](../02-review/step6.md) 이후 개인 업무를 시작한다. 팀 선택 연동 시 Track C의 [배치](../03-studio/step1.md)를 확인한다. [트랙별 인계 기준](../../docs/TRACKS.md)과 src/contracts.ts를 확인한다.
- 연동할 선행 모듈 후보는 `src/forge/storage`, `src/domain/access`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

개인 업무 CRUD와 반복 회차·수동 기록·타이머·알림을 구현한다. 기본 팀·선택 팀·에이전트·차단을 구별하고 메모와 첨부를 별도 보호한다.

구현 위치 예시 `src/domain/personal` · 인터페이스 예시 `setTaskAccess(taskId, fieldMask, accessVersion)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
기본 팀 미지정 시 AI 접근은 없다. 신규 멤버의 과거 접근을 거절한다. 철회 후 실행·검색·보고·학습·Guardian·캐시와 파생 건수를 차단하고 일반 알림은 유지한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
