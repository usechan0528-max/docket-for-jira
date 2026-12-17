# shared-analysis · P14, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/01-foundation/index.json을 확인한다.
- 세부 계약은 docs/DATA_MODEL.md, docs/TEAM_AGENT.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [usage-budget](../01-foundation/step6.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/forge/evidence`, `src/domain/access`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

영역·유효 권한·원문 버전별 공통 사실과 직무·지침·규칙·모델별 추론 캐시를 분리한다. 변경·기한 도래·철회에 영향받은 참조만 무효화한다.

구현 위치 예시 `src/domain/facts` · 인터페이스 예시 `selectChanges(scope, versions, roles)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
같은 권한의 5개 역할과 규칙으로 판정할 이슈 1,000건에서 이슈별 전처리 1회, 모델 호출 0회다. 한 건 수정 시 한 건만 재처리하고 권한 회수 시 파생 결과도 숨긴다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
