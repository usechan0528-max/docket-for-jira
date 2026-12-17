# Track B 인계 · 02-review / guardian, safety-center

담당: Track B · 브랜치 `codex/track-b-guardian-safety` · 기준 커밋 99b6133 · 요구사항 P05, P16, P17, P18

## 산출물

- `src/domain/guardian/` (step5) — 순수 도메인과 resolver 핸들러. 진입점 `index.ts`.
  - `Guardian#reviewIncident(event, policy)` — 사건 한 버전을 영역 정책으로 검토한다. 순서: 영역·정책 일치 → 코드 분류(`triage`) → 긴급 정지 → 현재 권한 버전 → 공유 근거 → 재사용 키 → 동시 중복 합치기 → 저장된 판단 재사용 → 격리 여부 → 사건 버전당 1회 제한 → 동시성 → 단가 산정·건당 상한 → 예산 예약 → 모델 호출(시간 제한) → 정산 → 정지 재확인 → 출력 검증 → 모드 상한 적용 → Safety Engine에 권고 제출.
  - `resolvePolicy(installation, override, area)` — 설치 기본 정책 하나를 기존·신규 팀에 동일 적용. 프로젝트 관리자·개인은 `adjustable`에 허용된 항목만, 모드·한도는 설치 상한 이하로만 조정한다. 설치 상한을 낮추면 기존 조정값도 잘린다.
  - `compareModes(events, installation, makeDeps)` — 같은 첫 통합 입력을 Off·Observe·Alert·Intervene·Protect로 재생해 호출 수와 권고 조치를 비교한다.
  - `handleGuardianConfigure(ctx, payload, { store, clock })` — `guardian.configure`.
- `src/domain/safety-center/` (step6) — 순수 도메인과 resolver 핸들러.
  - `admit(state, work)` — enqueue·start·commit 모든 시점의 게이트. 정지 범위면 `STOPPED`, 종료 업무면 `TERMINATED`, 마지막 정지 이전에 큐에 들어간 작업은 `STALE`(재개 후에도 재생하지 않음).
  - `stopCheck(state)` — Guardian `SafetyEnginePort.isStopped` 어댑터. 긴급 정지 시 Guardian 호출 0회.
  - `handleSafetyControl` — `safety.control`. 업무·에이전트·팀·관리 영역 pause/resume/terminate, 설치 단위 `emergency_stop`/`emergency_resume`.
  - `handleSafetyList` — 사건 목록·경로·건수·제어 상태·Guardian 정책 요약. API_SPEC에 없는 제안 식별자 `safety.list`.
  - `handleUsageGet`, `buildUsageView` — `usage.get`. 일·주·월 호출·토큰·시간·최대 동시성, 단가(기준일·통화), 예약·추정·확인 청구·월말 예측, Guardian 몫, 70/90/100% 경보.
- 테스트: `test/guardian.test.mjs`(19), `test/safety-center.test.mjs`(12), 가짜 포트 `test/fixtures/guardian-scenario.mjs`, `test/fixtures/safety-center-scenario.mjs`.

## 동작 계약 요약

