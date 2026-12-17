# Track B 인계 · 04-workspace / action-policy · approval-inbox

담당: Track B · 브랜치 `codex/track-b-policy-approvals` · 기준 커밋 99b6133 · 요구사항 P04, P05, P07, P11, P16

## 산출물

- `src/domain/policy/` — 순수 정책 판정. 진입점 `index.ts`.
  - `catalog.ts` — 행동 20종, 초기 모드·승인 유효기간(24시간·12시간·4시간·7일), 잠금 행동(AI 삭제·권한 변경·대리 승인), 생략 불가 확인(댓글 게시·개인 업무 전환·기억 저장·설정 변경), 직무 프리셋 5종(Read Only·Assistant·Collaborator·Operator·Custom)과 직무 매핑, 프리셋 적용 전 비교, 리더 프리셋 5종, 첫 통합 쓰기 차단 레이어.
  - `decide.ts` — `decideAction`, `evaluatePolicy`.
  - `rules.ts` — WHEN/WHO/WHERE/IF/THEN 조건 규칙 `matchRule`, 자동화 미리보기 `previewAutomation`(쓰기 0회).
  - `conflicts.ts` — 지침 충돌 4모드 `resolveInstructionConflicts`, 예외 `grantException`·`useException`.
  - `hash.ts` — 의존성 없는 SHA-256과 안정 직렬화.
- `src/domain/approvals/` — 승인 요청 도메인과 리졸버 수준 핸들러.
  - `service.ts` — `approvalHandlers(ports)`가 `create·list·get·decide·cancel·revise·replaceApprover·bulkApprove·expireDue`를 반환한다. `decideApproval(...)`은 Step 예시 형태의 편의 함수다.
  - `verify.ts` — 실행 Lane용 `verifyApprovedAction`, `claimApprovedAction`.
  - `memory.ts` — 테스트용 `InMemoryApprovalStore`, `ManualClock`.
- 테스트: `test/action-policy.test.mjs`(33), `test/approval-inbox.test.mjs`(30), 픽스처 `test/fixtures/policy-scenario.mjs`, `test/fixtures/approval-scenario.mjs`.

## 정책 판정 계약

```ts
decideAction(policy: ActionPolicy, ctx: PolicyContext): PolicyDecision
// PolicyDecision = { outcome: "allow" | "require_approval" | "deny", code, mode, requirements, approvalTtlMs, appliedRules, policyVersion }
```

판정 순서: 입력 검증 → 잠금 행동(`ACTION_FORBIDDEN`, 사용자·AI 모두) → 개인 업무 전환은 사용자 시작만(`USER_ONLY`) → 실사용자의 현재 Jira 권한(`granted` 외 전부 `JIRA_PERMISSION_DENIED`) → 시간창별 Jira 변경·알림 상한(`LIMIT_EXCEEDED`) → 리더 위임 범위(`LEADER_SCOPE`) → 레이어 교집합 → 조건 규칙.

- Disabled > Require approval > Automatic. 레이어 승인자는 모두 누적하고 실사용자 본인 확인(`default`)을 항상 포함한다. 레이어는 유효기간을 줄이기만 한다.
- 외부에 보이는 행동은 레이어가 Automatic이어도 일치하는 자동화 규칙이 있어야 자동 실행된다. 자동화 규칙은 대상 프로젝트·`maxRuns`·`expiresAt`이 모두 있어야 유효하다. 레이어가 명시적으로 Require approval을 두면 규칙이 자동화로 올리지 못한다. 조건을 벗어나면 승인 필요로 돌아간다.
- 정책은 Jira 권한을 좁히기만 한다. 리더 프리셋은 모드를 올리지 않는다. Director만 미리 위임된 행동을 제한 실행할 수 있고 그것도 일반 승인 규칙을 따른다.
- 지침 충돌: Flexible → `adjusted`, Confirm before override → 요청자 확인, Require authorization → 지정자 승인, Strict와 보호 범주(access·consent·system_safety·budget_cap) → `blocked`. 여러 충돌은 가장 엄격한 결과를 따른다. 예외는 사람만 부여하고 기본은 1회(재사용 시 `EXCEPTION_USED`)다. 규칙이 허용할 때만 이슈 한정·기한부(기본 최대 7일)로 넓힌다. 규칙 버전이 바뀌면 `EXCEPTION_STALE`이다. 예외는 지침 충돌만 풀고 행동 모드·상한·권한은 바꾸지 않는다.

