# jira-actions · P05, P13, P14, P16

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/04-workspace/index.json, src/contracts.ts와 src/forge, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
행동별 실행 어댑터와 개인 업무의 사용자 직접 Jira 전환을 구현한다. 전환할 필드와 공개 범위를 사용자에게 확인받고 원본에 연결한다.

## 인수 기준
변경량 한도와 정지 상태를 쓰기 직전에 확인한다.
중복 클릭·응답 유실 시 중복 생성과 자동 재발송이 없다. 개인 메모·기억·대화를 제외한다. 승인되지 않은 실제 외부 작업은 수행하지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
