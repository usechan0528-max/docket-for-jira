# jira-evidence · P02, P05, P14, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/01-foundation/index.json을 확인한다.
- 세부 계약은 docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ACCEPTANCE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [access-boundaries](../01-foundation/step3.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/access`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Jira REST v3에서 설명·댓글·변경분의 작성자·시각·공개 범위·버전·원문 위치를 수집한다. 공유 입력과 지문 생성 전 제한 댓글을 제거한다.

구현 위치 예시 `src/forge/evidence` · 인터페이스 예시 `collectEvidence(scope, issueId, cursor)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
A07·A08·A30·A36에서 페이지 실패·이동·회수·위조 ID를 검증한다. 제한 댓글만 추가되면 모델 입력과 사용자에게 보이는 변화가 없다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
