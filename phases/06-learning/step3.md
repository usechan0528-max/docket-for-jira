# memory · P05, P10, P11, P13, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/06-learning/index.json을 확인한다.
- 세부 계약은 docs/KNOWLEDGE_MEMORY.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [knowledge](../06-learning/step2.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/knowledge`, `src/domain/personal`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Working·Conversation·Long-term을 분리한다. 직접 지시와 제안의 매회 승인, 프로젝트 한정·에이전트 공통, 기간·버전·충돌·비활성·삭제, Memory Manager와 기억 없이 재실행을 구현한다.

구현 위치 예시 `src/domain/memory` · 인터페이스 예시 `decideMemory(proposalId, scope, expiry)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
30일 3회·하루 1회·거절 후 30일을 가짜 시계로 확인한다. 공통 기억에 식별자를 남기지 않고 개인·공용 전송을 차단한다. 만료·삭제 후 색인과 파생 결과를 제거한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
