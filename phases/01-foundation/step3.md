# access-boundaries · P01, P02, P05, P13

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/01-foundation/index.json을 확인한다.
- 세부 계약은 docs/API_SPEC.md, docs/PERMISSIONS.md, docs/DATA_MODEL.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [storage-contracts](../01-foundation/step2.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/forge/storage`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Bridge Resolver의 입력·출력 스키마와 오류 계약을 적용한다. 설치·호출자는 서버에서 결정하고 원문 ACL, 팀, 배치, 개인 동의와 필드 범위의 교집합으로 판단한다.

구현 위치 예시 `src/domain/access` · 인터페이스 예시 `authorize(subject, action, resource, context)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
위조한 소유자·관리자·리더 권한, 개인 팀 간 및 공용 팀으로의 자동 위임을 거절한다. 접근 불명과 미존재를 구분해 노출하지 않고 권한 필터 뒤 건수와 페이지를 계산한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