- Guardian 호출 0회: 정상 처리(`normal`), 명백한 위반(`rule_denied`, 명시 요청이 있어도 0회), 자체·감시 이벤트(`self_event`), AI 차단 업무(`ai_blocked`), Off(`guardian_off`), 단발성 판단 충돌(`not_ambiguous`, 민감도별 반복 기준 low 3·standard 2·high 1).
- 같은 (영역, 사건, 버전, 트리거) 자동 검토는 최대 1회. 실패·시간 초과도 1회로 센다. 예산 거절은 시도로 세지 않는다. 재사용 키는 (영역, 사건, 사건 버전, 근거 버전, 정책 버전, 권한 버전)이다. 정책·권한만 바뀌면 재사용하지 않고 `review_limit`으로 사람 검토에 넘긴다.
- 모든 실패·보류는 `human_review`이며 `ruleOutcome`(P16 판정)을 바꾸지 않는다. 연속 실패 `isolateAfterFailures`(기본 예시 3) 또는 영역별 1시간 경고 `isolateAfterAlerts` 초과 시 Guardian만 격리한다. 해제는 Jira 관리자 `resetIsolation`.
- 시간 초과 시 예약을 unknown(`settle(callId, null)`)으로 두고, 늦은 응답의 실제 비용만 정산하며 결과는 버린다. 긴급 정지 후 도착한 응답도 버린다.
- 모델 입력은 사건 ID·버전·규칙 ID·신호·정책 요약·공유 근거 발췌뿐이다. 팀·에이전트 ID, 제한 근거는 넣지 않는다. 출력은 `recommendation`, `reason`, 입력에 있는 공유 `sourceIds`만 허용한다.
- 권고 매핑: observe→`record`, alert→`alert`, intervene→`request_stop`, protect→`request_isolation`. 집행 여부는 Safety Engine이 결정한다.
- 제어 권한: 설치 긴급 정지·재개는 Jira 관리자만. 프로젝트 영역·팀·에이전트는 해당 프로젝트 관리자. 개인 영역은 소유자. 업무는 요청자 또는 영역 관리자. Jira 관리자는 개인 영역을 조회·제어하지 못한다. 권한 없음과 없음은 모두 `NOT_AVAILABLE`.
- `expectedVersion`은 범위별 버전이며 생략하면 검사하지 않는다(긴급 정지가 경합으로 실패하지 않도록). 모든 제어 전이는 `stopEpoch`을 1 올린다.
- 정지 시 해당 범위의 실행 중 호출 취소를 시도하고 `reconciliation`(취소 결과, 과금 상태, write·notify면 `check_jira`)을 반환한다. 재개는 현재 정책(`APPROVAL_REQUIRED`)·예산(`BUDGET_HELD`)·승인 만료(`APPROVAL_REQUIRED`)를 다시 검사한다. 범위 재개는 `notReplayed` 목록만 돌려주고 재제출하지 않는다. 업무 재개만 그 업무 하나를 `resubmit`한다. 상위 범위가 정지 중이면 하위 재개는 `STOPPED`.
- 사용량: 금액은 원장 통화의 정수 마이크로 단위(Track A와 동일). 추정액은 측정 토큰×단가, 없으면 정산 계량값. 미측정은 0이 아니라 `unmeasuredCalls`로 센다. 확인 청구 없는 정산 건은 `unconfirmedCalls`. Guardian 몫은 총액 안에 한 번만 포함하고 별도 표시한다. 월말 예측은 월 누적 추정액의 선형 외삽(경과 1시간 미만이면 null). 관리자 뷰의 영역별 내역에서 개인 영역은 `personal (aggregated)` 하나로 합치고 업무 단위 행은 없다.

## 포트 시그니처

```ts
// guardian/types.ts
interface GuardianReviewer { readonly modelVersion: string; quote(input: ReviewerInput): number | null;
  review(input: ReviewerInput): Promise<{ output: unknown; actualCost: number | null }> }
interface GuardianBudgetPort {
  reserve(r: { callId: string; rootTaskId: string; area: Area; maxCost: number; now: number; guardian: true }):
    { ok: true } | { ok: false; reason: string };
  settle(callId: string, actualCost: number | null): void; release(callId: string): void }
interface SafetyEnginePort { isStopped(area: Area): boolean;
  submit(r: SafetyRecommendation): { accepted: boolean; reason?: string } }
interface GuardianAccessPort { permissionVersion(area: Area, event: IncidentEvent): string | null }
interface Clock { now(): number }
interface GuardianStore { /* 영역별 getDecision/putDecision/attempts/addAttempt/appendRecord/listRecords, health/setHealth (모두 async) */ }
// safety-center/types.ts
interface ExecutionPort { openWork(installationId: string): WorkItem[];
  cancel(callIds: string[]): Record<string, "cancelled" | "completed" | "unknown">; resubmit(taskId: string, at: number): void }
interface DirectoryPort { teamArea(teamId: string): Area | null; agentArea(agentId: string): Area | null }
interface ControlPolicyPort { allows(work: WorkItem | null): { ok: boolean; reason?: string } }
interface ControlBudgetPort { canResume(work: WorkItem | null): { ok: boolean; reason?: string };
  billingStatus(callId: string): "reserved" | "unknown" | "settled" | "none" }
interface ControlStore { get(installationId): Promise<ControlState>; put(state, expectedRevision): Promise<boolean>;
  getReplay(key); putReplay(key, value) }
interface IncidentPort { list(installationId: string): IncidentRecord[] }
interface IncidentAccessPort { canView(ctx: CallerContext, incident: IncidentRecord): boolean }
interface UsagePort { currency: string; entries(id): UsageEntry[]; prices(id): PriceEntry[]; limits(id): UsageLimit[] }
```

## Track A 연동 (읽기 전용 참조, 미import)

