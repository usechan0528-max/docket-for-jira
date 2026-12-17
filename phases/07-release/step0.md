# ui-verification · P01, P02, P03, P05, P06, P07, P12, P14, P15, P16

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/07-release/index.json을 확인한다.
- 세부 계약은 docs/UI_GUIDE.md, docs/DESIGN_SYSTEM.md, docs/WIREFRAMES.md, docs/MVP_PRD.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [workspace-overview](../06-learning/step6.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `ui/overview`, `ui/components`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

실사이트와 Playwright에서 네 진입점 및 읽기 전용 대체 경로, 테마·밀도·영문 UI·원문 보존, 키보드·스크린 리더·모션 감소·차트 표·로딩·오류·결과 불명을 점검한다.

구현 위치 예시 `test/ui` · 인터페이스 예시 `verifySurfaces(viewport, role, theme)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
1200·960·768·480px 전후와 좁은 패널에서 긴 문구·초점·조작을 확인한다. T09는 첫 사용자 5명 중 4명이 30초 안에 미승인 항목과 응답자를 찾는 목표로 별도 측정하고 미실시·미달도 기록한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
