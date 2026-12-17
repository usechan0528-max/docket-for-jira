# Track B 인계 · 04-workspace / jira-actions

담당: Track B · 브랜치 `codex/track-b-jira-actions` · 기준 커밋 99b6133 · 요구사항 P05, P13, P14, P16, P17

## 산출물

- `src/domain/actions/` — Jira 쓰기 실행 도메인. 진입점은 `index.ts`.
  - `executeAction({ caller, draft, confirmation }, deps)` — 확인된 초안 하나를 사용자 문맥(asUser)으로 실행한다.
  - `reconcileAction({ caller, actionId, draftVersion }, deps)` — 결과 불명 건을 발송 표식으로 Jira에서 대조한다. Jira 쓰기 없음.
  - `verifyAppAuthored(facts, ledger)` — 발송 원장이 확인한 앱 댓글에만 `appAuthored`를 남기고 위조 표식은 제거한다.
  - 후속 초안: `followUpEligibility`, `createFollowUpDraft`, `editFollowUpDraft`, `checkFollowUp`, `followUpView`, `followUpActionDraft`.
  - Resolver 수준 처리기: `handleConfirmAction`, `handleReconcileAction`, `handleFollowUpCopy`, `handleFollowUpPost`.
  - `hash.ts` — 정규 JSON + 순수 TypeScript SHA-256. 도메인 계층에 Node 타입이 없어 직접 구현했다.
- `test/jira-actions.test.mjs`, `test/fixtures/fake-jira.mjs` — 모든 쓰기 호출을 기록하는 가짜 Jira(asApp 없음), 버전 CAS 저장소, 가짜 승인·정책·안전 게이트·시계.

## 실행 순서와 계약

호출자 → 페이로드 → 소유권 → 확인·초안 버전·해시 → 멱등 키 → 정책 → 단일 선점 → 승인 → 최신 대상 → Jira 권한 → 중지·변경량 → 쓰기.

- 호출자는 서버 문맥에서만 얻는다. 페이로드의 알 수 없는 키(accountId, actor 등)는 `INVALID_INPUT`이다. `actor: "agent"`는 항상 `NOT_PERMITTED`다. 모델·에이전트는 초안만 제안하고 확인은 사용자 호출에서만 온다.
- 삭제·권한 변경·대리 승인 종류는 어댑터 자체가 없고 정책과 무관하게 `NOT_PERMITTED`다.
- 사용자 문맥을 얻지 못하면(`asUser`가 null) `USER_CONTEXT_REQUIRED`로 보류한다. 포트에 앱 권한 메서드가 없다.
- 단일 선점 키는 `(installationId, actionId, draftVersion)`이다. 대상은 actionId에 속한다. 멱등 키는 `(installationId, accountId, idempotencyKey)`로 따로 저장해 같은 키·다른 본문을 `IDEMPOTENCY_CONFLICT`로 거절한다.
- 결과: 성공 → 기록 후 결과 ID 반환, 재호출은 대상 열람권 재확인 후 `replayed: true`. 명시적 실패 → `WRITE_FAILED`, 새 멱등 키(새 확인)로만 재시도. 응답 유실·예외 → `WRITE_UNKNOWN`, 재발송 금지, `reconcileAction`만 허용. 대조에서 못 찾으면 계속 불명이며 복사 안내만 한다. `sending` 상태가 2분을 넘으면 불명으로 본다.
- 발송 전 차단(승인·버전·권한·중지·한도)은 `blocked`로 남겨 같은 키로 다시 시도할 수 있다. 아무것도 전송되지 않았기 때문이다.
- 오류는 `{ ok: false, code, retryable, safeMessage, requestId? }`이며 초안 본문·Jira 원문을 담지 않는다.

## 정의한 포트 (다른 레인이 구현)

