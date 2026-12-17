# guardian · P16, P17, P18

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/02-review/index.json을 확인한다.
- 세부 계약은 docs/AGENT_ENGINE.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [first-integration](../02-review/step4.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/safety`, `src/domain/budget`, `src/domain/runs`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

첫 통합 입력에 Off, Observe, Alert, Intervene, Protect를 비교한다. 모호한 사건만 별도 한도에서 검토하고 중지·격리는 Safety Engine만 집행한다.

구현 위치 예시 `src/domain/guardian` · 인터페이스 예시 `reviewIncident(eventVersion, policy)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
정상·명백한 위반·자체 이벤트 호출은 0회, 동일 사건 자동 검토는 최대 1회다. 반복 장애는 Guardian만 격리하며 예산 부족 시 기본 차단과 수동 검토를 유지한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