| 이 트랙 포트 | Track A 대응 | 상태 |
|---|---|---|
| `GuardianBudgetPort.reserve` | `budget.ts reserveCall(state, { rootTaskId, callId, now, maxCost, guardian: true, limits })` + `RevisionStore.transition`. `limits`에 `installation`, `root:<id>`, `guardian`, `project:<id>` 또는 `personal:<id>`를 서버에서 채운다 | 어댑터 필요 |
| `settle(callId, null)` / `settle(callId, cost)` | `settleCall(state, callId, null)` → unknown, 이후 실제 비용으로 settled 전환 가능 | 그대로 대응 |
| `release(callId)` | Track A에 해제 함수 없음. 미발송 호출은 `settleCall(callId, 0)`으로 대응 제안 | **A 확인 필요** |
| `GuardianReviewer.quote` | `forge/model.ts selectModel` / `quoteCost` | 대응 |
| `GuardianReviewer.review` | `callModel`은 요약용 스키마(conclusion·sourceIds·uncertainty·nextAction). Guardian 전용 지시문과 `{recommendation, reason, sourceIds}` 스키마가 필요 | **A에 추가 요청** |
| Guardian 호출 실행 검사 | `safety.ts checkExecution(kind: 'guardian')`을 enqueue·start·commit에서 호출. `appEvent` 거절(SELF_EVENT)과 정합 | 어댑터 필요 |
| `SafetyEnginePort.isStopped` | `SafetyState.stopped` 또는 이 트랙 `stopCheck(controlState)` | 대응 |
| `SafetyEnginePort.submit` | Track A에 권고 수용 함수 없음 | **A에 추가 요청** |
| `ControlStore` | `forge/storage.ts RevisionStore` (`{ area: 'execution' }`), 재생 키는 `commit` 저널 | 어댑터 필요 |
| `ExecutionPort` | `domain/runs.ts`(미커밋) 실행 원장 | **A 확인 필요** |
| `UsagePort.entries` | `BudgetState.calls`(id, scopes, at, maxCost, status, actualCost) → reservedCost·status·settledCost. 영역·종류·모델·토큰·종료 시각·확인 청구액은 원장에 없음 | **원장 확장 요청** |
| Safety Center 정지 세대 | Track A `SafetyState.stopEpoch`은 설치 단일 값. 이 트랙은 범위별 `stoppedAt`과 전역 `stopEpoch`을 함께 쓴다 | 통합 시 하나로 합칠 것 |

## 검증 기록

- 빌드·검사: `npm run check` 통과. node 테스트 71건(기존 40 + 신규 31), harness pytest 70건 통과.
- 대상 역할: Jira 관리자(`acct-admin`), PAY 프로젝트 관리자(`acct-lead`), 개인 소유자(`acct-mina`), 업무 요청자(`acct-jin`).
- 입력: 첫 통합 사건 8건(정상·명백한 위반·앱 이벤트·감시 이벤트·목적 이탈·근거 없는 합의·반복 충돌 3회·AI 차단).
- 예상 = 실제: Off 호출 0. Observe·Alert·Intervene·Protect 각 3회(모호한 3건만). 조치는 observe `record×3`, alert `alert×3`, intervene `request_stop, request_stop, alert`, protect `request_isolation, request_stop, alert`.
- 예산 거절 시 호출 0·제출 0·P16 판정 유지, 예산 복구 후 1회. 연속 실패 3회 후 격리, 이후 정상 처리 영향 없음. 긴급 정지 중 Guardian 호출 0, 정지 후 도착 응답 폐기와 비용 정산. 승인 만료 후 업무 재개 거부. 긴급 정지 재개 후 이전 큐 재생 0건.
- 사용량 예시(가짜 원장, 2026-12-18T01:00Z): 일 호출 4(Guardian 1), 추정 2800, 예약 9000, 확인 1400, 미측정 1, 동시성 2. 월 추정 6900 → 월말 예측 12552. 설치 일 한도 98% → 90 단계, 월 79% → 70 단계, PAY 주 호출 100% → 100 단계.

## 미검증·남은 일

- UI 미구현: Safety Center 화면과 Usage & Budget 화면(`ui/safety` 예정)은 이 레인 범위 밖. 뷰 모델(`SafetyListData`, `UsageView`, `ControlData`)을 그대로 소비하도록 설계했다. 문구는 영어.
- 실제 Forge 저장소·모델·Jira 연동, 실제 설치 검증 없음. 모두 가짜 포트로만 시험했다.
- 업무 재개의 승인 재확인은 `WorkItem.approval.expiresAt`만 본다. 승인 대상·근거 변경 감지는 승인 엔진(04-workspace)과 연결 필요.
- Guardian 동시성·실행 중 합치기는 프로세스 메모리 기준이다. Forge 다중 인스턴스에서는 `addAttempt`를 조건부 쓰기로 바꿔야 한다.
- 사용량 집계 창은 UTC다. 사용자 시간대 표시는 UI에서 변환한다.
- `phases/02-review/index.json`은 수정 금지 범위라 상태를 기록하지 않았다.
