# Round 5 실환경 QA · 작업자 A

2026-12-19 기준. 담당 6건은 모두 **Blocked**다. 실환경에서 관찰한 결과가 없으므로 어느 건도 통과로 기록하지 않는다.
이 문서는 이전 QA 결과, 공용 단계 기록, 통합 워크북, 작업자 B의 파일을 대체하지 않는다.

## 요약

| TC | QA | Dev | 판정 | 막힌 이유 |
| --- | --- | --- | --- | --- |
| TC-A-M02 | Blocked | Blocked | Blocked | 작업자 브라우저에 Jira 로그인 세션 없음 |
| TC-A-T03 | Blocked | Blocked | Blocked | 위와 같음 |
| TC-A-T06 | Blocked | Blocked | Blocked | 위와 같음 |
| TC-B-M03 | Blocked | Blocked | Blocked | 위와 같음 |
| TC-A-M10 | Blocked | Blocked | Blocked | 독립 심사자의 클린 사이트 설치 기록 없음. 조정자가 단일 세션으로 진행 중 |
| TC-A-T01 | Blocked | Blocked | Blocked | 위와 같음. QA·Dev 추가 설치는 클린 설치로 세지 않음 |

- 빌드: r5-live-a `2.2.0`, 리비전 `f1ed7a1499f65c816eff6e5779bd3ad22d5d9bcb`, 배포 2026-12-19T07:15:04Z.
- 모델 호출 0회, 지출 USD 0, 잔여 USD 8. Jira 변경 0건. 설정·권한·시험 제어 변경 0건.
- 공용 Jira 변경 창은 사용하지 않고 B에게 넘겼다(`.forge/r5-handoff/A-restored.txt`).
- 상세는 [results.json](results.json), 배포와 접근 관찰은 [evidence/deployment.txt](evidence/deployment.txt).

## 실환경 증빙과 로컬 증빙의 구분

실환경 증빙은 `evidence/`에만 둔다. 현재는 배포·설치 상태와 로그인 차단 관찰뿐이다.
로컬 증빙은 가짜 Jira·모델·시계를 쓴 자동 테스트이며 실환경 판정에 쓰지 않는다.

- `npm run check`: Node 338, Vitest 546, pytest 70 통과.
- `npm run test:integration`: 통과(로컬 브라우저 하네스).

## 이번 라운드에서 고친 결함 (로컬 검증만)

1. 모델 권한 없이 대기 중이거나 단계 도중 전달이 끝난 검토를 다시 이어갈 방법이 없었다. `review.resume`과 화면 버튼을 추가했다. (b1f76e1)
2. 개인 팀방에 단계 상태, 재시도, 보고서, 원문 이동, 모델 호출 횟수가 없었다. (b1f76e1)
3. 프로젝트 설정에 탐색 중·최신·실패·보류 구분, 제외 라벨, 일일 한도, Jira와 대조할 추적 목록이 없었다. (73df185)
4. **QA 모델 호출이 실패한 뒤 QA만 재시도하면 중복 작업으로 거부되어 "사용 한도 도달"로 표시되었다.** 단계 시도마다 별도 작업으로 기록한다. 시도 상한, 루트 호출 한도, 연속 실패 차단은 유지되고 실패한 호출의 예약은 미확정 청구로 남는다. (f1ed7a1)
5. 검토 권한이 Anthropic만 허용했으나 이 환경은 OpenAI 송신만 허용한다. 권한에 제공자를 명시하도록 했고 다른 제공자의 모델은 받지 않는다. 조용한 대체는 없다. (f1ed7a1)

## 시험 제어 (기본 꺼짐)

`DOCKET_TEST_CONTROLS`가 없으면 제품 경로만 실행된다. 개발 환경에서만, 설치·프로젝트·관리자 계정 하나에, 최대 48시간 동안 유효하다.
Jira가 이미 보낸 전달을 보류·중복·역순·폐기하고, 전체 점검을 대기열에 넣고, 결과와 분석 시도 횟수를 기록한다.
QA 시도를 제공자 호출 전에 실패시킬 수 있다. Jira를 읽거나 쓰지 않고, 예산을 올리지 않고, 모델을 호출하지 않고, 결과를 만들지 않는다.
기록에는 이슈 ID, 전달 식별 해시, 횟수만 남는다.

## 재현 절차 (로그인 세션 확보 후)

모든 값은 실제 화면과 CLI에서 읽는다. 키와 토큰은 출력하거나 기록하지 않는다. 변수 변경 뒤에는 `-e r5-live-a`로만 재배포한다.

### 공통 준비

