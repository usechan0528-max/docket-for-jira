# leadership · P04, P05

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/03-studio/index.json, src/contracts.ts와 src/domain, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
본인 리더·AI 리더·무리더 운영, 리더 권한 프리셋과 개별 권한 및 재위임 한계를 구현한다.

## 인수 기준
사용자 리더에게 보고가 직접 전달된다. 리더를 바꿔도 기존 승인과 권한이 확대되지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
