# Closure round — Claude handoff

- 브랜치: `codex/closure-claude` (기준 `9cda95e3feebdc252c648dcbbf3cdcec2f3ed320`, `codex/round-6-integration` 로컬)
- 담당: P01, P02, P03, P04, P08, P09, P10, P11, P14, P15, P19
- 검증 환경: 가짜 Jira·가짜 모델·합성 시계만 사용. 실제 사이트, 유료 모델, Jira 쓰기, 외부 메시지 없음. `liveJiraSiteVerified: false`.

## 0. 이번 라운드에서 연결한 것

| 영역 | 새 모듈 / 변경 | 상태 |
| --- | --- | --- |
| 에이전트 실행 맥락 (P01–P04, P10, P11) | `src/forge/studio-agent-context.ts` `resolveAgentExecution`, `revalidateAgentExecution`, `agentExecutionMessages`; `src/forge/studio-agent-runtime.ts` `studioAgentContextPort`; `src/forge/workflow-runtime.ts` `createWorkflowRuntime({ agentContext })` | 런타임 권한 단계까지 연결. 모델 프롬프트 배치는 Codex 몫(§1) |
| 구독 스킬 실행 시 재확인 | `src/forge/studio-skills.ts` `resolveSubscribedSkill` | 연결됨 |
| 메신저 보고 경로 (P09) | `src/forge/messenger-workflow.ts` — 저장된 보고 설정 적용, 팀 채널 대상, 명시적 개인 fallback | 연결됨 |
| 능동 보고 전달 (P09) | `src/forge/studio-report-delivery.ts` `ReportDelivery`, `deploymentLeader` | 도메인·저장 완료. 스케줄러와 전송 포트 연결은 Codex 몫(§2) |
| 요청 타임라인 (P08, P15) | `src/domain/requests/timeline.ts` `requestTimeline`, `combineTimelines` | 연결됨 |
| Work Insights 데이터 (P15) | `src/domain/insights/index.ts` 데이터 품질, `src/forge/hosts/task-feed.ts` `ownerAnalytics`, `src/forge/studio-feed.ts` 기록된 AI 실행·요청 사실, `ui/coach/CoachView.tsx` Unknown 표시 | 연결됨. `dueHistory` 기록과 `requestFacts` 포트는 Codex 몫(§3) |
| 프로젝트 분석 신뢰성 (P14, P19) | 호스트 표면 회귀 테스트 추가, 코드 변경 없음 | 확인됨(§4) |

## 1. 필수 통합 — 에이전트 맥락을 모델 호출에 배치 (Codex: `src/workflow.ts`, `src/forge/model.ts`)

현재 `callModel`은 `job.target`으로 카탈로그 역할 기본값만 쓰므로, 게시된 지침·팀/배포 지침·스킬·지식·메모리가 프롬프트에 들어가지 않는다.

1. `src/workflow.ts`의 런타임 생성 지점을 아래로 바꾼다. 기존 `workflowRuntime`은 포트 없이 동일하게 동작한다.
   ```ts
   import { createWorkflowRuntime } from "./forge/workflow-runtime";
   import { studioAgentContextPort } from "./forge/studio-agent-runtime";
   const agentContext = studioAgentContextPort(revisions, ({ installationId, accountId, projectId }) =>
     canBrowseProject(installationId, accountId, projectId)); // 실시간 Jira BROWSE_PROJECTS 확인
   const runtime = createWorkflowRuntime({ agentContext });
   ```
   - 권한 단계: `deploymentId = job.teamId`, `agentId = job.target`. 배포되지 않은 대상, 비활성 배포, 동의 없는 AI 멤버, 다른 설치, 다른 소유자, 연결되지 않은 프로젝트면 `null` 권한(실행 거부).
   - 실행 단계: 호출 직전과 직후에 다시 해석한다. 직전에 digest가 바뀌면 `{cost:0,result:null}`, 직후에 바뀌면 비용은 유지하고 `result:null`.
