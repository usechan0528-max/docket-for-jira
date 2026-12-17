# storage-contracts · P01, P02, P05, P14, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/01-foundation/index.json을 확인한다.
- 세부 계약은 docs/DATA_MODEL.md, docs/API_SPEC.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [design-foundation](../01-foundation/step1.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.

## 작업

Forge SQL의 설치·소유자·프로젝트 키, 버전 조건부 변경과 멱등 키, KVS 표시 설정, 파일 참조를 정의한다. 결정·활동의 단일 확정 및 여러 잔액의 원자적 예약을 시험한다. 필요 시 Custom Entity Store를 검증해 불변 조건별 원본 하나를 정한다.

구현 위치 예시 `src/forge/storage` · 인터페이스 예시 `commitRevision(scope, expectedVersion, change)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
동시 갱신 중 하나만 확정되고 부분 실패로 판정과 활동이 갈리지 않는다. 실제 저장소의 원자성이 불명확한 변경은 보류하고 재설치 시 다른 설치 데이터 노출을 막는다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
