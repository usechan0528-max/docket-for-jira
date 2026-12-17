# Track B 인계 · 02-review / request-engine

담당: Track B · 브랜치 `codex/track-b` · 기준 커밋 b1d1ba4 · 요구사항 P12, P14, P16, P17, P19

## 산출물

- `src/domain/requests/` — 순수 판정 도메인. 진입점은 `index.ts`.
  - `analyzeIssue(facts, policy, deps, previous?)` — 이슈 하나를 공유 분석한다. 공개 원문 선별 → 지문 재사용 → 예산 예약 → 모델 해석 → 출력 검증 → 판정 순서다.
  - `evaluateRequest(request, policy, evidence, { roles })` — 요청 하나에 근거를 시간순으로 적용하는 순수 함수.
  - `issueTally`, `dueBucket`, `waitingOn`, `diffAssessments` — 이슈 집계, 사용자 시간대 기한 구간, Waiting On 세 탭, 활동 후보 변경분.
- `test/request-engine.test.mjs`, `test/fixtures/request-scenario.mjs` — 가짜 Jira 원문·가짜 모델·가짜 예산으로 A01–A05, A11–A15, T04, 철회·재승인, Single/Any/All/Role/Unknown을 재현한다.

## 판정 계약 요약

- 네 축을 분리한다. `jiraStatus`(Jira 상태), `replyLinked`(회신 연결), `state`(요청 이행), `outcome`(업무 결과: approved·rejected·pass·fail·provided·answered).
- 모델은 후보(`RequestCandidate`)와 관계 주장(`ResponseClaim`)만 제안한다. 다음 중 하나라도 있으면 해당 이슈의 새 결과 전체를 보류하고 이전 확정 결과를 유지한다: 주지 않은 원문 ID, 낡은 버전, 원문에 없는 인용, 멘션되지 않은 응답자, 잘못된 지정 형태·날짜.
- 요청자는 원문 작성자, 응답자는 원문 멘션의 accountId다. 역할 요청은 `RoleDirectory.holders(role, at)`로 당시 자격을 확인한다.
- 요청보다 늦지 않은 답, 자격 없는 작성자의 이행·철회 주장, 앱이 게시한 댓글은 연결하지 않고 `dropped`에 사유를 남긴다.
- 제한 댓글은 모델 입력·지문·결과·`dropped`에 존재 자체가 나타나지 않는다. 보류 결과도 근거가 더 이상 공개 상태·같은 버전이 아닌 이전 요청은 반환하지 않는다.
- 요청 ID는 `{issueId}/{sourceId}#{unit}`이고 All 요청은 `:{accountId}`를 덧붙인다. 지침 버전이 바뀌어도 유지된다.
- Any 요청은 유효한 응답 전까지 검토함(`shared_assignment`)에 한 건으로 둔다. Unknown은 `responder_unknown`, 역할 미해결은 `role_unresolved`로 검토함에 둔다.

## Track A에 요청할 공통 계약 변경

`src/contracts.ts`는 A가 소유하므로 수정하지 않았다. 통합 시 아래를 반영하거나 대응 경로를 알려 주기 바란다.

1. `RequestType`을 `approval | delivery | answer | action | promise | review`로 확장.
2. `Evidence.relation`에 `rejection`, `conditional`, `third_party_claim` 추가. 근거에 `createdAt`, `quote`, `outcome`, `reference` 필드 추가.
3. 요청에 `assignment`(single·any·all·role·unknown), `role`, `replyLinked`, `outcome`, `reasons`, `risks`, `promisedDate`를 추가하고 `responderId`를 `responderIds`로 변경.
4. 증거 수집 어댑터(`src/forge/evidence` 예정)가 `IssueFacts` 형태를 제공: 원문별 `blocks`(text·quote·code), `mentions`(accountId), `references`(URL·첨부 ID), `visibility`, `revision`, `appAuthored`, 수집 완료 여부와 실패 단계. `mentions`와 `references`는 text 블록에서만 수집해야 한다. 인용·코드 블록의 링크로 자료 전달이 이행되면 안 된다.
5. 실행 엔진·예산(`src/domain/runs` 예정)이 `BudgetPort`(reserve·settle·release, rootTaskId·role 단위)와 `Interpreter` 포트를 구현. 현재 정산은 예약 추정치로 한다. 실제 계량값을 돌려주는 계약이 생기면 교체한다. 모델 호출 시간 제한은 `timeoutMs`(기본 60초)이며 초과 시 예약을 반환한다.

## 독립 검수 반영

Haiku 검수에서 나온 결함을 회귀 테스트와 함께 고쳤다: 결과 미기재 회신의 승인 처리, 원문에 없는 버전 주장, 모델의 입력 객체 변조, 형식 오류 출력의 예외·캐시 저장, 미허용 enum, 같은 원문 단위 중복, 요청 당시 미해결 역할의 사후 이행, 모델 무응답 시 예약 누수, 다른 설치·프로젝트의 이전 결과 재사용.

## Track C와의 연결

- `RoleDirectory`는 C의 직무·배치 정보로 구현할 수 있다. 첫 통합에서는 PM·QA 프리셋을 B가 독립 유지한다.

## 검증과 미검증

- 자동: `npm run check` 통과(가짜 Jira·모델·시계). 실제 Jira 사이트, 실제 모델 호출, Forge 실행 환경은 미검증이다.
- 실제 연동은 02 / project-runtime에서 A의 run-engine·jira-evidence 산출물 병합 후 진행한다. 그 전까지 이 Step의 결과는 모의 검증으로만 본다.
- 미구현(다음 Step 범위): 검토자 정정·제외 결정 반영(A06·A23·A26), 결과·활동 원자 저장과 늦은 결과 거절(A19), 지침 조건(QA 링크 필수, A32–A35), 조회자 접근권 필터(A07·A24).