## 승인 요청 계약

- 한 요청 ID를 Approval Inbox·업무 상세(`links.taskId`)·대화 카드(`links.conversationId`)가 같이 연다. 요청은 서버가 정책을 다시 판정해 Require approval일 때만 만든다. Automatic은 `APPROVAL_NOT_REQUIRED`, 거부는 정책 코드를 반환한다.
- 저장 레코드: 요청자·실행자(asUser 계정, AI면 agentId)·대상·Jira 원본 버전·사유·근거 참조·공개 범위·변경 전후·`changeHash`·위험·비용·요구 승인·유효기간·이력. 원문 본문은 저장하지 않는다.
- 상태: `pending → approved | rejected | changes_requested | expired | cancelled | superseded`. 수정 요청 후 `revise`는 같은 ID에 새 revision과 해시를 만들고 기존 승인을 모두 무효화하며 유효기간을 다시 시작한다. 승인자 교체도 모든 승인을 무효화한다(본인 확인 `default`는 교체 불가).
- 승인 방식: single, all, any(누구나 한 명), sequential(앞 단계 뒤에만 다음 사람에게 표시). 거절은 승인자 누구나 할 수 있다.
- 결정 시 재검사: 호출자 접근권(불가 시 `NOT_AVAILABLE`, 미존재와 동일) → 멱등 재생 → `expectedVersion` → 만료(`expiresAt` 시각에 정확히 만료) → 상태 → 승인 차례 → 승인자 현재 자격 → Jira 대상 버전(변경 시 `superseded` + `TARGET_CHANGED`) → 해시 무결성 → 실행자 Jira 권한과 현재 정책.
- 대리 승인 방지: AI 호출자는 `AI_CANNOT_APPROVE`. 승인자 식별자는 서버 문맥에서만 받고, 페이로드에 알 수 없는 필드(예: `approverId`)가 있으면 `INVALID_INPUT`이다.
- 일괄 승인: 최대 20건, 같은 프로젝트의 `change_label`·`risk: low`만. 하나라도 벗어나면 전체 `BULK_NOT_ALLOWED`. 각 항목은 단일 결정 경로로 재검사하고 결과를 항목별로 반환한다.
- 실패 형식은 `{ ok: false, code, retryable, safeMessage }`이고 `VERSION_CONFLICT`만 재시도 가능이다. API_SPEC의 `requestId`는 리졸버 어댑터가 덧붙인다.
- 목록과 건수는 항목마다 현재 접근권을 확인한 뒤 계산한다.

## 실행 Lane(04 / jira-actions)용 검증기

```ts
computeChangeHash({ action, target: { projectId, issueKey? }, sourceVersion, before, after }): string
verifyApprovedAction(ports: { store: ApprovalStore }, input: {
  installationId: string; approvalId: string; actionHash: string; actorId: string; targetVersion: string; now: number
}): Promise<{ ok: true; value: VerifiedApproval } | Failure>
claimApprovedAction(ports: ApprovalPorts, input: VerifyInput & { claimKey: string }): Promise<VerifyResult>
decideAction(policy: ActionPolicy, ctx: PolicyContext): PolicyDecision
```

- `verifyApprovedAction`는 읽기 전용이다. 실패 코드: `INVALID_INPUT`, `NOT_AVAILABLE`(다른 설치 포함), `NOT_APPROVED`, `APPROVAL_EXPIRED`, `INTEGRITY_ERROR`, `HASH_MISMATCH`, `ACTOR_MISMATCH`, `TARGET_CHANGED`, `ALREADY_CLAIMED`.
- 실행 직전에는 `claimApprovedAction`을 호출한다. 검증 후 최신 대상 버전·실행자 Jira 권한·현재 정책을 다시 확인하고 CAS로 한 작업자만 선점한다. 같은 `claimKey` 재호출은 같은 결과(만료 전까지)이고 다른 키는 `ALREADY_CLAIMED`다.
- 권장 순서: 최신 Jira 원문 조회 → `computeChangeHash`로 실행할 변경 해시 계산 → `claimApprovedAction` → asUser 쓰기 → 결과 ID·활동 연결. 결과 불명(`WRITE_UNKNOWN`)은 승인을 재사용해 재전송하지 말고 Jira 대조만 한다. 실행 결과 상태(성공·실패·Unknown)는 실행 Lane이 별도 레코드로 관리한다. 승인 기록은 이행 증거가 아니다.

