# project-surfaces · P02, P05, P08, P10, P12, P14

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/02-review/index.json을 확인한다.
- 세부 계약은 docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/WIREFRAMES.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [project-runtime](../02-review/step1.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `ui/components`, `src/domain/access`, `src/forge/project`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Waiting On, Completion Check, Agent Activity, Agent Settings를 연결한다. QA 링크 지침 미리보기·배포·복원, 신고·검토자 정정·개인 숨김을 분리한다. 관리자의 자유 서술 지침과 분석 범위·한도 설정도 버전별로 검증한다. 후속 초안은 요청자만 최신성 확인 후 복사한다.

구현 위치 예시 `ui/project` · 인터페이스 예시 `ProjectReview(props)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
A06·A16·A18·A20–A26·A32–A35에서 역할별 수치와 근거를 대조한다. 미리보기 쓰기와 Jira 변경 호출은 0건이다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
