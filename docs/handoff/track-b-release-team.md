# Track B 인계 · 02-review / release-team

담당: Track B · 브랜치 `codex/track-b-release-team` · 기준 커밋 99b6133 · 요구사항 P01, P03, P04, P06, P07, P16, P17, P19 · MVP M01, M02, T02, T03

## 산출물

- `src/domain/release-team/` — 개인 Release Review Team 도메인과 Resolver 수준 핸들러. 진입점 `index.ts`.
  - `preset.ts` — `RELEASE_REVIEW_PRESET`(templateId `release-review-preset`, PM 리더 + QA Engineer, 기본 Brief). Track C의 정식 TEAM-01..09 템플릿과 별개다. 이름 정규화, 위임 가드 `delegationAllowed`, 코드 기반 지시 의도 판별.
  - `qa.ts` — `analyzeIssue` 결과(공용 팀과 같은 유형별 판정 규칙)에서 QA 구조화 결과(테스트 결과·자료 유무·인용)와 코드 판정 `readiness`를 만든다.
  - `pm.ts` — PM 입력(구조화 QA 결과·미해결 항목 ID·상태·사유·담당자만, 원문 없음)과 PM 출력 검증(요약 + 미해결 항목에 대한 질문만 허용, 그 외 필드 무시).
  - `report.ts` — 작성 시점 기록 생성과 열람 시 재검증(`viewReport`).
  - `handlers.ts` — `getReleaseTeam`, `saveReleaseTeam`, `sendTeamMessage`, `runReleaseReview`(= `startReleaseReview`), `retryReleaseReview`, `getTeamRoom`, `openReleaseReport`.
  - `worker.ts` — `processReleaseReview(deps, job)` 백그라운드 단계.
- `test/release-team.test.mjs`(22건), `test/fixtures/release-team.mjs` — 가짜 Jira·QA/PM 모델·예산·시계·저장소·실행 큐.

## 동작 계약

- 호출자 문맥 `{ installationId, accountId }`은 Resolver가 Forge 호출 문맥에서 얻는다. 페이로드의 소유자 주장은 무시한다. 접근 불가와 미존재는 모두 `NOT_AVAILABLE`.
- 결과는 `{ ok: true, data }` 또는 `{ ok: false, code, retryable, safeMessage }`. 코드: INVALID_INPUT, NOT_AVAILABLE, VERSION_CONFLICT, BUDGET_HELD, SOURCE_INCOMPLETE.
- 팀은 `installationId + ownerAccountId + projectId`당 하나. 이름은 공백 정리 후 본인 라이브러리 안에서 대소문자 무시 고유. 수정은 `expectedVersion` 필수.
- 멱등: 같은 키·같은 본문은 현재 권한 재확인 후 기존 결과, 같은 키·다른 본문은 INVALID_INPUT. 추가로 `팀 + 이슈 + 입력 버전(공개 원문 id·revision과 정책 버전의 해시)`을 고유 선점해 키가 달라도 업무는 한 건이다(P16 중복 규칙). 채팅 “Are we ready to release?”와 단축 동작이 같은 업무를 가리킨다.
- 흐름: PM(코드) → QA 위임(`delegationPath` `["pm","qa"]`) → QA 모델 1회(`analyzeIssue`, 캐시·이전 결과 미사용) → PM 모델 1회 → 보고서. QA 결과는 업무에 저장되어 PM 재시도 시 Jira를 다시 읽지 않는다.
- QA 실패(모델 오류, 출력 검증 실패, 수집 불완전, 예산 보류, 호출 상한): PM 모델을 호출하지 않고 `cannot_verify` 보고서를 만든다. 항목·요약·근거는 비어 있다.
- 상태: 업무 `working | done | partial`, 단계 `pending | running | done | failed | blocked`. 재시도는 실패한 단계만(QA 재시도 시 PM도 다시), 같은 rootTaskId·남은 한도로 실행.
- 한도(`DEFAULT_LIMITS`): 루트 업무당 외부 모델 호출 4회(재시도 포함), 단계당 시도 3회, 위임 깊이 2, 모델 시간 제한 60초. 모든 예약은 `BudgetPort.reserve({ rootTaskId, role })`로 하며 역할은 `qa`/`pm`.
- 준비 판정은 코드가 한다. `ready`는 approved 결과로 이행된 승인 + 미해결 없음 + QA pass일 때만. 근거 없는 승인을 만들지 않는다.
- 보고서 열람: 소유자·프로젝트·이슈 접근권 재확인. 공개·동일 revision이 아닌 원문의 인용은 제거, 요청 원문이 사라진 항목은 제거, 후속 근거를 잃은 항목은 `unknown`으로 표시. 원문이 바뀌면 `Source changed · Run again`, 원문 손실 시 PM 요약도 숨긴다. 저장된 기록은 바꾸지 않는다. 재실행은 새 업무·새 보고서를 만든다.
- 팀방: 소유자만 조회. Jira 파생 메시지는 열람권을 잃으면 문구를 가린다. 개인 팀 사이, 개인·공용 팀 사이 전달 경로가 없다.

