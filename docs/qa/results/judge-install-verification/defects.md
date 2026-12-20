# 결함 목록

등급: P0 제출 차단, P1 제출 전 수정 권고(핵심 흐름 손상), P2 품질 문제, P3 사소함. 재현은 모두 실제 Production 설치에서 했다. "추정 원인"은 `v0.1.0-rc.1` 소스를 읽어 찾은 것이며, Production 로그에는 관련 기록이 남지 않아 로그로 확정하지는 못했다.

| ID | 등급 | 요약 |
| --- | --- | --- |
| D-01 | P0 | "No QA results are provided."를 두 모델 모두 fulfilled로 표시 |
| D-02 | P1 | 분석한 이슈가 약 15개를 넘으면 이슈 패널과 Waiting On이 열리지 않음 |
| D-03 | P1 | 모델 분석이 간헐적으로 실패하고 원인을 알 수 없음 |
| D-04 | P1 | 분석이 실패하면 직전의 정상 결과가 지워짐 |
| D-05 | P2 | 실패 후 "Analyze now" 버튼이 동작하지 않는 막다른 화면 |
| D-06 | P2 | 버전이 적힌 승인 요청에 "Approved."라고 답해도 "version mismatch"로 대기 |
| D-07 | P2 | Global Overview가 로딩 골격에서 끝나지 않음 |
| D-08 | P2 | 계정 ID, 내부 숫자 ID, 개발용 문구 노출. Safety Center에 심사 호출 미반영 |
| D-09 | P2 | 근거에 원문 링크가 없고, 어떤 모델의 결과인지 표시되지 않음 |
| D-10 | P3 | 앱 이름 불일치, 패널 진입 경로, 설치 안내 문서 불일치 |

---

## D-01 (P0) 미제공 답변을 이행 완료로 표시

- 재현: 새 프로젝트에 이슈를 만들고 댓글 1 "@담당자 Please share the QA results.", 댓글 2 "No QA results are provided."를 단다. Completion Check 패널에서 "Analyze with OpenAI"를 누른다. 이어서 "Analyze with Claude (Anthropic)"를 누른다.
- 기대: fulfilled가 아니어야 한다(waiting, 답변은 acknowledgement).
- 실제: KAN-3에서 두 모델 모두 `1/1 fulfilled · answer · Reply linked`. Evidence는 요청 문장과 "No QA results are provided." 두 줄.
- 빈도: OpenAI 2회 중 1회(DJV-6은 waiting, KAN-3은 fulfilled), Claude 1회 중 1회(다른 1회는 오류). 같은 입력에 결과가 달라진다.
- 영향 화면: Issue Panel, Project Page의 Overview·Waiting On 집계, My Tasks 제안.
- 추정 원인: 심사 경로는 `src/forge/shared-evidence.ts:7-18`의 추출 지시문을 쓰는데, 표준 경로(`src/forge/model.ts:172`)에 있는 "not provided, missing or unavailable is acknowledgement, never fulfillment or rejection" 규칙이 여기에는 없다. 754a523의 수정이 한쪽 경로에만 들어갔다. 모델이 요청을 `answer` 종류로 분류하면 어떤 답변이든 이행으로 인정될 수 있고, 이를 막는 결정적 검증도 없다.
- 수정안
  1. `shared-evidence.ts`의 지시문에 같은 규칙을 추가한다.
  2. 모델 지시에만 의존하지 않도록 `extractShared`의 claim 검증에 결정적 규칙을 넣는다. 인용문이 부정형 미제공 표현(`no … (is|are) provided`, `not provided`, `missing`, `unavailable`, `아직 … 못`)이면 `fulfillment`를 `acknowledgement`로 낮춘다.
  3. 두 경로가 지시문을 공유하도록 상수를 하나로 합친다.
