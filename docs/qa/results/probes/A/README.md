# Track A 보조 검사

4차 A 워크트리 루트에서 의존성 설치와 빌드를 마친 뒤 Chrome과 Node SQLite를 사용할 수 있는 상태로 실행한다.

```powershell
node ../../round-4-qa/JIRA/docs/qa/results/probes/A/probe.mjs
```

기존 테스트를 읽어 임시 test/qa-a-* 파일과 합성 브라우저 자료를 만들고 종료 시 제거한다. 외부 API를 호출하지 않는다. 032는 Node, 035는 Chrome, 나머지는 Vitest로 검사한다. 010은 review-runtime의 임대 시각을 바꾼 사례다. 009와 020은 공통 원장에 각각 깊이 2와 사용자별 동시 실행 1건을 설정할 인터페이스가 없어 실제 기본 동작을 명세와 대조한다. 020의 perUser는 현재 지원하지 않는 한도를 표현하는 합성 입력이다.

기록 당시 Node와 Chrome 검사는 통과했다. Vitest 72개 중 69개가 통과했고 007, 009, 020이 실패해 종료 코드 1이 예상된다. 기존 테스트도 재실행하므로 이 숫자를 자동화 전체 건수에 더하지 않는다.
