# release-team · P01, P03, P04, P06, P07, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/02-review/index.json을 확인한다.
- 세부 계약은 docs/MVP_PRD.md, docs/AGENT_ENGINE.md, docs/STUDIO.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [project-surfaces](../02-review/step2.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/runs`, `src/domain/requests`, `ui/project`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

기존 실행 엔진 위에 개인 Release Review Team, 팀방, 이름·보고 방식 저장, PM → QA → PM 검토와 원문 이동을 연결한다. 이 프리셋은 정식 팀 템플릿과 구분한다.

구현 위치 예시 `ui/release-team` · 인터페이스 예시 `startReleaseReview(issueRef, teamVersion)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
T02·T03에서 계정 격리·재접속·중복 지시·QA 중단과 재시도를 확인한다. Guardian 없이 최초 예산과 공통 근거를 재사용하고 PM은 빠진 결과를 꾸며내지 않는다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