- 회귀 테스트(로컬): `test/judge-non-delivery-reply.test.ts`. 현재 **실패**한다(지시문에 규칙이 없음을 확인). 기존 `test/non-delivery-reply.test.ts`는 통과한다.
- 수정 상태(브랜치 `codex/fix-judge-non-delivery`, 로컬 검증만): 수정안 1과 2를 구현했다. 지시문에 규칙을 추가했고, 승인이 아닌 요청에서 참조(첨부·링크) 없이 미제공을 알리는 문장을 모델이 `fulfillment`로 주장하면 `acknowledgement`로 기록한다. 회귀 테스트 13건과 `lint`, `build`, `test`, `harness:test`가 통과한다. **Production에는 배포하지 않았으므로 실환경 재검증이 남아 있다.** 수정안 3(지시문 상수 통합)은 하지 않았다.
- 수정의 한계: 결정적 규칙은 영어와 한국어의 대표 표현만 잡는다. 다른 표현이나 언어는 지시문에 의존한다. 지시문이 약 115바이트 늘어 Claude 요청의 4096바이트 한도 안에서 보낼 수 있는 이슈 본문이 그만큼 줄어든다.

## D-02 (P1) 분석 이슈가 늘면 패널이 열리지 않음

- 재현: 한 프로젝트에서 이슈 15개 정도를 모델로 분석한다. 그 뒤 아무 이슈나 열어 Completion Check 패널을 본다.
- 기대: 패널이 열린다.
- 실제: 로딩 골격이 약 10초 보인 뒤 "Docket is unavailable. Check your access and try again." DJV-2, DJV-6, DJV-16, DJV-17, DJV-18에서 재현. Try again과 새로고침으로 가끔 열린다. 같은 프로젝트의 Waiting On은 "No current result is available. Check configuration and access." 분석 이슈가 4개인 KAN 프로젝트는 4초 안에 열린다.
- 빈도: DJV에서 15번째 이슈 분석 이후 대부분의 시도.
- 영향 화면: Issue Panel(모델 분석을 실행할 수 있는 유일한 곳), Waiting On.
- 추정 원인: `completionCheck`가 대상 이슈 하나만 필요해도 저장된 모든 판정을 순서대로 돌며 이슈마다 Jira 권한 조회와 근거 재조회를 한다(`src/forge/project/surfaces.ts:204-211`, `333-334`). UI는 읽기를 10초에서 끊고(`ui/shell/access.ts:10`), 모든 실패를 접근 오류 문구로 바꾼다. 서버는 예외를 `NOT_AVAILABLE`로 바꿔 로그를 남기지 않는다.
- 수정안
  1. `completionCheck`는 대상 이슈의 판정만 읽고 그 이슈의 권한만 확인한다.
  2. 목록 화면은 권한 확인을 병렬·일괄 처리하고 페이지 단위로 나눈다.
  3. 시간 초과와 접근 거부를 다른 문구로 보여 준다("Docket is taking longer than expected. Try again.").
  4. 실패 원인 코드를 민감정보 없이 로그에 남긴다.
- 심사 영향: 이슈 10여 개로 시연하는 심사위원은 마주칠 가능성이 높다.

## D-03 (P1) 모델 분석 간헐 실패

- 재현: 패널에서 모델 버튼을 누른다. 일부 실행이 6–13초 뒤 "No current result is available. Check configuration and access."로 끝난다.
- 실제: Claude 19회 중 3회(DJV-2, DJV-6, KAN-1 — 모두 요청 1개와 짧은 답변 1개인 이슈), OpenAI 21회 중 2회(DJV-14 첫 시도, DJV-18). 같은 이슈를 다시 실행하면 성공하기도 한다(DJV-14). 예약액은 실패해도 차감된다.
- 추정 원인(확정 아님): `src/forge/judge-model.ts`가 Claude 요청에 `max_tokens: 2048`을 쓰는데 Opus 5.5는 사고 토큰이 이 한도에 포함되므로 본문이 잘릴 수 있다. 응답에 텍스트 블록이 정확히 1개가 아니면 실패 처리한다. `extractShared`의 엄격한 검증(인용문 완전 일치, 명시적 승인 정규식)에서 `INVALID_EVIDENCE`가 나도 같은 문구가 된다. DJV-18은 D-02의 재조회 시간 초과일 수 있다.
- 수정안: 실패 사유 코드를 로그에 남겨 원인을 먼저 확정한다. `max_tokens`를 늘리거나 effort를 낮춘다. 검증 실패 시 1회 재시도한다. 사용자 문구를 "The model did not return a usable result. Try again."처럼 바꾼다.

