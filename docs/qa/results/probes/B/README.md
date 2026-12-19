# B 보완 시험

B 6b95c95 루트에서 의존성 설치와 npm run test:integration 완료 후 실행한다. 두 워크트리가 round-4-b/JIRA, round-4-qa/JIRA인 배치를 기준으로 한다.

```powershell
node ../../round-4-qa/JIRA/docs/qa/results/probes/B/probes.mjs
node ../../round-4-qa/JIRA/docs/qa/results/probes/B/host-probes.mjs
```

초회에 전체 승인과 그룹 승인을 혼동한 006의 단언을 분리했다. Any 그룹은 Alex 한 명으로 충족한다. 요청자 Mina가 확인할 때까지 전체 승인은 대기하고 실행이 차단된다. 첫 명령 7건과 두 번째 명령 2건이 통과했다.
