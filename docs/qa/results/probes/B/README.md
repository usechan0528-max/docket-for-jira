# B 보완 시험

B 5df20922da2fafad1950f09f25aceb653fc27d7a 루트에서 의존성 설치와 npm run test:integration 완료 후 실행한다. 두 워크트리가 round-4-b/JIRA, round-4-qa/JIRA인 배치를 기준으로 한다.

```powershell
node ../../round-4-qa/JIRA/docs/qa/results/probes/B/probes.mjs
node ../../round-4-qa/JIRA/docs/qa/results/probes/B/host-probes.mjs
```

첫 명령은 7개 중 6개 통과, TC-B-006 한 건 실패로 종료 코드 1이다. Any에서 Alex 승인 후 요청자 Mina의 필수 확인이 남는다. 기존 시험은 Mina 확인을 먼저 수행한다. 필수 확인과 그룹 승인 조건을 구분해 명세를 검토해야 한다. 두 번째 명령은 모의 환경을 재사용해 Vitest 임시 파일 2개를 생성하고 종료 시 제거한다. 두 건 모두 통과했다. 실제 Jira나 유료 모델 호출은 없다.
