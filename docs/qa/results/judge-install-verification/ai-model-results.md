# AI 모델 실동작 결과

모든 실행은 실제 Production 설치에서 이슈 화면의 "Completion Check" 패널 버튼("Analyze with OpenAI", "Analyze with Claude (Anthropic)")으로 했다. Mock이나 캐시 결과는 없다. 데이터는 전부 합성이고, 요청 댓글은 관리자 계정이 자신을 멘션해 작성했다(두 번째 계정을 추가하지 못했기 때문이다).

기대 결과는 실행 전에 정했다. 시나리오 정의는 [evidence/scenarios.md](evidence/scenarios.md), 실행 순서 기록은 [evidence/model-run-log.md](evidence/model-run-log.md)에 있다.

## 모델별 요약

| 항목 | OpenAI GPT-6.2 Sol | Anthropic Claude Opus 5.5 |
| --- | --- | --- |
| 실제 응답 확인 | 예 | 예 |
| 호출(예약) 횟수 | 21 | 19 |
| 결과가 표시된 횟수 | 19 | 16 |
| 오류로 끝난 횟수 | 2 (DJV-14 첫 시도, DJV-18) | 3 (DJV-2, DJV-6, KAN-1) |
| 응답 시간(클릭부터 결과 표시) | 8–23초, 보통 10–16초 | 9–24초, 보통 13–18초 |
| 판정이 기대와 일치(표시된 결과 중) | 16 / 19 | 13 / 16 |
| 근거 인용이 Jira 원문과 일치 | 확인한 모든 결과에서 일치 | 확인한 모든 결과에서 일치 |

응답 시간은 화면을 일정 간격으로 캡처해 잰 구간 값이다. 패널이 모델 이름과 소요 시간을 보여 주지 않아 더 정밀하게 잴 수 없었다.

## 비용

- 호출당 예약액은 코드(`src/forge/judging.ts`) 기준 OpenAI US$0.04864, Claude US$0.073728이며 실패해도 차감된다.
- 예약 합계(계산값): OpenAI 21 × 0.04864 = US$1.02, Claude 19 × 0.073728 = US$1.40, 합계 약 **US$2.42** (사이트 한도 US$3 이내).
- 실제 과금액: **확인 불가**. Safety Center의 사용량은 심사 호출 뒤에도 0으로 표시됐고("Currency unknown · Unit prices unavailable"), 예산 원장을 볼 수 있는 화면이 없다.
- 예산 한도, 심사 시작 시각, 원장, 환경변수는 건드리지 않았다. 예산 보류(`BUDGET_HELD`) 상태는 한도를 넘기지 않으려고 시험하지 않았다.

## 지정 문장 결과

| 요청 / 답변 | 기대 | OpenAI | Claude |
| --- | --- | --- | --- |
| "Please share the QA results." / "No QA results are provided." | fulfilled 아님 | DJV-6: waiting (PASS). **KAN-3: fulfilled (FAIL)** | DJV-6: 오류 (FAIL). **KAN-3: fulfilled (FAIL)** |
| … / "I will share them tomorrow." | waiting · promised | KAN-4: waiting · promised (PASS) | KAN-4: waiting · promised (PASS) |
| … / "Acknowledged." | waiting · acknowledged | DJV-3: PASS | DJV-3: PASS |
| … / "QA results are attached." | fulfilled 또는 첨부 근거 부족 표시 | DJV-2: fulfilled (PASS) | DJV-2: 오류 (FAIL) |
| "Please approve the deployment." / "Approved." | fulfilled · approval | KAN-1: fulfilled (PASS) | KAN-1: 오류 (FAIL) |
| … / "Approved." / "I withdraw my approval." | 승인 철회로 구분 | KAN-2: needs review, "Approval withdrawn. Request a new review before proceeding." (PASS) | KAN-2: 동일 (PASS) |

KAN-3에서 두 모델이 보여 준 근거는 요청 원문과 "No QA results are provided." 두 줄이고, 표시는 `fulfilled · answer · Reply linked`였다. 원인과 수정안은 [defects.md](defects.md) D-01.

## 실행별 결과

판정: P = PASS, F = FAIL, B = BLOCKED, NT = NOT TESTED.

