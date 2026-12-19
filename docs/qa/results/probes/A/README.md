# Track A 보조 검사

4차 A 워크트리 루트에서 의존성 설치와 빌드를 마친 뒤 Chrome과 Node SQLite를 사용할 수 있는 상태로 실행한다.

```powershell
node ../../round-4-qa/JIRA/docs/qa/results/probes/A/probe.mjs
```

기존 테스트를 읽어 임시 test/qa-a-* 파일과 합성 브라우저 자료를 만들고 종료 시 제거한다. 외부 API를 호출하지 않는다. 032는 Node, 035는 Chrome, 나머지는 Vitest로 검사한다. 010은 review-runtime의 임대 시각을 바꾼 사례다. 009는 최초 업무에 최대 깊이 2를 설정해 자식 한도 상속을 검사한다. 020은 동일 사용자의 동시 실행 상한을 1로 설정한다. 다른 사용자와 전체 상한, 잘못된 주체, 예약 전 차단은 test/safety.test.ts, test/runs.test.ts, test/dispatch.test.ts, test/request-analysis.test.ts에서 확인한다.

초회에는 007·009·020이 실패했다. 재시험에서는 Node 1건, Chrome과 Vitest 77건이 통과했다. 보조 검사는 기존 자동화 수치에 합산하지 않는다.
