# playground · P01, P02, P03, P04, P05, P09, P16, P17

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/03-studio/index.json을 확인한다.
- 세부 계약은 docs/STUDIO.md, docs/DESIGN_SYSTEM.md, docs/AGENT_ENGINE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [leadership](../03-studio/step2.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/routing`, `src/domain/library`, `src/domain/budget`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Agent / Team Builder에서 템플릿·자연어·빈 양식·복제를 Quick과 Advanced로 연결한다. 구성원·그룹·모델·지침·버전·권한·예상 비용·배치 차이를 시험하고 저장·게시·적용을 분리한다.

구현 위치 예시 `ui/studio` · 인터페이스 예시 `previewDeployment(draft, sample)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
템플릿으로 에이전트 30초·팀 1분 생성 목표를 측정한다. Playground에서 실제 모델 비용은 반영되지만 운영 위임·쓰기·알림·기억 저장은 0건이다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
