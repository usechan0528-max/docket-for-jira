# Track B 인계 · 04-workspace / private-tasks, my-work

담당: Track B · 브랜치 `codex/track-b-workspace-tasks` · 기준 커밋 99b6133 · 요구사항 P01, P05, P12, P13, P18, P19

## 산출물

`src/domain/workspace/` — 순수 도메인 + 리졸버 수준 핸들러. 진입점 `index.ts`, 조립은 `createWorkspace(deps)`.

| 파일 | 내용 |
|---|---|
| `types.ts` | `PersonalTask`, `AiAccess`, `TaskView`, `AiTaskView`, `DerivedRecord`, `WorkspaceSettings`, `MyWorkPreferences`, `TaskCandidate`, 결과 봉투 `Result`/`Failure` |
| `ports.ts` | `RecordStore`, `Clock`, `TeamDirectory`, `RunControl`, `DerivedLedger`, `PersonalScope` |
| `memory.ts` | 시험용 `InMemoryRecordStore`, `InMemoryDerivedLedger`, `ManualClock` |
| `tasks.ts` | 입력 검증, 명령 적용(체크리스트·회차·수동 기록·타이머·동의·연결), `recurrenceDates` |
| `access.ts` | `decideAiAccess`, `teamMayUse`, `aiTaskView`, `isNarrowing` |
| `private-tasks.ts` | 개인 업무 핸들러, AI 게이트(`ai.*`), 서버 내부 훅(`system.linkConvertedIssue`) |
| `work-items.ts` | 다중 프로젝트 Jira 항목·요청·개인 업무 병합 `mergeWorkItems` |
| `priority.ts` | `PRIORITY_WEIGHTS`(30/20/15/10/10/10/5), `recommendPriority` |
| `schedule.ts` | Today·지연 판정, `detectConflicts`(시간대 겹침·반복·기한·과부하·의존 순서) |
| `quick-add.ts` | `parseQuickAdd` |
| `views.ts` | 필터·Smart List, `buildTaskView`(List·Board·Calendar·Timeline) |
| `my-work.ts` | My Tasks 핸들러, 후보 제안 `proposeCandidates` |

시험: `test/workspace-private-tasks.test.mjs`(17), `test/workspace-my-work.test.mjs`(12), 픽스처 `test/fixtures/workspace-scenario.mjs`, `test/fixtures/my-work-scenario.mjs`. 가짜 Jira·요청·팀·시계만 사용한다.

## 핸들러 계약

모든 핸들러는 `(ctx: CallerContext, payload)`를 받는다. `ctx`(installationId, accountId, timeZone)는 서버가 만든다. 변경은 `{requestId, idempotencyKey, expectedVersion?, input}`이고 실패는 `{ok:false, code, requestId, retryable, safeMessage}`다. 코드는 `INVALID_INPUT`, `NOT_AVAILABLE`(타인 소유와 없음 동일), `VERSION_CONFLICT`, `WRITE_UNKNOWN`이다. 같은 키·같은 본문은 저장된 결과를, 같은 키·다른 본문은 `INVALID_INPUT`을 돌려준다.

| 핸들러 | API_SPEC 대응 | 비고 |
|---|---|---|
| `createTask`, `getTask`, `listTasks`, `taskCommand` | tasks.create / list / control | 명령: update, complete, reopen, delete, checklist.*, occurrence.set, time.add/remove, timer.start/stop, consent.grant, link |
| `setTaskAccess` | personal.setAccess | mode `none`·`default_team`·`teams`·`agents`, fields `notes`·`attachments`. 변경마다 accessVersion+1 |
| `setDefaultTeam` | (설정) | 본인 소유의 활성 개인 팀만 허용 |
| `listMyTasks` | tasks.list | view, smartListId, filters, range. 요약·충돌·후보·버전 포함 |
| `quickAdd`, `savePreferences`, `saveSmartList`, `deleteSmartList`, `previewMyDay`, `applyMyDay`, `decideCandidate` | tasks.* | My Day 적용과 후보 결정은 Jira를 쓰지 않는다 |

`ai.*`(decide, tasks, search, guardianInputs, recordDerived, readDerived, proposeCandidates)와 `system.linkConvertedIssue`는 서버 내부 전용이다. 브리지에 노출하지 않는다.

## 판정 규칙 요약

