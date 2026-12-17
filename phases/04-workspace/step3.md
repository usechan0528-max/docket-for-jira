# approval-inbox · P05, P07, P11

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/04-workspace/index.json을 확인한다.
- 세부 계약은 docs/PERMISSIONS.md, docs/API_SPEC.md, docs/WIREFRAMES.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [action-policy](../04-workspace/step2.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/policy`, `src/forge/storage`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Approval Inbox·업무·대화가 공유할 요청과 전후 차이, 단일·전원·누구나 한 명·순차 승인, 반려·수정·취소·만료를 구현한다.

구현 위치 예시 `ui/approvals` · 인터페이스 예시 `decideApproval(requestId, decision, expectedVersion)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
24시간·12시간·4시간·7일 경계와 승인자 교체·버전 변경 시 무효화를 확인한다. 일괄 승인은 같은 프로젝트 저위험 라벨에 한정하고 항목별로 재검사한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
