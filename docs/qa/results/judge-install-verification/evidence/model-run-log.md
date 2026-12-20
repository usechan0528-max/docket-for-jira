# 실행 기록

화면에서 읽은 내용을 옮겨 적었다. 계정 ID는 `<accountId>`로 바꿨다. 시각은 UTC. 소요 시간은 화면 캡처 간격으로 잰 구간이다.

## 설치와 기준 확인

- 04:53 설치 링크 열림. 화면: "Docket Review Desk", 권한 "View Jira issue data", "App Storage scope", "Share data with 3 domains outside of Atlassian".
- 04:59:44 Install 클릭 → 약 40초 안에 "Success, this app was installed".
- `forge install list -e production` (설치 ID 생략):

  | Environment | Site | Version | Status |
  | --- | --- | --- | --- |
  | production | docket-judge-test-2026 | 4 | Up-to-date |
  | production | (QA 사이트, 예산 허브) | 4 | Up-to-date |
  | production | (데모 사이트) | 2 | Outdated app |

- `forge logs -e production`: 검증 시간대의 앱 로그 0건. 분석 실패와 패널 로드 실패 모두 로그가 없었다.
- 05:04경 첫 AI 결과(DJV-6, OpenAI).

## 모델 실행 (실행 순서)

| # | 이슈 | 모델 | 소요 | 화면 결과 |
| --- | --- | --- | --- | --- |
| 1 | DJV-6 | OpenAI | 18–23초 | 0/1 fulfilled · 1 waiting. No linked reply. Evidence (1) |
| 2 | DJV-6 | Claude | 6–10초 | 오류 "No current result is available. Check configuration and access." 이후 assessment "failed" |
| 3–4 | DJV-1 | OpenAI, Claude | 8–13초, 9–19초 | waiting · delivery |
| 5 | DJV-2 | OpenAI | 10–16초 | 1/1 fulfilled · Reply linked · Evidence (2) |
| 6 | DJV-2 | Claude | 8–13초 | 오류. 5번 결과가 사라지고 "failed" |
| 7–8 | DJV-3 | OpenAI, Claude | 10–16초, 13–18초 | waiting · Reason acknowledged · Reply linked |
| 9–10 | DJV-4 | OpenAI, Claude | 13–18초 | waiting · approval · Reply linked · Reason version mismatch |
| 11–12 | DJV-5 | OpenAI, Claude | — | waiting · version mismatch · Evidence (3) |
| 13–14 | DJV-7 | OpenAI, Claude | 13–18초 | needs review · conflicting evidence · Evidence (3) |
| 15–16 | DJV-8 | OpenAI, Claude | 13–18초 | 1/2 fulfilled (security scan waiting, rollback owner fulfilled) |
| 17–18 | DJV-9 | OpenAI, Claude | — | waiting · Due 2026-12-15 |
| 19–20 | DJV-10 | OpenAI, Claude | — | "Done · unresolved items · 0/1 fulfilled · 1 waiting" |
| 21–22 | DJV-11 | OpenAI, Claude | — | waiting · Evidence (1) |
| 23–24 | DJV-12 | OpenAI, Claude | 18–24초 | waiting · approval · No linked reply |
| 25–26 | DJV-13 | OpenAI, Claude | 13–18초 | 1/1 fulfilled · Reply linked |
| 27 | DJV-14 | OpenAI | 11초 이내 | 오류 (버튼을 두 번 누른 시도) |
| 28 | DJV-14 | OpenAI | 9–15초 | waiting · answer · Reply linked · Reason promised · Evidence (2) |
| 29 | DJV-14 | Claude | 19–24초 | 28번과 동일 |
| 30 | DJV-15 | OpenAI | 14–22초 | 0/2 fulfilled · 2 waiting. Test plan: Reply linked, Reason missing reference. Deployment window: No linked reply |
| 31 | DJV-15 | Claude | 10초 이내에 화면 복귀 | 30번과 같은 내용 |
| — | DJV-16, DJV-17 | — | — | 패널: 약 10초 로딩 후 "Docket is unavailable. Check your access and try again." 반복 |
| 32 | DJV-18 | OpenAI | 약 30초 | "Requesting issue analysis" → 로딩 골격 → 오류 "No current result is available…" |
| 33 | KAN-1 | OpenAI | 8–14초 | 1/1 fulfilled · approval · Reply linked · Evidence (2) |
| 34 | KAN-1 | Claude | 10초 이내 | 오류. assessment "failed" |
| 35 | KAN-2 | OpenAI | 9–15초 | 0/1 fulfilled · 1 review. needs review · approval · Reply linked. "Approval withdrawn. Request a new review before proceeding." Evidence (3) |
| 36 | KAN-2 | Claude | 10–15초 | 35번과 동일 |
| 37 | KAN-3 | OpenAI | 9–15초 | **1/1 fulfilled** · "QA results" · answer · Reply linked. Evidence: "Please share the QA results." / "No QA results are provided." |
| 38 | KAN-3 | Claude | 16–24초 | **1/1 fulfilled** · "Share the QA results" · answer · Reply linked · Evidence (2) |
| 39 | KAN-4 | OpenAI | 9–15초 | 0/1 fulfilled · 1 waiting · answer · Reply linked · Reason promised |
| 40 | KAN-4 | Claude | 10–16초 | "Share the QA results" · waiting · Reason promised |

호출 수: OpenAI 21, Claude 19. "—"는 소요 시간을 따로 재지 않은 실행이다.

## 패널 로드 관찰 (D-02)

| 시점 | 이슈 | 결과 |
| --- | --- | --- |
| DJV 15개 분석 직후 | DJV-16 | 3회 연속 "Docket is unavailable" |
| 〃 | DJV-1 | 저장된 결과 표시 |
| 〃 | DJV-17 | 2회 실패 |
| 〃 | DJV-18 | 1회 성공, 재방문 실패, Try again 성공 |
| 〃 | DJV-6, DJV-2 | 실패. DJV-2는 Try again 후 골격이 9–11초 보인 뒤 다시 실패 |
| 같은 시각 | KAN-1–4 | 4초 안에 표시 |
| 같은 시각 | DJV Project Page → Waiting On | "No current result is available. Check configuration and access." |
| 같은 시각 | KAN Project Page → Waiting On → Team requests | KAN-4 표시 |

## 기타 화면에서 읽은 문구

- 패널 동의 문구: "By choosing a model, you agree to send shared issue text, unrestricted comments and project instructions to that provider for analysis. Results are shared with authorized project members."
- 요청 상세(KAN-4): "Reply linked · not a fulfilment", "Reason · promised", History "new → waiting · Rule policy-1 · Result v1".
- Safety Center: "Guardian · off", "0 calls including 0 Guardian", "Amounts in ledger micro-units · Currency unknown · Unit prices unavailable", "Estimated month-end cost · Unavailable".
- Agent Settings(KAN): "3 of 4 tracked issues are up to date", "Failed 1", "Enabled · manual · Authorization generation 0".

## 로컬 실행 (실환경 아님)

`vitest run test/judge-non-delivery-reply.test.ts test/non-delivery-reply.test.ts` → 1 failed, 1 passed. 새 테스트는 심사 경로 지시문에 미제공 규칙이 없어 실패한다.
