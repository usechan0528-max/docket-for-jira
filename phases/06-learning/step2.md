# knowledge · P05, P10, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/06-learning/index.json을 확인한다.
- 세부 계약은 docs/KNOWLEDGE_MEMORY.md, docs/API_SPEC.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [skill-runtime](../06-learning/step1.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/facts`, `src/domain/access`, `src/forge/storage`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

지침과 Library에서 Jira·Confluence·PDF·DOCX·Markdown·TXT·Excel·CSV·직접 작성·승인 결정을 연결한다. Live·Pinned, 위치별 분할, ACL 선필터·JQL·키워드·선택적 재정렬을 구현한다.

구현 위치 예시 `src/domain/knowledge` · 인터페이스 예시 `retrieveChunks(scope, query, sourceVersion)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
원문 위치와 사실·추론·권고·미확인을 구분한다. 파싱 실패·출처 충돌·삽입 명령을 안전하게 처리하고 철회된 고정 버전도 인용·검색·건수에서 제외한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