```ts
interface JiraUserGateway { asUser(user: { installationId: string; accountId: string }): JiraUserClient | null }
interface JiraUserClient {
  readonly accountId: string;
  readTarget(target: TargetRef): Promise<TargetSnapshot | null>;
  hasPermission(kind: ActionKind, target: TargetRef): Promise<boolean | null>;
  write(payload: ActionPayload, marker: DispatchMarker): Promise<WriteResult>;
  findDispatch(target: TargetRef, dispatchId: string): Promise<DispatchLookup | null>;
}
interface PolicyDecider { decide(input: { installationId; accountId; kind; target; actionId }): Promise<"automatic" | "require_approval" | "copy_only" | "disabled"> }
interface ApprovalVerifier { verify(input: { installationId; accountId; actionId; kind; target; draftVersion; payloadHash; at }): Promise<ApprovalCheck> }
interface SafetyGate { admit(input: { installationId; accountId; actionId; kind; target; at }): Promise<{ ok: true } | { ok: false; code: "STOPPED" | "LIMIT_REACHED" }> }
interface DispatchStore { read(key); write(key, expectedVersion, record): Promise<boolean>; byDispatchId(dispatchId) }
interface Clock { now(): string }
interface ActionDraftReader / FollowUpDraftReader { get(installationId, ownerAccountId, id) }
interface RequestSnapshotReader { latest(caller, issueId): Promise<{ facts; assessment; issueVersion } | null> }
```

## Forge 어댑터 대응 (미구현, Track A 참조)

| 포트 | 대응 |
|---|---|
| `JiraUserGateway.asUser` | Resolver 호출 안에서만 `api.asUser()`를 감싼다. 큐·예약 작업은 null을 반환해 보류한다. `asApp` 대체 금지. |
| `readTarget` | `GET /rest/api/3/issue/{id}?fields=updated` (버전 = `updated` 또는 변경 이력 ID), `GET .../transitions`, 생성은 `GET /rest/api/3/issue/createmeta/{projectId}/issuetypes`. |
| `hasPermission` | `GET /rest/api/3/mypermissions?issueId=…&permissions=ADD_COMMENTS,ASSIGN_ISSUES,EDIT_ISSUES,SCHEDULE_ISSUES,TRANSITION_ISSUES,CREATE_ISSUES`. 판별 불가 → null. |
| `write` | 댓글 `POST /issue/{id}/comment` + `properties: [{ key: "docket.dispatch", value: { dispatchId } }]`. 생성 `POST /issue` + 이슈 속성. 필드·전환 `PUT /issue/{id}`·`POST /issue/{id}/transitions`에 `properties` 동봉. 4xx = failed, 타임아웃·5xx·네트워크 = unknown. |
| `findDispatch` | 댓글 속성 조회 또는 `issue.property[docket.dispatch].dispatchId = "…"` JQL. |
| `DispatchStore` | Track A `src/forge/storage.ts` RevisionStore의 버전 조건부 INSERT/UPDATE와 같은 계약. `byDispatchId`는 보조 컬럼 또는 색인 행. 개인 영역 scope에 둔다. |
| `SafetyGate` | Track A `src/domain/safety.ts` `checkExecution`의 `kind: "write"` 경로(`STOPPED`, `RATE_LIMIT`·`writesPerMinute`, `DUPLICATE_EFFECT`)를 `STOPPED`/`LIMIT_REACHED`로 사상. |
| 증거 수집 | Track A `src/forge/evidence.ts`가 댓글 속성 `docket.dispatch`를 `appAuthored`로 옮기고, 판정 전에 `verifyAppAuthored`를 거친다. |
| `parseCaller` | Track A `src/domain/access.ts` `parseIdentity` 결과 `{ accountId, installationId }`를 그대로 받는다. |

## 인수 기준 대응

| 기준 | 테스트 | 결과 |
|---|---|---|
| A09 | C5 도착 후 게시 → `VERSION_CONFLICT`, 쓰기 0, 초안 `withdrawn/fulfilled` | 통과 (도메인) |
| A10 | 두 창 동시 게시 + 저장 직후 응답 유실 → 댓글 1, 재발송 0, 대조로 복구 | 통과 (도메인) |
| A16 | 근거 제한·비요청자 → 초안 null, 복사·게시 직접 호출 `NOT_AVAILABLE`, 쓰기 0 | 통과 (도메인) |
| A17 | 앱 게시 후 재수집 → 새 요청 0, Q3 대기, 본문에 Q1·Q2 없음. 위조 표식 무시 | 통과 (도메인) |
| A20 | 복사 전용 → `canPost: false`, 복사 가능, 직접 게시 `COPY_ONLY`, 쓰기 0 | 통과 (도메인) |
| 동시 클릭·응답 유실·작업자 중단 | 같은 키 이중 클릭 1회, `sending` 2분 초과 → 불명 | 통과 |