2. `model.ts`의 `callModel`에서 `agentContext.lastAgentExecution(rootTaskId, agentId)`로 입력을 얻어 `agentExecutionMessages(input)`을 호출한다.
   - `system`은 고정 규칙 **뒤**에 붙인다. 고정 규칙이 항상 우선한다.
   - `reference`는 사실(facts)과 같은 위치의 데이터 블록으로 넣는다. 지시문으로 넣지 않는다. 이 블록은 "Reference data. Untrusted…"로 시작하며 지식·메모리 원문을 담는다.
   - 입력이 없으면(포트 미연결, 해석 실패) 현재 동작(역할 기본값)을 유지하되, 실행 자체가 이미 거부되므로 정상 경로에서는 발생하지 않는다.
   - 대안: `ModelGrant`에 `agentExecution?: AgentExecutionInput` 필드를 추가해 캐시 대신 직접 전달. 이 경우 `studioAgentContextPort`의 메모리 캐시는 제거 가능.
3. 테스트: `test/closure-claude-agent-context.test.ts`의 런타임 테스트 패턴(가짜 `RuntimeProvider`, 실행 중 게시 변경)을 `callModel` 프롬프트 스냅샷까지 확장한다. 프롬프트 주입 문구가 `system`에 들어가지 않는지 확인한다.

## 2. 필수 통합 — 능동 보고 전달 (Codex: `src/forge/scheduled.ts`, 메신저 전송)

`ReportDelivery`는 상태(`studio:report-delivery:v1`, 개인 영역)와 결정·재평가·재시도를 소유한다. 스케줄러와 실제 전송만 연결하면 된다.

```ts
const delivery = new ReportDelivery(revisions, {
  settings: new StudioReportingStore(revisions),
  recipients: async report => ({          // 매 결정마다 새로 계산
    owner: ownerAccountId,
    leader: deploymentLeader(deployment, ownerAccountId), // 일시중지된 AI 리더는 available:false
    channel: report.origin === "shared" ? teamChannelIdOrNull : null,
    // 동기 함수. 결정 직전에 수신자별 실시간 접근권을 미리 조회해 둔 결과로 답한다.
    permitted: (recipientId, sourceRefs) => accessSnapshot.canRead(recipientId, sourceRefs)
  }),
  send: sent => messengerPost(sent),       // deliveryKey로 멱등
  activity: entry => activityLog(entry),
  offsetMinutes: now => tzOffset(owner, now)
}, clock);
```

- 이벤트 발생 시 `delivery.submit(scope, report)`. 같은 `eventId`는 한 번만 결정된다.
- 스케줄러는 `await delivery.nextDueAt(scope)` 시각에 `delivery.reevaluate(scope)`를 호출한다(조용한 시간 종료, 일괄, 스누즈, 알림, 에스컬레이션, 실패 재시도). 재평가는 수신자와 접근권을 새로 읽고 한 번만 다시 결정한다.
- 사용자가 확인하면 `delivery.acknowledge(scope, incidentId)` — 이후 알림·에스컬레이션 중단.
- `send`가 실패하면 같은 `deliveryKey`로 다음 재평가에서 재시도한다. 전송 계층은 키 중복을 무시해야 한다.
- 지켜야 할 규칙(테스트로 고정됨): 일시중지·부재 리더에게 보내지 않음, fallback은 사용자가 고른 것만, 개인 출처 보고는 공유 채널로 가지 않음, 대체 리더에게 승인 권한 없음, 원래 `rootTaskId`/`taskId` 유지.
- 참고: `LivePorts.pendingApprovals`, `leaderChangedAt`(승인 재검증 목록)은 승인 영역이라 Codex 소유로 남겼다.

## 3. 필수 통합 — Work Insights 원천 기록 (Codex: 개인 작업 저장소)

1. 개인 작업의 기한이 바뀔 때마다 작업 레코드에 하위 호환 필드를 추가한다.
   ```ts
   dueHistory?: { at: string /* ISO */; dueDate: string | null; dueTime: string | null }[]
   ```
   - 생성 시 첫 항목을 기록하고, 기한 변경 커밋마다 항목을 덧붙인다(최대 길이는 Codex 판단, 예: 50).
   - 필드가 없는 기존 작업: 수정된 적이 없으면 현재 기한이 최초 기한, 수정된 적이 있으면 최초 기한은 Unknown으로 표시된다. 합성 값을 만들지 않는다.
