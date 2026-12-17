# rovo · P05, P14, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/07-release/index.json을 확인한다.
- 세부 계약은 docs/MVP_PRD.md, docs/CODEGEIST.md, docs/ACCEPTANCE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [full-regression](../07-release/step1.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `test/regression`, `src/domain/requests`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

전체 회귀 후 Best Agents 채택 여부를 먼저 판단한다. 미채택이면 연동·외부 호출 없이 결정 사유만 기록하고 제출 준비로 이동한다. 채택하면 실제 Rovo 읽기 어댑터에 동일한 권한·실행 통제·공통 분석을 적용한다.

구현 위치 예시 `src/forge/rovo` · 인터페이스 예시 `queryPendingApprovals(scope, viewer)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
채택 시 B01·T10·A38을 두 계정으로 시연하고 미측정 비용을 분리한다. 빌드 변경 후 전체 회귀를 재실행한다. 미실시·실패는 특별상 검증 통과로 표시하지 않고 본선용 검증 빌드를 유지한다.

## 검증 절차

미채택 시 기존 회귀 빌드를 변경하지 않고 결정만 기록한다. 채택 시 아래 절차를 적용한다.
먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
