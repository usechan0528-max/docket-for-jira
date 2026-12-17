# meetings · P04, P05, P06, P07, P16, P17

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/05-collaboration/index.json을 확인한다.
- 세부 계약은 docs/AGENT_ENGINE.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [delegation](../05-collaboration/step1.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/delegation`, `ui/approvals`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

9개 안건 유형과 독립·구조화·진행자 주도 방식을 제공한다. 무인 진행 중 정지·질문·자료 추가·반론·안건과 참여자 변경, 회의록과 실행 항목 승인을 연결한다.

구현 위치 예시 `src/domain/meetings` · 인터페이스 예시 `advanceMeeting(meetingId, intervention)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
기본 자동 참여자 3명·2라운드에서 독립 의견 후 상호 검토한다. 참여자 변경 시 공개 범위를 재검사하고 DM 노출 없이 합의·이견·미결·담당자·기한을 구분한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