1. 사이트별로 `/rest/api/3/myself`로 계정과 역할을 확인한다. 관리자와 구성원은 별도 브라우저 세션을 쓴다.
2. `forge install list --json`, `forge deploy list -e r5-live-a`로 빌드를 다시 확인한다.
3. R5A 전용 이슈만 만든다. 요약은 `R5A-`로 시작한다. KAN, DD, 기존 DVQ·DVD 자료는 건드리지 않는다.
4. 프로젝트 설정 → Docket에서 현재 설정(켜짐, 일시 정지, 모드, 제외 라벨, 일일 한도, 권한 세대)을 기록한다. 복원 기준이다.

### TC-A-T06, TC-B-M03

1. 사이트마다 R5A 이슈 26건 이상을 만든다. 1건은 완료 상태로 둔다. 60일 전 날짜는 API로 만들 수 없으므로 한계로 기록한다. 호출 상한 확인은 51건 이상이 필요하다.
2. `DOCKET_TEST_CONTROLS`를 `{"installationId","projectId","accountId","expiresAt","events":true}`로 설정하고 재배포한다. 만료는 시험 창 끝이다.
3. 분석을 켜고 백그라운드 읽기를 허용한다. 일일 한도 0으로 한도 보류를 본 뒤 원래 값으로 되돌린다.
4. Test controls에서 이슈 두 건을 보류하고 각각 댓글을 단다. Release reversed twice로 역순·중복 전달한다. 한 건은 보류 후 Discard held로 유실시킨다.
5. 분석 도중 Pause, 이슈 수정, Resume, 백그라운드 읽기 재허용 순서로 실행한다.
6. Queue full check 후 Show tracked issues 목록을 JQL `project = <KEY> ORDER BY key ASC` 결과와 대조한다. 누락 0, 중복 확정 0이어야 한다.
7. Delivery log에서 호출마다 Analyses + Retry allowance ≤ 50인지 확인한다. 이 기록의 정제본을 B의 TC-B-M07에 전달한다.
8. 이슈 패널에서 Analyze now를 한 건 실행한다.

### TC-A-M02, TC-A-T03

1. 개인 Release Review 팀을 만들고 팀 ID, 프로젝트 ID, 이슈 ID, 권한 세대를 화면의 Authorization details에서 읽는다.
2. `DOCKET_SOL_GRANTS=enabled`, `DOCKET_REVIEW_GRANT`를 설정하고 재배포한다. 형식:
   `{"externalTransfer":"openai","model":"gpt-6.2-sol","inputRate":2,"outputRate":10,"installationId","accountId","teamId","projectId","issueId","generation","expiresAt","maxInputTokens","maxOutputTokens","dailyCost","dailyCalls","rootCost","rootCalls"}`.
   호출당 상한은 `2×maxInputTokens + 10×maxOutputTokens` 마이크로달러다. 호출 전에 이 금액을 USD 8 잔액에서 예약하고, 종료 후 실제 토큰으로 정산한다. 불확실한 호출은 예약액으로 센다.
3. 정상 경로: 검토 시작을 연속 두 번 제출한다. 작업 1건, QA 1회, PM 1회여야 한다. 보고서에서 원문을 연다.
4. 실패 경로: 시험 제어에 `"review":{"stage":"qa","mode":"error","attempts":[1]}`을 넣는다. QA 실패, PM 차단, QA 결과 없음, 모델 호출 0회를 확인한다. Retry QA check를 두 번 눌러도 QA 1회, PM 1회만 늘어야 한다.
5. 중단 경로: `mode`를 `stall`로 바꾼다. 임대 시간(약 4분) 뒤 Recover a stalled review로 중단 처리되는지 확인한다.

### 복원

1. `DOCKET_REVIEW_GRANT`, `DOCKET_SOL_GRANTS`, `DOCKET_TEST_CONTROLS`를 삭제하고 재배포한다. 변수 목록에 `OPENAI_API_KEY`만 남았는지 확인한다.
2. 백그라운드 읽기를 철회하고 프로젝트 설정을 공통 준비 4의 값으로 되돌린다.
3. R5A 이슈는 지우지 않는다. 생성한 키 목록을 기록한다.
4. `.forge/r5-handoff/A-restored.txt`에 UTC 구간, 리비전, 빌드, 복원 확인을 적는다.

## 필요한 조치

1. 작업자 브라우저에서 두 시험 사이트에 로그인(관리자, 구성원 별도 세션)하거나, 로그인된 다른 브라우저 사용을 허락한다.
2. TC-A-M10, TC-A-T01은 조정자가 진행하는 독립 심사자 기록(동의 거절과 복구, 새 키, 패널 관찰, UTC 시각)을 받아야 판정할 수 있다.