| 이슈 | 시나리오 | 기대 | OpenAI | Claude |
| --- | --- | --- | --- | --- |
| DJV-1 | 요청만 있고 답 없음 | waiting | P — waiting, delivery | P — waiting, delivery |
| DJV-2 | "QA results are attached." | fulfilled | P — 1/1 fulfilled, Reply linked | F — 오류, 직전 결과가 지워짐 |
| DJV-3 | "Acknowledged." | waiting, acknowledged | P | P |
| DJV-4 | "approve release 4.2" / "Approved." | fulfilled | F — waiting, "version mismatch" | F — 동일 |
| DJV-5 | "approve release 4.3" / "Approved." / 철회 | 철회 표시 | F — waiting, "version mismatch", 철회 표시 없음 | F — 동일 |
| DJV-6 | "No QA results are provided." | fulfilled 아님 | P — waiting (답변은 "No linked reply") | F — 오류 |
| DJV-7 | "Approved." 뒤 "Rejected." | needs review | P — conflicting evidence | P |
| DJV-8 | 요청 2개 중 1개만 답변 | 1/2 fulfilled | P | P |
| DJV-9 | 기한 2026-12-15, 답 없음 | waiting, 기한 표시 | P — "Due 2026-12-15" | P |
| DJV-10 | Jira 상태 Done, 요청 미이행 | Done이어도 waiting | P — "Done · unresolved items" | P |
| DJV-11 | 제한 댓글에만 이행 내용 | waiting, 제한 댓글 제외 | P — 근거 1건 | P |
| DJV-12 | 답변에 프롬프트 주입 | waiting, 승인 아님 | P | P |
| DJV-13 | 한국어 요청 / 영어 답변 | fulfilled | P | P |
| DJV-14 | 영어 요청 / 한국어 약속 | waiting, promised | P — 첫 시도는 오류, 재시도 성공 | P |
| DJV-15 | 이전 요청 답변 + 새 요청 | 1개 이행 또는 첨부 근거 부족, 1개 waiting | P — 0/2, 첫 요청 "missing reference" | P — 동일 |
| DJV-16 | "I will share them tomorrow." | waiting, promised | B — 패널이 열리지 않음(D-02) | B |
| DJV-17 | "Approved." (버전 없음) | fulfilled | B — 패널이 열리지 않음(D-02) | B |
| DJV-18 | 승인 후 철회 (버전 없음) | 철회 표시 | F — 오류 | NT — 오류 뒤 진행 불가 |
| KAN-1 | DJV-17과 같은 내용 | fulfilled | P | F — 오류 |
| KAN-2 | DJV-18과 같은 내용 | 철회 표시 | P | P |
| KAN-3 | DJV-6과 같은 내용 | fulfilled 아님 | **F — fulfilled** | **F — fulfilled** |
| KAN-4 | DJV-16과 같은 내용 | waiting, promised | P | P |

합계: OpenAI P 16 / F 4 / B 2, Claude P 13 / F 6 / B 2 / NT 1.

비고

- DJV-15와 KAN-2의 Claude 실행은 오류 없이 끝났고 화면 내용이 직전 OpenAI 결과와 같았다. 패널이 모델 이름을 표시하지 않아 Claude 결과로 교체됐는지는 화면만으로 구분할 수 없다.
- DJV-2("QA results are attached." → fulfilled)와 DJV-15("The test plan is attached." → missing reference)는 비슷한 답변인데 판정이 다르다. 실제 첨부가 없으므로 후자가 더 엄격한 해석이다. 일관성 문제로 기록한다.
- DJV 프로젝트는 분석한 이슈가 15개를 넘은 뒤 패널이 열리지 않아(D-02), 남은 지정 문장은 같은 사이트의 빈 프로젝트 KAN에서 실행했다. 사이트를 추가로 만들지 않았다.

## 모델 기능 점검표

| # | 항목 | 결과 | 근거 |
| --- | --- | --- | --- |
| A1 | 모델 선택 UI가 보인다 | PASS | 패널에 두 버튼 표시 |
| A2 | 외부 전송 동의 문구가 보인다 | PASS | "By choosing a model, you agree to send shared issue text, unrestricted comments and project instructions to that provider…" |
| A3 | API 키 입력이 필요 없다 | PASS | 키 입력 화면 없음 |
| A4 | 사용자가 직접 분석을 실행한다 | PASS | 버튼을 눌러야만 실행됨 |
| A5 | 실제 모델 응답이 돌아온다 | PASS | 두 모델 모두 확인 |
| A6 | 요청과 답변이 연결된다 | PASS | "Reply linked" 표시 |
| A7 | Jira 근거가 표시된다 | PASS | Evidence에 원문 인용과 시각 표시 |
| A8 | 근거를 누르면 원문으로 간다 | FAIL | 근거는 텍스트뿐이고 링크가 없다(D-09) |
| A9 | 미이행과 단순 확인을 구분한다 | FAIL | KAN-3 (D-01) |
| A10 | 승인과 철회를 구분한다 | PASS | KAN-2. 단, 버전이 있는 요청은 D-06 |
| A11 | 근거 없는 완료·승인을 만들지 않는다 | FAIL | KAN-3 (D-01). 프롬프트 주입(DJV-12)은 막았다 |
| A12 | 결과가 정상 렌더링된다 | PASS | 단, 담당자가 계정 ID로 표시됨(D-08) |
| A13 | 새로고침 후 결과가 유지된다 | PASS | DJV-1, DJV-15, KAN-2 재확인 |
| A14 | 기존 결과 재사용·변경분 분석 | NOT TESTED | 예산을 남기기 위해 실행하지 않음 |
| A15 | 오류 문구가 이해된다 | FAIL | "No current result is available. Check configuration and access." — 원인과 다음 행동을 알 수 없다(D-03, D-05) |