- 생성 시 AI 접근은 유효한 기본 개인 팀이 있으면 그 팀, 없으면 `none`이다. 기본 팀은 생성 시점에 고정하며 나중에 기본 팀을 바꿔도 기존 업무는 따라가지 않는다.
- 공용(shared) 팀·타인의 팀·비활성 팀은 어떤 모드에서도 접근하지 못한다. 리더도 같은 검사를 받는다.
- 팀 부여 시각(`grantedAt`) 이후 합류한 에이전트는 업무별 `consent.grant` 전까지 `consent_required`다.
- 메모·첨부는 `fields`로 따로 허용하기 전 AI 투영·검색에서 빠진다.
- 접근 변경은 accessVersion을 올리고 파생 결과를 무효화한다. 범위가 좁아지면 `RunControl.stopTask(…, "access_revoked")`를 호출한다. 읽기 시에도 입력별 accessVersion과 현재 허용을 다시 확인하므로 늦게 도착한 결과는 저장이 거절된다. 일반 알림(`dueReminders`)은 AI 접근과 무관하게 유지한다.
- My Tasks는 이슈 ID로 항목을 합치고 관계를 `(유형, 이슈, 요청)` 키로 중복 제거한다. 요청받음·대기 관계는 `src/domain/requests`의 `waitingOn("me"|"others")`를 그대로 사용한다. 전환된 개인 업무는 해당 Jira 항목에 합쳐 한 번만 센다.
- 제외 프로젝트, 현재 읽을 수 없는 이슈의 항목·요청·후보는 목록·요약·후보 어디에도 나타나지 않는다. 후보는 수락 또는 병합 전 확정 합계에 없다. 결정한 후보 ID는 다시 제안돼도 나타나지 않는다.
- 추천 우선순위: 긴급도(기한 0일 이하 1, 14일에 걸쳐 0), 수동 우선순위(highest 1 … lowest 0), 타인 차단(요청받음+차단 관계 수/2), 프로젝트 중요도(사용자 지정 0–1), 의존성(내 항목 중 이 이슈를 기다리는 수/2), 약속(있으면 1), 지연 위험(예상 시간 ÷ 남은 일수×하루 용량). 누락 요인은 0점으로 두고 `missing`에 표시한다. 수동 정렬은 지정 항목을 먼저 두고 나머지를 점수순으로 둔다.
- Today는 사용자 시간대의 오늘 기한 또는 오늘의 열린 반복 회차다. 시간대가 없으면 UTC를 쓰고 `assumedUtc`를 표시한다. My Day는 해당 날짜에만 유효하며 다음 날 이어지지 않는다.

## Track A 포트 대응

| 이 레인 포트 | Track A 대상 | 대응 방법 |
|---|---|---|
| `RecordStore.read/commit` | `forge/storage.ts` `RevisionStore` | `PersonalScope`는 A의 `Scope`(area "personal")와 같다. A의 `commit`은 서명을 `value`로 계산하므로 어댑터가 요청 본문 기반 `signature`를 쓰도록 맞춰야 한다. A의 `IDEMPOTENCY_CONFLICT`/`VERSION_CONFLICT` 오류명은 그대로 쓴다. 750KB 상한은 업무별 레코드로 분리해 대응했다. |
| `TeamDirectory` | A·C의 배치·팀 정보 | `team`, `personalTeams`를 서버에서 새로 조회해야 한다. 멤버 `joinedAt` 필요. |
| `decideAiAccess` | `domain/access.ts` `authorize`의 personal consent | A의 `consent.accessVersion`·`fields`와 이 레인의 accessVersion·fields가 같은 의미다. 통합 시 `authorize`의 개인 분기에서 `decideAiAccess`를 호출하거나 같은 규칙으로 맞춘다. |
| `RunControl`, `DerivedLedger` | A의 runs·safety, 캐시·보고 저장소 | 실행 중단과 역색인 무효화. 실제 구현은 A의 실행 원장에 연결한다. |
| `JiraWorkPort` | `forge/jira-evidence.ts` | asUser 읽기, `canRead`는 조회 시 매번 확인. |
| `RequestSourcePort` | `src/domain/requests` 저장 결과 | 확정 `AssessedRequest`를 조회자 기준으로 돌려준다. |

`src/contracts.ts`는 수정하지 않았다. 공통 계약으로 올릴 후보는 `Result`/`Failure`, `PersonalTask` 요약, `WorkItem`·`Relation`이다.

## 검증과 미검증

- 자동: `npm run check` 통과(Node 시험 69건 중 이 레인 29건, harness 70건). 인수 기준 중 기본 팀 미지정 시 AI 없음, 신규 멤버(리더 포함) 과거 업무 거절, 철회 후 실행·검색·보고·학습·Guardian·캐시·건수 차단과 일반 알림 유지, 네 보기 한 번 집계, Today와 My Day, 시간대·반복·기한 충돌, 가중치와 수동 정렬, 후보·제외 프로젝트 확정 합계 제외를 시험한다.
- 미검증: 화면(Track A UI 셸 병합 전이라 React·ADS 화면 없음, WIREFRAMES의 My Tasks 화면은 후속), 실제 Forge 저장소·Jira 사이트·모델 호출, 대량 데이터 성능, 첨부 Object Store 권한.
- 미구현(다음 Step): 위임(지원 요청·부분·전체·모니터링)과 Review Required, Convert to Jira(05 / jira-conversion이 `system.linkConvertedIssue` 사용), 알림 발송 채널, Work Insights.
