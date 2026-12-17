# usage-budget · P16, P17

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/01-foundation/index.json을 확인한다.
- 세부 계약은 docs/DATA_MODEL.md, docs/AGENT_ENGINE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [safety-engine](../01-foundation/step5.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/forge/storage`, `src/domain/safety`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

설치부터 최초 업무 및 Guardian까지 호출 횟수와 금액을 함께 예약한다. 최대 입력·출력 기준 상한, 기간별 정산·차액 반환·미확정 보류와 대조를 구현한다.

구현 위치 예시 `src/domain/budget` · 인터페이스 예시 `reserveCall(rootTaskId, callId, limits)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
잔액 한 건분에 동시 요청 둘 중 하나만 성공한다. 중복 정산·단가 누락·응답 유실·기간 경계·70/90/100%와 소진 후 긴급 정지를 검증한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