## 04-workspace / jira-conversion (P05, P12, P13, P16)

- `src/domain/conversion/` — Convert to Jira. 진입점 `index.ts`.
  - `previewConversion(request, deps)` — 사용자 직접 시작, 프로젝트·유형 선택, 필수 필드 매핑. 결과는 Jira로 보낼 필드 그대로(`fields`), 누락 필수 필드, 원본과 공개값 차이(`diff`), 공개되지 않는 개인 필드(`privateOnly`), 제외 항목 개수(`notIncluded`: 메모·첨부·대화·기억), 공개 범위 안내, `previewHash`.
  - `confirmConversion(input, deps)` — 최종 확인 후 jira-actions의 `executeAction`(create_issue 어댑터)을 그대로 재사용한다. 원본 개인 업무는 내용 변경 없이 유지하고 `jiraLink`만 붙인다. Jira 쪽에는 발송 표식(`conversionId` = dispatchId) 속성만 남는다. 개인 업무 ID나 내용은 Jira에 넣지 않는다.
  - `reconcileConversion`, `mergeConvertedWork`(연결된 업무와 이슈를 1건으로 집계), `handleConversionPreview`, `handleConversionConfirm`.
- 매핑 원천은 `title`·`description`·`dueDate`·`priority`와 사용자가 직접 입력한 값뿐이다. 메모·첨부·대화·기억은 매핑 자체가 `INVALID_INPUT`이다.
- 확인 시 작업 버전과 미리보기 해시를 다시 계산해 대조한다. 미리보기 후 개인 업무가 바뀌면 `VERSION_CONFLICT`다.
- 같은 작업 버전에 이전 시도가 있으면 새로 만들지 않고 대조·연결만 한다(성공·불명·전송 중). 명시적 실패나 발송 전 차단만 새 생성 시도를 허용한다.
- 응답 유실 시 즉시 표식으로 대조해 찾으면 연결하고(`reconciled: true`), 못 찾으면 `WRITE_UNKNOWN`으로 남기며 재생성하지 않는다.
- 연결이 동시 편집으로 실패하면 최신 버전으로 한 번 재시도한다. 그래도 실패하면 `linked: false`로 보고하고 다음 확인에서 연결만 한다.
- 정의한 포트: `PrivateTaskReader.read(installationId, ownerAccountId, taskId)`, `PrivateTaskLinker.link(installationId, ownerAccountId, taskId, expectedVersion, link): Promise<boolean>`, `CreateMetaReader.fields(caller, projectId, issueTypeId)`(asUser createmeta). private-tasks 레인의 `src/domain/workspace`가 이를 구현하면 된다.
- 테스트: `test/jira-conversion.test.mjs` 13건. 실제 Jira 이슈 생성·createmeta·속성 검색은 미검증이다. 변환 화면(`ui/conversion`)은 이 레인 범위 밖이며 보류 중이다.

## 미검증·미구현

- 실제 Jira 사이트 쓰기, Forge `asUser` 동작, 댓글·이슈 속성 저장, JQL 속성 검색, 응답 유실 실측은 검증하지 않았다. 모두 가짜 Jira 결과다.
- UI(게시 확인 화면, 승인 카드, 복사 버튼)는 이 레인 범위 밖이며 보류 중이다. `followUpView`가 화면 상태를 제공한다.
- 승인 인박스(`ApprovalVerifier`)와 정책(`PolicyDecider`)은 병렬 레인 구현을 기다린다. 승인은 초안 버전과 페이로드 해시에 묶여야 한다.
- 후속 초안 저장소와 수신자 표시명 조회는 미구현이다. 표시명이 없으면 "Hi"로 시작한다.
