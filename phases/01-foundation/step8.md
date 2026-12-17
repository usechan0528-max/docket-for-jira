# run-engine · P04, P07, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/01-foundation/index.json을 확인한다.
- 세부 계약은 docs/AGENT_ENGINE.md, docs/API_SPEC.md, docs/DATA_MODEL.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [shared-analysis](../01-foundation/step7.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/safety`, `src/domain/budget`, `src/domain/facts`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

TypeScript 상태 기계와 Async Events 소비자를 연결한다. Task → Run → AgentRun → SkillRun → Call을 추적하고 체크포인트·대기·부분 실패·재개를 저장한다. Forge LLMs 출력은 검증된 제안으로만 사용한다. Auto 및 지원 모델별 대체 정책을 적용한다.

구현 위치 예시 `src/domain/runs` · 인터페이스 예시 `advanceRun(runId, event, expectedVersion)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
깊이 3·하위 업무 8·AgentRun 10·모델 호출 12·동시 호출 2의 기본 경계를 시험한다. 일시 장애만 최대 2회 재시도하고 중복 이벤트·중지·권한 철회·무효 출력은 부작용 없이 종료한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
