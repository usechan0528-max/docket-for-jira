# Track B 2차 인계 · Jira와 개인 업무 연결

브랜치 `codex/round-2-b` · 기준 `be51520` · 담당 02(project-runtime ~ safety-center), 04(private-tasks ~ jira-conversion) · 이전 인계: [통합 어댑터](track-b-integration.md)

## 요약

도메인 계층은 1차에서 완성되어 있었고, 이번에는 이를 **Forge 리졸버가 바로 호출할 수 있는 호스트 계층**(`src/forge/hosts/`)으로 연결했다. 공통 파일(`src/index.ts`, `manifest.yml`, `package.json`, `src/contracts.ts`, `ui/shell`)은 수정하지 않았다. 등록과 실제 어댑터 주입은 아래 [Track A 변경 요청](#track-a-변경-요청)으로 넘긴다.

- 모든 호스트는 `callerFrom(context, moduleKey)`로 서버 문맥에서 설치·계정·프로젝트·이슈를 얻는다. 페이로드의 소유자 주장은 무시한다.
- 호스트는 예외를 던지지 않고 `HostResult`(`{ok,data}` 또는 `{ok:false,code,retryable,safeMessage}`)를 돌려준다. 미존재와 권한 없음은 모두 건수 없는 `NOT_AVAILABLE`이다.
- 부수 효과 포트(Jira, 모델, 예산, 큐, 저장소)는 모두 주입한다. Forge 결합 코드는 `*-forge.ts`로 분리했고 실사이트 미검증이다.
- **`FIRST_INTEGRATION_GATES = { guardian: false, jiraWrites: false }`**: 첫 통합(02/4)을 실사이트에서 통과하기 전까지 Guardian 효과와 실제 Jira 쓰기를 닫는다. A가 B의 실사이트 기록을 확인한 뒤 `index.ts`에서만 연다.

## 담당 범위별 결과

| # | 범위 | 호스트 · 테스트 | 모의 검증 | 실사이트 |
|---|---|---|---|---|
| 1 | 프로젝트 설정, Jira 이벤트 기반 자동 분석 | `project.ts`, `project-events.ts`, `project-forge.ts` · `host-project*.test.ts` | 설정·결정·신고·숨김·지침 이력·추적·해석 캐시를 `RevisionStore`에 버전 조건부로 저장. 이벤트 5종·예약 대조를 한 경로로 처리. 일시정지 중 원문이 바뀐 이슈는 건수 없이 단계만 표시 | blocked |
| 2 | Release Review Team PM → QA → PM | `release-review.ts` · `host-release-review.test.ts` (15) | 이슈 지정 검토 시작·상태·재시도·보고서. 큐 작업자, 공유 예산 원장 CAS, 모델 입력 zod 검증. 백그라운드 권한이 없으면 작업을 보류(parked). 호출 직전 접근 상실은 `not_available`(재시도 불가), 예산 커밋 실패는 `budget_held` | blocked |
| 3 | 첫 통합 M01–M10, T01–T08 | `test/first-integration.test.ts` (7) | 읽기 전용 빌드에서 모든 호스트를 하나의 저장소로 결합. 아래 표 참조 | **blocked** |
| 4 | Guardian · Safety Center | `guardian.ts`, `safety.ts` · `host-guardian/safety.test.ts` (24) | 게이트가 닫히면 설정은 저장되지만 `effectiveMode:"off"`, 모델·예산 호출 0회. 개인·관리 정지/재개(재생 없음), 사건, 사용량 미측정값은 `unknown` | blocked |
| 5 | My Tasks · 개인 업무 · 시간 기록 · 승인함 | `workspace.ts`, `approvals.ts` · `host-workspace/approvals.test.ts` | 소유자 전용 CRUD·체크리스트·반복·수동 기록·타이머·My Work 보기. 승인 결정·반려·수정·취소·일괄 승인, 결정 시점 재검사. 초안에 묶인 승인은 수정 불가 | blocked |
| 6 | Jira 댓글·생성·수정·전환·업무 전환 | `jira-actions.ts`, `jira-write-forge.ts` · `host-jira-actions.test.ts` (12) | 게이트 닫힘 → `DISABLED`, Jira 호출 0회. 게이트 열림(모의) → 확인된 최신 초안 1회 쓰기, 동시 3회 제출도 1회, 해시·초안·원문 버전 불일치 `STALE_DRAFT`, 권한 회수 0회, 정지 `STOPPED`, 응답 유실은 재전송 없이 대조. 전환은 양쪽 연결 1회 | blocked |
| 7 | Track C 개인 업무 피드 | `task-feed.ts` · `host-task-feed.test.ts` | 아래 계약 | 해당 없음 |

## 첫 통합 판정 (02/4)

모의 통과는 실사이트 통과가 아니다. 실사이트·Forge 배포가 필요한 항목은 통과로 기록하지 않는다.

| ID | 모의 근거 | 실사이트 |
|---|---|---|
| M01 · T02 | `release-team.test.mjs` T02 2건, `host-release-review` 타 계정 차단 | blocked |
| M02 · T03 | `release-team.test.mjs` T03 4건, `host-release-review` 전체 흐름·이중 클릭·QA 실패·재시도·권한 회수 | blocked |
| M03 · T06 | `first-integration` 28건 전수·중복·역순·유실·일시정지/재개·Analyze now, `project-runtime.test.mjs` A19·A22·A27–A31 | blocked |
| M04 · T05 | `host-project` 비관리자 거부·미리보기 쓰기 0·적용/복원 버전 일치, `project-surfaces.test.mjs` A32–A34 | blocked |
| M05 · M06 · T04 | `first-integration` 승인→철회와 대기 탭 일치, `request-engine.test.mjs` A01–A05·A13–A15·T04 | blocked |
| M07 | `first-integration` 활동 중복 없음, `project-surfaces.test.mjs` A21·A25 | blocked |
| M08 · T08 | `first-integration` 확인해도 `DISABLED`·Jira 호출 0, `project-surfaces.test.mjs` A16·A20 복사 전용 | blocked |
| M09 · T07 | `first-integration` 제한 댓글 저장·모델 입력 0, 주입 문구 무효, 권한 회수 시 건수 없음, `evidence.test.ts` A07·A36, `request-engine.test.mjs` A12 | blocked |
| M10 · T01 | 없음 (설치 링크·영문 안내·두 번째 환경) | blocked |

blocked 사유: 실제 Jira Cloud 사이트와 Forge 배포가 없다. A가 아래 변경 요청을 병합한 같은 빌드로 두 환경에서 M01–M10과 T01–T08을 실행해야 한다. 그 전까지 Guardian 비교와 실제 쓰기 활성화를 보류한다.

## Track C 개인 업무 피드 계약

`personalTaskFeed(deps, caller, { since?, cursor?, limit?, principal? }) → HostResult<PersonalTaskFeedPage>` (`src/forge/hosts/task-feed.ts`, 형식은 파일 머리말)

- 서버 내부 전용이다. C의 호스트에서 서버가 만든 `Caller`로만 호출한다.
- 소유자 본인의 업무와 시간 기록만 돌려준다. 업무별 AI 접근이 꺼져 있으면 제외한다. `principal`을 주면 에이전트별 결정(팀 소속·부여 시각·동의)을 적용한다.
- 매 호출마다 다시 읽는다. 철회·삭제된 업무는 즉시 사라지고 `counts`·`fingerprint`를 다시 계산한다. C는 사라진 업무의 파생 자료를 지우고, 파생 결과를 `fingerprint` 기준으로 다시 만든다.
- 전환된 업무의 Jira 링크는 포함하지 않는다. Jira 자료는 조회자의 현재 권한으로 Jira에서 직접 읽는다.

## Track A 변경 요청

1. **manifest.yml**
   - 범위 `write:jira-work`를 추가한다. 게이트가 닫혀 있는 동안은 쓰지 않는다.
   - 트리거 `avi:jira:{created,updated,deleted,commented}:issue`, `avi:jira:deleted:comment`를 `projectTrigger`에 연결한다.
   - 매시 `scheduledTrigger`가 같은 처리기를 `{type:"reconcile"}`로 호출한다.
   - Release Review용 큐 소비자를 추가한다.
2. **index.ts 리졸버 등록**
   - 공통
     - 각 호스트에 `callerFrom(context, moduleKey)`를 전달한다.
     - `gates`는 `FIRST_INTEGRATION_GATES`로 둔다.
   - `jira:projectPage` · `jira:projectSettingsPage` · `jira:issuePanel`: `projectResolver(ports, key)`.
   - `docket-project`
     - `releaseReview`: `releaseReviewHost`를 호출한다.
     - 기존 `release.room`의 `issueRef` 차단을 이 호스트로 대체한다.
   - 전역 · 프로젝트
     - `safety`, `guardian`, `workspace`, `approvals`, `jiraActions` 호스트를 등록한다.
     - 모두 호출마다 새 `forge*` 어댑터를 만든다.
3. **포트 제공**
   - 실행 제어 모델 해석기와 공용 P17 예산을 `ports.interpreter`·`ports.budget`으로 제공한다.
   - QA·PM 구조화 출력용 `ReviewModelPort`를 제공한다. `callModel`의 고정 스키마는 맞지 않는다.
   - `domain/budget.ts` 위에 영속 `BudgetLedger`를 둔다. 설치 한도와 `root:<id>` 한도를 함께 쓴다.
   - Guardian 검토자 스키마와 `GuardianBudgetPort`(`guardian: true` 하위 한도)를 제공한다.
4. **백그라운드 권한**
   - 오프라인 `backgroundGrant(installationId, projectId)`와 `backgroundAccess(scope)`를 제공한다.
   - 권한이 없으면 null을 돌려준다. 이때 호스트는 작업을 보류하고 모델 호출을 하지 않는다.
   - 권한이 생기면 보류된 작업을 다시 큐에 넣는다.
5. **권한 포트**
   - Jira 관리자 확인용 `AdminPort.jiraAdmin`을 제공한다.
   - `forgePermissions`를 다른 호스트의 권한 포트와 하나로 합친다.
   - 승인함 전역 목록에 필요한 서버측 `ApprovalAccess`와 프로젝트 영역 열거를 제공한다.
6. **저장소 색인**
   - 승인: `(actionId, draftVersion)`별, 범위 안 승인자별.
   - 디스패치: `dispatchId`별. 현재는 별도 색인 행이다.
   - 750KB 한도에 대비한 분할 전략이 필요하다. 대상은 프로젝트 추적·해석 캐시와 개인 릴리스 팀이다.
7. **사용량 원장**
   - 영역·토큰·모델·확정 비용 필드를 추가한다. Safety Center가 지금 `unknown`으로 표시하는 값이다.
8. **승인 대상 버전**
   - `TargetVersionPort`는 이슈 `updated`(`forgeTargetVersion`)를 사용해야 실행기의 `readTarget`과 일치한다.
9. **`common.ts` 코드 확장**
   - `NOT_PERMITTED`, `COPY_ONLY`, `WRITE_FAILED`, `EXPIRED`를 추가할지 결정한다.
   - 현재는 각각 `NOT_AVAILABLE`, `NOT_AVAILABLE`, `VERSION_CONFLICT`, `NOT_AVAILABLE`로 접는다.

## 독립 검수 반영 (Jira 쓰기 경로)

`haiku-reviewer`가 `39c3b7c`(`jira-actions.ts`, `jira-write-forge.ts`, `approvals.ts`, `common.ts`)를 읽기 전용으로 검수했다. 지적은 각각 실패하는 테스트를 먼저 확인한 뒤 고쳤다.

- **확인과 편집 경합 (중요)**
  - 문제: 확인 잠금과 실행기의 단일 선점 사이에 편집이 통과했다. 그래서 이전 초안이 기록되고, 수정본이 한 번 더 나갈 수 있었다.
  - 수정: 디스패치 기록이 없는 잠금 구간의 편집은 `VERSION_CONFLICT`로 거부한다.
  - 선점 전에 실패하면 잠금을 해제한다. 잠금에는 5분 임대(`LOCK_LEASE_MS`)를 둔다.
- **생성 필드 덮어쓰기 (중요)**
  - 문제: `fields`로 `project`·`issuetype`을 덮어쓸 수 있었다.
  - 수정: `project`·`issuetype`·`reporter`·`security` 키를 거부한다. 필드 ID 형식을 검사하고, 사용자에게 제공된 createmeta 필드만 허용한다.
  - 직렬화할 때 `project`·`issuetype`을 마지막에 설정한다.
- **승인 연결 (nit, 개인정보)**
  - 문제: 승인 요청의 `taskId`가 다른 사용자의 개인 업무를 가리킬 수 있었다.
  - 수정: 본인 소유가 아니면 `NOT_AVAILABLE`.
- **미반영 nit**
  - `in`·`??` 조회의 프로토타입 키 처리. 입력이 내부 코드라 영향이 작다.
  - 생성 재시도가 `createHash`만 비교하는 문제.
  - 마커 최신 1건 유지와 댓글 5000건 스캔 상한.
  - 선점 후 차단 시 승인 선점을 해제하지 않는 문제.

## 남은 공백

- **프로젝트**
  - 설정 확인과 결과 쓰기 사이에 경합이 있다. `ProjectResultStore`가 가드를 받지 않아, 그 사이에 바뀐 설정이 결과에 반영되지 않을 수 있다.
  - 해석 캐시가 750KB를 넘으면 저장을 건너뛴다.
  - 후속 초안은 호스트에 노출하지 않았다. 도메인의 복사 전용 경로만 있다.
- **Release Review**
  - 죽은 작업자가 남긴 `running` 단계를 회복할 임대가 없다.
  - 정산은 추정 단가를 쓴다.
  - 호출 전에 거절된 경우도 모델 호출 수에 포함된다. 4회 상한에 대해 보수적인 쪽이다.
- **Guardian**
  - 시도 한도 확인과 증가가 하나의 조건부 쓰기가 아니다.
  - 모델 호출 중에 내려진 정지는 주입된 안전 포트로만 감지한다.
- **Jira 쓰기**
  - 이슈 단위 디스패치 표식은 최신 1건만 유지한다. 같은 이슈에 다른 쓰기가 끼면 대조 결과가 `unknown`으로 남을 수 있다. 재전송은 하지 않는다.
  - 실사이트 asUser 쓰기, 엔터티 속성, JQL 속성 검색, 생성 필드 매핑(ADF 설명, 우선순위 id·name)은 미검증이다.
- **Safety**
  - `IncidentPort`, `UsagePort`, 원장→사용량 어댑터는 주입만 되어 있다.

## 재현

```sh
npm ci
npm run check
npx vitest run test/first-integration.test.ts test/host-*.test.ts
```
