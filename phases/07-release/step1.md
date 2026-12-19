# full-regression · P01, P02, P03, P04, P05, P06, P07, P08, P09, P10, P11, P12, P13, P14, P15, P16, P17, P18, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/07-release/index.json을 확인한다.
- 세부 계약은 docs/ACCEPTANCE.md, docs/MVP_PRD.md, docs/PERMISSIONS.md, docs/CODEGEIST.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [ui-verification](../07-release/step0.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `test/integration`, `test/ui`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

P01–P19별 정상·거절·실패 복구와 A01–A37을 시험한다. T01–T08 읽기 전용 재실행과 승인된 쓰기를 분리한다. 실제 두 번째 환경의 설치·계정·성능·비용·삭제·권한 증빙과 PRD 5절 수치를 대조한다.

구현 위치 예시 `test/regression` · 인터페이스 예시 `verifyProduct(buildId, scenarios)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
병렬 실행 중 권한 회수·긴급 정지, 예약 경합·Guardian·변경분 재사용을 재현한다. 누락·무단 노출·실행·중복 쓰기·근거 없는 승인 또는 미검증 필수 항목이 남으면 전체 통과로 표시하지 않는다.

## 검증 절차

[이번 라운드](../../docs/TRACKS.md)의 병합 후 종합 시험을 따른다. 합격한 제품을 고정한 뒤 영상과 심사자 링크는 후속 제출 단계에서 준비한다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
npm run test:integration
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
