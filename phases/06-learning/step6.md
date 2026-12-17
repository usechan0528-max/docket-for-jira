# workspace-overview · P01, P02, P05, P06, P07, P08, P09, P10, P11, P12, P13, P14, P15

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/06-learning/index.json을 확인한다.
- 세부 계약은 docs/WIREFRAMES.md, docs/DESIGN_SYSTEM.md, docs/WORKSPACE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [work-coach](../06-learning/step5.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/skills`, `src/domain/memory`, `ui/coach`, `ui/project`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

개인 Overview의 My Day·팀 상태·대기·승인·위험 위젯과 공용 팀의 분석 범위·Risks·Reports·Activity를 분리한다. Studio·Messenger·업무·기억·승인·코칭으로 이동하는 실제 경로를 완성한다.

구현 위치 예시 `ui/overview` · 인터페이스 예시 `buildOverview(viewer, scope, widgets)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
위젯 표시·순서·밀도가 계정별로 유지된다. 명령 13종과 상세 링크가 같은 업무·승인·근거를 열고 접근 회수 시 열린 화면과 집계에서 파생 자료가 사라진다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
