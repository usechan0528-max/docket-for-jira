# forge-surfaces · P01, P02, P05, P14

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/01-foundation/index.json을 확인한다.
- 세부 계약은 docs/DESIGN_SYSTEM.md, docs/MVP_PRD.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- manifest.yml과 package.json의 실제 환경을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.

## 작업

manifest.yml과 React·Vite Custom UI에서 Global Page, Project Page, Project Settings Page, Issue Panel의 네 진입점을 연결한다. 첫 시험은 전역·프로젝트·이슈 3곳에서 진행하고 프로젝트의 관리자 설정 링크는 같은 설정 화면을 연다. Forge 등록·설치와 모델 자격 확인 절차를 준비하되 유료 호출은 보류한다.

구현 위치 예시 `ui/shell` · 인터페이스 예시 `resolveSurface(context)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
네 진입점에서 설치·계정·프로젝트·이슈를 구별한다. 미설정 시 데이터 노출과 비관리자의 설정 변경을 차단하고 패널 버튼이 없는 계정의 프로젝트 상세 대체 경로를 검증한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