## 포트 (정확한 시그니처는 `types.ts`)

- `ReleaseTeamStore` — 팀·업무·선점·메시지·보고서. 모든 put은 version 조건부 쓰기(`null` = 신규).
- `JiraReader` — `canBrowseProject`, `canViewIssue`, `readIssue(accountId, { installationId, issueKey }) → IssueFacts | null`, `effectivePolicy`.
- `Interpreter`(QA, requests 재사용), `PmSynthesizer.synthesize(input: PmInput): Promise<unknown>`, `BudgetPort`(requests 재사용), `Clock`, `IdSource`, `RunEnginePort.enqueue(job)`.

## Track A 어댑터 매핑(가져오지 않음, 참고)

- `JiraReader.readIssue` ← `src/forge/evidence.ts`의 `collectEvidence`를 `IssueFacts`로 정규화(요청 엔진 인계 4항과 동일). 비동기 작업에서는 사용자 대리 조회(asUser 오프라인 대리) 가능 여부를 실사이트에서 확인해야 한다.
- `canBrowseProject`/`canViewIssue` ← `src/domain/access.ts` `authorize` 및 Jira 권한 API.
- `ReleaseTeamStore` ← `src/forge/storage.ts` `RevisionStore`(Forge SQL 고유 키 + 조건부 갱신). `claim`은 고유 키 삽입으로 구현한다.
- `BudgetPort` ← `src/domain/budget.ts` `reserveCall`/`settleCall`(rootTaskId·callId 단위). 현재 정산은 예약 추정치.
- `RunEnginePort` ← A의 `src/domain/runs.ts`·Forge async events. 위임 기록은 `src/domain/delegation.ts`의 `delegateTask`/`advanceDelegation`으로 옮길 수 있다.
- 팀방 메시지 ← `src/domain/messenger.ts` Room. UI 셸·메신저 화면은 A 소유로 미구현.
- `PmSynthesizer`/QA `Interpreter` ← `src/forge/model.ts` `selectModel`/`callModel`.

## 검증과 미검증

- 자동: `npm run check` 통과. T02(저장·재접속·다른 계정 조회 불가·프로젝트 자동 공유 없음), T03(QA→PM 연결, QA 중단 시 근거 미생성, 이중 클릭·동시 클릭 업무 1건, 실패 단계만 재시도), 호출 상한·단계 시도 상한·예산 거절·수집 불완전·재위임 차단·중복 작업 전달·보고서 최신성·제한 전환·접근권 회수를 모델 호출 수까지 단언한다. Guardian 호출 경로는 없다.
- 미검증: 실제 Forge 저장소 원자성, 실제 모델·Jira, UI(팀 선택·채팅·보고서 화면 — Track A 셸 병합 후), 디자인 검수.
- 알려진 제한: (1) 실행 중(`running`) 단계에서 작업자가 죽으면 회복 임대(lease)가 없다 — run-engine 병합 시 시간 제한 회복 필요. (2) 같은 입력 버전의 업무가 재시도 불가 상태로 끝나면 원문이 바뀌기 전까지 새 업무를 만들 수 없다. (3) 동시 경합에서 키 충돌 시 선점 레코드가 남을 수 있다. (4) 팀 이름 고유성은 저장소 고유 키 없이 조회로 검사한다. (5) 업무에 저장한 QA 결과에는 공개 댓글 인용이 들어 있다(열람 시 재검증).