## 포트와 Track A 어댑터 매핑

| 포트 | 역할 | Track A 대응(참조만, import하지 않음) |
|---|---|---|
| `ApprovalStore.read/write/list` | 버전 CAS 저장 | `src/forge/storage.ts`의 `RevisionStore`. `write(record, expectedVersion)` → `commit(scope, "approval:{id}", expectedVersion, { commandId, actor, action, value })`. `VERSION_CONFLICT` 예외를 `false`로 변환. `list`는 설치 범위 색인(요청자·승인자별 키)이 필요하다. 생성 멱등 키(`createKey`) 색인도 필요하다. |
| `ApprovalPermissionPort.canViewTarget` | 조회자 이슈 접근권 | `src/domain/access.ts`의 `authorize(subject, "read", resource, context)`와 Jira asUser 이슈 조회. 불명은 `unknown`으로 돌려 거부되게 한다. |
| `ApprovalPermissionPort.jiraPermission` | 실행자 실제 Jira 권한 | asUser 권한 조회(mypermissions). 정책보다 먼저 서버에서 강제된다. |
| `ApprovalPermissionPort.isEligibleApprover` | 승인자 지정·권한 유지 | 프로젝트 승인자 설정과 Jira 권한. |
| `TargetVersionPort.currentVersion` | 대상 최신 버전 | jira-evidence의 이슈 `updated`·댓글 revision. |
| `PolicyPort.load` | 현재 정책·사용량·리더 위임 | 설치·프로젝트·팀·에이전트 설정 저장소와 `src/domain/safety.ts`의 시간창 집계. |
| `Clock`, `IdPort` | 시각·ID | 서버 시계, UUID. |

`CallerContext`(installationId·accountId·agentId)는 Forge 리졸버 문맥에서만 만든다(`parseIdentity`). 브리지 페이로드에서 읽지 않는다.

## 인수 기준 대응

- action-policy: Disabled 우선, 승인 요건 누적, 1회 예외 재사용 거절, Strict 차단, AI 삭제·권한 변경·대리 승인 상시 거절, 상한 우회 거절 — 자동 테스트로 확인.
- approval-inbox: 24시간·12시간·4시간·7일 경계(만료 1ms 전 승인 성공, 정각 만료), 승인자 교체·버전 변경 시 무효화, 같은 프로젝트 저위험 라벨 한정 일괄 승인과 항목별 재검사 — 자동 테스트로 확인.
- 추가 확인: 단일·전원·한 명·순차, 반려·수정 요청·취소, 멱등 재생·충돌, 동시 결정 1건만 확정, 접근 회수 시 목록·건수 제외, 실행 선점 1회.

## 미검증·후속

- UI 미구현: Approval Inbox 화면, 대화 카드, 업무 상세 승인 패널(`ui/approvals`)은 이 Lane 범위 밖이다. 뷰 모델(`ApprovalView`: diff·requirements.awaiting·canDecide·history)을 그대로 소비하면 된다. DESIGN_SYSTEM·UI_GUIDE 적용은 UI Lane에서 한다.
- 실제 Forge 리졸버 등록·저장소 어댑터·Jira 권한 조회는 미구현. 실제 Jira 사이트·Forge 환경 미검증.
- 정책·지침·예외 레코드의 저장과 편집 화면, 프리셋 적용 확정, 예외 감사 기록의 영속화는 저장 어댑터 연결 후 진행한다(현재는 순수 함수가 감사 필드를 반환한다).
- 승인 유효기간은 요청 생성(또는 revise) 시점부터 계산한다. 승인 시점부터 다시 세는 정책이 필요하면 PRD 확인 후 변경한다.
- 리더 승계·백업 위임(03 / leadership)과 Safety Center의 승인 만료 후 재개 거부(02 / safety-center)는 이 계약을 호출하도록 연결해야 한다.
