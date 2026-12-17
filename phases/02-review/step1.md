# project-runtime · P02, P14, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/02-review/index.json을 확인한다.
- 세부 계약은 docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/API_SPEC.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [request-engine](../02-review/step0.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/forge/storage`, `src/forge/evidence`, `src/domain/requests`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

전수 탐색과 이벤트·예약 대조를 같은 처리 경로에 연결한다. 초기 5분 주기 후보, Automatic·Manual·Pause·Analyze now, 삭제·이동·지침 변경을 처리한다. Realtime은 안전한 갱신 신호만 보내고 폴링으로 복구한다.

구현 위치 예시 `src/forge/project` · 인터페이스 예시 `reconcileProject(projectId, cursor, generation)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
A19·A22·A27–A31·A37에서 25건 이상과 과거 완료 건, 누락·역순·중복 사건을 대조한다. 판정과 활동은 함께 한 번만 확정되고 중지 중에도 접근 회수가 적용된다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