## D-04 (P1) 실패가 이전 결과를 지움

- 재현: OpenAI로 정상 결과를 얻은 이슈(DJV-2: 1/1 fulfilled)에서 Claude를 실행해 실패한다.
- 실제: 패널의 Docket assessment가 "failed"가 되고 이전 결과가 사라진다. 새로고침해도 돌아오지 않는다.
- 기대: 실패한 실행은 현재 결과를 바꾸지 않는다.
- 수정안: 실패한 실행은 활동 기록에만 남기고 현재 판정 버전은 유지한다.

## D-05 (P2) 실패 후 막다른 화면

- 실제: 실패 뒤 패널에는 "Analyze now" 버튼만 남는다. 모델을 고를 수 없어 눌러도 진행되지 않는다. 문구는 설정이나 접근권 문제처럼 읽힌다.
- 수정안: 실패 상태에서도 두 모델 버튼과 동의 문구를 그대로 보여 준다.

## D-06 (P2) 버전이 있는 승인 요청

- 재현: "Please approve release 4.2." / "Approved." (DJV-4), 뒤에 "I withdraw my approval."을 더한 경우(DJV-5).
- 실제: 두 모델 모두 `waiting · approval · Reply linked · Reason: version mismatch`. 철회도 표시되지 않는다. 버전이 없는 요청(KAN-1, KAN-2)은 정상.
- 판단: 버전을 밝히지 않은 승인을 받아들이지 않는 것은 설계 의도일 수 있다. 다만 "version mismatch"라는 표현은 다른 버전을 승인했다는 뜻으로 읽힌다. "version not stated" 같은 문구가 맞고, 철회는 별도로 보여야 한다.

## D-07 (P2) Global Overview 무한 로딩

- 실제: "앱 → Docket → Overview"가 두 번 모두 25초 넘게 골격만 보였다. 오류도 나오지 않았다. Project Page의 Overview는 10–14초에 열린다.
- 추정 원인: D-02와 같은 순차 조회. 이 화면에는 10초 제한 대신 대기만 있는 것으로 보인다.

## D-08 (P2) 내부 식별자와 개발용 문구

- Responders, "Waiting on …", Evidence 작성자가 표시 이름 대신 Atlassian 계정 ID로 나온다.
- Project Overview와 Agent Activity가 이슈 키 대신 내부 숫자 ID(`10008`, `10021/comment:10044#0`)를 보여 준다. 헤더에는 "Project · 10001".
- "Rule policy-1"(모델 결과에도 표시), "Authorization generation 0", "Amounts in ledger micro-units · Currency unknown · Unit prices unavailable", Studio의 "Projects (comma-separated…) 10000, 10001" 입력.
- Safety Center 사용량이 심사 모델 호출 뒤에도 0이다. 심사위원은 남은 예산을 알 수 없다.

## D-09 (P2) 근거 링크와 모델 표시

- Evidence는 인용문과 시각뿐이고 원문 댓글로 가는 링크가 없다.
- 결과에 어느 모델이 만들었는지 표시가 없고, 두 번째 모델의 결과가 첫 번째를 덮어쓴다. 두 모델을 비교하려는 심사위원에게 불편하다.

## D-10 (P3) 이름·진입·문서

- 설치 화면은 "Docket Review Desk", Jira 안에서는 "Docket".
- 설치 후 앱으로 가는 안내가 없다. 패널은 이슈마다 앱 버튼에서 열어야 한다.
- 패널이 열린 직후 누른 모델 버튼이 반응하지 않을 때가 있다(DJV-11, DJV-13).
- `docs/submission/REVIEWER_INSTALL.md`에 `[PENDING]`이 남아 있고 실제와 다른 단계("Allow access", "Enable analysis")가 적혀 있다.
