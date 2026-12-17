# request-engine · P12, P14, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/02-review/index.json을 확인한다.
- 세부 계약은 docs/FUNCTIONAL_SPEC.md, docs/ACCEPTANCE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- Track B는 합성 입력으로 판정 테스트를 즉시 시작한다. 실제 연동 전 Track A의 [run-engine](../01-foundation/step8.md) 검증 결과를 확인한다. [트랙별 인계 기준](../../docs/TRACKS.md)과 src/contracts.ts를 확인한다.
- 연동할 선행 모듈 후보는 `src/forge/evidence`, `src/domain/facts`, `src/domain/runs`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

승인·전달·답변·조치·약속·검토와 Single/Any/All/Role/Unknown을 대조한다. 애매한 후보만 모델에 보내고 계정·순서·대상 버전·인용을 검증한다. Jira 상태, 회신, 이행, 업무 결과를 분리한다.

구현 위치 예시 `src/domain/requests` · 인터페이스 예시 `evaluateRequest(facts, policy, evidence)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
A01–A05·A11–A15와 T04를 새 문구로 재현한다. QA 실패 통보는 답변 이행·품질 실패이며 승인으로 집계하지 않는다. 역할별 비용과 철회·재승인 근거를 확인한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
