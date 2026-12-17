# deployments · P01, P02, P03, P04, P12

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/03-studio/index.json을 확인한다.
- 세부 계약은 docs/STUDIO.md, docs/DATA_MODEL.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [agent-team-library](../03-studio/step0.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/library`, `src/domain/access`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

개인 팀은 연결 프로젝트 0개부터 허용한다. 공용 팀 유일성, AI 리더 포함 정원, 단일 단계 그룹, 여러 팀의 에이전트 재사용과 프로젝트·JQL 등 배치 필터를 구현한다.

구현 위치 예시 `src/domain/deployments` · 인터페이스 예시 `deployTeam(teamVersion, scope, overrides)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
동시 요청에서도 두 번째 공용 팀과 16번째 AI를 거부한다. 그룹 중복은 한 번 센다. 두 팀·두 프로젝트 교차 배치에서 버전·대화를 격리하고 해제 시 예약·실행을 중단한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
