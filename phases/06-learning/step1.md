# skill-runtime · P03, P05, P07, P09, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/06-learning/index.json을 확인한다.
- 세부 계약은 docs/STUDIO.md, docs/AGENT_ENGINE.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [skills](../06-learning/step0.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `ui/skills`, `src/domain/runs`, `src/domain/deployments`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

단독·팀·에이전트 실행과 명시 지정 → 워크플로 → 팀 규칙 → 에이전트 선택을 적용한다. 장착, 사용·복제·편집 권한, 버전 고정·구독·회수, JSON·SKILL.md 교환을 제공한다.

구현 위치 예시 `src/domain/skills` · 인터페이스 예시 `executeSkill(version, inputs, rootTaskId)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
배치 추가분 포함 21번째 장착을 거부한다. 가져오기·자동 선택만으로 실행되지 않는다. 구독 회수와 독립 복제를 구분하고 중첩 호출도 단계별 권한과 최초 예산을 지킨다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
