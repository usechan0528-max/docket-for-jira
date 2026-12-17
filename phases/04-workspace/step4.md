# jira-actions · P05, P13, P14, P16, P17

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/04-workspace/index.json을 확인한다.
- 세부 계약은 docs/PERMISSIONS.md, docs/FUNCTIONAL_SPEC.md, docs/ACCEPTANCE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [approval-inbox](../04-workspace/step3.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/policy`, `ui/approvals`, `src/forge/evidence`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

댓글·생성·담당자·우선순위·기한·상태 변경 어댑터에 asUser, 최신 원문·권한·승인·확인·초안 해시, 중지·변경량 한도, 단일 선점을 적용한다.

구현 위치 예시 `src/forge/actions` · 인터페이스 예시 `confirmAction(actionId, payloadHash, userContext)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
A09·A10·A16·A17·A20과 동시 클릭·응답 유실을 가짜 Jira로 시험한다. 결과 불명은 대조만 하고 asApp 대체·자동 재발송·미승인 외부 변경은 0건이다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
