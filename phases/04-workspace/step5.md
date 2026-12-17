# jira-conversion · P05, P12, P13, P16

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/04-workspace/index.json을 확인한다.
- 세부 계약은 docs/WORKSPACE.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [jira-actions](../04-workspace/step4.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/personal`, `ui/tasks`, `src/forge/actions`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

사용자 직접 시작 → 프로젝트·유형 → 필수 필드 매핑 → 공개 범위·원본 차이 → 확인 → 기존 생성 어댑터 → 양쪽 연결을 구현한다.

구현 위치 예시 `ui/conversion` · 인터페이스 예시 `previewConversion(taskId, selectedFields)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
메모·첨부·대화·기억 자동 포함을 막는다. 실패 시 원본·초안을 보존하고 응답 유실 후 기존 생성 건을 찾아 중복 생성·집계 없이 연결한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