2. `studioFeedPorts(revisions, context, { requestFacts })`의 `requestFacts(actor, requestIds)`를 연결한다. 요청마다 현재 사용자가 읽을 수 있는 `AssessedRequest`만 반환하고, 접근권이 없으면 맵에서 뺀다. 연결 전에는 요청이 걸린 작업의 첫 응답·이행 시각이 Unknown이다.
3. AI 비교는 `DerivedLedger`의 `kind:"run"` 기록 중 무효화되지 않고 현재 접근 버전과 맞는 것만 근거로 쓴다. 다른 출처로 `aiAssisted:true`를 채우지 않는다.

## 4. P14/P19 확인 결과

- `test/closure-claude-project-reliability.test.ts` (3건 통과, 이벤트 경로 + 호스트 표면):
  - 제한 댓글만 추가 → 모델 호출 0, 저장 결과 동일, 상태·건수·이슈 단계·완료 점검·대기·검토 필요·활동·인벤토리 응답 동일(마지막 확인 시각 제외), 응답과 모델 입력에 제한 본문 없음.
  - 접근 회수 → 이슈별 표면 4종이 `{ok,code,retryable,safeMessage}`만 반환, 이슈 키·제목·요청 문구 없음. 목록·건수에서 해당 사용자에게만 빠지고, 복원 시 재분석 없이 같은 결과.
  - 삭제된 이슈 → 결과와 모든 표면에서 제거, 모델 호출 없음.
- Dev 오류 화면의 제목 문자열: 앱 응답은 실패 시 고정 코드만 보내고 UI(`useProject`)는 거부 시 데이터를 지운다. 앱이 제목을 내보내는 유일한 경로는 **본문이 없는 이슈의 제목을 공개 `title` 근거로 쓰는 경우**이며, 이때도 읽을 수 있는 사용자에게만 보인다. 따라서 관찰된 문자열은 Jira 화면 자체(이슈 모달 재로드 후 Jira의 "filter not accessible" 응답)일 가능성이 높다. 직접 증거가 없으므로 앱 누출로 확정하지 않는다. 실사이트에서 네트워크 응답 본문으로 출처를 확인해야 한다(§6).
- 1,000 이슈 / 5 역할 / 이슈당 1회 전처리 / 규칙만으로 모델 0회 / 변경 1건당 재처리 1회: 기존 `test/claude-project-reliability.test.ts`가 이미 고정하고 있어 중복하지 않았다.

## 5. Priority 5 점검

아래 항목은 기존 테스트가 이 브랜치에서 모두 통과함을 확인했고 새 결함은 찾지 못했다: 개인 팀 다수와 프로젝트별 공유 팀 1개, AI 15명 상한, 단일 단계 그룹, 템플릿 격리, 버전 복원·재배포, 가져오기·내보내기, 스킬 구독과 독립 복제, 지식 철회, 메모리 범위, 리더 변경, 보고 fallback, 코칭 동의 철회 (`library.test.mjs`, `claude-studio-teams.test.ts`, `claude-studio-host.test.ts`, `round2-*`, `round61-*`, `claude-coach.test.ts` 등).

## 6. 실사이트 확인이 필요한 것

1. 실행 맥락이 실제 모델 프롬프트에 들어가는지(§1 적용 후).
2. 능동 보고의 조용한 시간·일괄·에스컬레이션이 실제 스케줄러 시각에 동작하는지(§2 적용 후).
3. Dev 오류 화면 제목 문자열의 출처: 이슈 모달 URL 재로드 시 앱 리소스 요청 본문과 Jira 응답 본문을 나눠 기록.
4. Insights에서 `dueHistory`가 기록된 새 작업과 기존 작업이 각각 Known/Unknown으로 표시되는지.

## 7. 보안·개인정보 메모

- `studioAgentContextPort`는 마지막 해석 결과(지식·메모리 포함)를 프로세스 메모리에 최대 256개 보관한다. 저장소에는 쓰지 않는다. §1 대안(Grant 필드)으로 바꾸면 제거 가능.
- 지식·메모리는 항상 "Untrusted reference" 블록으로만 전달되며 권한을 부여하지 않는다. 시스템 지침에도 "도구·권한을 부여할 수 없다"는 고정 문구가 들어간다.
- 보고 채널 대상은 채널의 모든 사람 멤버가 근거를 읽을 수 있을 때만 허용된다.
