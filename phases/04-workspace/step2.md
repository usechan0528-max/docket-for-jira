# action-policy · P04, P05, P07, P16

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/04-workspace/index.json을 확인한다.
- 세부 계약은 docs/PERMISSIONS.md, docs/API_SPEC.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [my-work](../04-workspace/step1.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/access`, `src/domain/routing`, `src/domain/safety`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

직무별 5종 프리셋과 WHEN/WHO/WHERE/IF/THEN 규칙, 자동화 미리보기, 지침 충돌 4모드와 예외 범위·만료를 구현한다.

구현 위치 예시 `src/domain/policy` · 인터페이스 예시 `evaluatePolicy(actor, target, action, rules)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
Disabled 우선과 승인 요건 누적, 1회 예외 재사용 거절, Strict 차단을 검증한다. AI 삭제·권한 변경·대리 승인과 상한 우회는 항상 거절한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
