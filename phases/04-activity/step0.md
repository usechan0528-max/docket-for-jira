# activity-history

AGENTS.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md의 Agent Activity, docs/ACCEPTANCE.md의 A21–A25, docs/ARCHITECTURE.md를 읽는다.

공유 요청과 검토자 권한 계약을 먼저 확인한다. 개인 결과를 공유 이력으로 전환하지 않는다. 판정 변경과 동일한 버전으로 활동을 저장하고 가시성 검증, 중복 방지, 필터, 안정적인 페이지 조회를 구현한다.

가짜 저장소와 Jira를 사용해 A21–A25의 저장·조회 조건부터 테스트한다. npm run check를 실행하고 미검증 범위를 기록한다.
