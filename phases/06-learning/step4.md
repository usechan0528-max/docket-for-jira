# work-insights · P05, P12, P13, P15

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/06-learning/index.json을 확인한다.
- 세부 계약은 docs/WORKSPACE.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [memory](../06-learning/step3.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `ui/tasks`, `src/domain/personal`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

동의한 업무만 최근 30일과 직전 기간으로 비교한다. 계획 외 유입·이월·최초 및 현재 기한·대기 중앙값·기록 및 경과 시간·열지도·의존 병목·AI 지원 효과를 산출한다.

구현 위치 예시 `src/domain/insights` · 인터페이스 예시 `computeInsights(consentVersion, period, samples)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
겹치는 시간은 한 번만 세고 미응답과 미이행을 구분한다. 표본 부족 시 절감 추정과 순위를 출력하지 않는다. 동의 전·철회 후 및 타인에게는 결과가 없다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
