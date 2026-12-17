# first-integration · P01, P02, P03, P04, P05, P06, P07, P08, P10, P12, P13, P14, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/02-review/index.json을 확인한다.
- 세부 계약은 docs/MVP_PRD.md, docs/ACCEPTANCE.md, docs/CODEGEIST.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [release-team](../02-review/step3.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `ui/release-team`, `src/forge/project`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

M01–M10 읽기 전용 빌드를 고정한다. Guardian Off에서 한 사이트·한 프로젝트씩 두 번째 환경에도 영문 안내로 설치한다. 새 이슈 키와 여섯 단계 입력으로 전역·프로젝트·패널을 잇는다.

구현 위치 예시 `test/integration` · 인터페이스 예시 `verifyReleaseReview(fixture)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
T01–T08 각각의 실사이트·모의 결과를 구분한다. 지침 변경·철회·접근 회수·프롬프트 주입·낡은 복사를 대조하고 Jira 쓰기 0건을 확인한다. 미실시 항목은 통과로 기록하지 않는다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
