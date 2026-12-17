# submission · P02, P14

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/07-release/index.json을 확인한다.
- 세부 계약은 docs/CODEGEIST.md, docs/MVP_PRD.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [rovo](../07-release/step2.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `test/regression`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

검증 빌드와 설치 링크·App ID·권한별 영문 안내·실제 예제·오류 복구·프로젝트 문서 영문화·AI 도구와 기존 자산 공개·새 기여·영상·제출 폼을 대조한다.

README.md와 docs/CODEGEIST.md 기준으로 제출 증빙을 정리한다. Rovo 미채택 시 본선 빌드와 결정 기록만 확인한다.

## 인수 기준
두 번째 환경에서 심사자 권한으로 재현한 기능만 소개한다. 미검증·비활성 기능과 미채택 보너스는 제외한다. 외부 제출은 별도 승인을 받는다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
