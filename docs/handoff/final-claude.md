# Final 구현 인계 — Claude (`codex/final-claude`)

기준 커밋 `645c4dd`. 담당 요구사항 P01–P04, P08–P11, P14, P15, P19. 이 문서는 Codex가 공용 파일에서 연결해야 하는 인터페이스와 병합 시 주의점만 적는다. 통합 브랜치에는 병합하지 않았다.

## 1. Codex가 연결해야 하는 것

### 1.1 Waiting On 상세 (P14) — `ui/shell/App.tsx`

Overview의 대기 항목 경로는 `/waiting/{requestId}` 이고 `requestId` 형식은 `issueId/sourceId#unit` 이다. 현재 App.tsx는 이 경로를 목록으로만 보낸다.

```tsx
import { WaitingOnDetail } from "./ProjectPages";
// route === `/waiting/${id}` 일 때
<WaitingOnDetail requestId={decodeURIComponent(id)} onClose={() => navigate("/waiting")} />
```

- `WaitingOnDetail({ requestId, call = hostCall, onClose })` 는 `project.call` 의 `waitingOn.detail { requestId, timeZone? }` 를 호출한다. 서버가 열람자의 이슈·댓글 접근권을 다시 확인하며, 응답 전에는 요청 내용을 그리지 않는다.
- Jira 상태, 회신 연결, Docket 판정(이행)을 서로 다른 세 사실로 표시한다. 철회된 승인은 근거에서 제외되고 그 사실이 표시된다.
- 타입: `WaitingDetailData`, `WaitingDetailAction`, `DETAIL_ACTIONS`. 표시만 필요하면 `WaitingDetailView` 를 쓴다.

### 1.2 보고 정책 (P08) — Messenger 실행 경로

`messenger-workflow.ts` 는 지금 `channel: accountId, fallback: accountId` 로 고정 전달한다. 저장된 설정을 따르려면 다음 계약을 사용한다 (`src/domain/reports.ts`, `src/forge/studio-reporting.ts`).

```ts
const { settings } = await new StudioReportingStore(revisions, nowMs).get(personalScope);
const decision = decideReport(settings, subject, recipients, { now, offsetMinutes });
// decision.action: 'deliver' | 'hold' | 'activity_only' | 'suppress'
// 실제 전송 직전에 반드시 다시 확인한다.
if (decision.action === "deliver" && confirmDelivery(decision, subject, recipients)) send(decision.recipientId);
```

- `ReportRecipients.permitted(recipientId, sourceRefs)` 에 수신자의 **현재** 접근권 조회를 넣어야 한다. 결정 시점과 전송 시점에 각각 호출된다.
- `ReportRecipients.leader.available` 은 배포 기록의 `effectiveLeader`(아래 1.4)에서 만든다. 리더가 없거나 일시 중지면 `decision.fallback` 이 채워지며 이 값을 사용자에게 보여줘야 한다(조용한 대체 금지).
- `decision.activity === true` 이면 활동 기록을 남긴다. `action === 'hold'` 는 `deliverAt` 에 다시 평가한다(묶음 전송, 방해 금지 시간, 다시 알림, 상향 보고). 시간 기반 재평가 트리거는 Codex 쪽 스케줄러가 필요하다.
- 기존 `routeReport` 를 계속 쓰는 경로는 `toReportPolicy(settings, base)` 로 정책을 변환할 수 있고, 결과의 `notes`(logged/fallback/unroutable)를 활동 기록으로 남기면 된다.

### 1.3 에이전트 실행 컨텍스트 (P01, P09–P11) — 실행 호스트

정의·스킬·지식·메모리는 저장과 관리까지만 연결되어 있고 실행 호스트가 읽지 않는다. 읽기 계약은 `src/forge/studio-agent-context.ts` 이다.

```ts
const ctx = await assembleAgentContext(host, personalScope, actor, { agentId, projectId, withoutMemory }, browse, readReference);
```

- 개인 범위의 소유자만 호출할 수 있다. 게시된 버전만 반환하고, 기본+장착 스킬은 합쳐 20개를 넘지 않는다.
- 프로젝트 메모리는 `projectId` 가 있고 소유자가 지금 그 프로젝트를 열 수 있을 때만 포함된다.
- `ctx.trust` 가 각 부분의 신뢰 수준을 표시한다. `knowledge` 는 `untrusted_data` 이므로 지시로 취급하면 안 된다. `ctx.grants` 는 항상 빈 배열이며 이 컨텍스트로 권한이 늘지 않는다.
- P16–P19의 최초 업무 ID·예산·제한은 호출하는 실행 호스트가 그대로 유지해야 한다.

### 1.4 리더 변경과 대기 중 승인 (P04) — 승인 호스트

- `TeamDeployment` 에 `leaderSuspended`, `effectiveLeader`(`"user" | "ai" | "none"`), `leaderChangedAt` 이 추가되었다. 승인 요청 라우팅은 `leaderMode` 대신 `effectiveLeader` 를 봐야 한다.
- `studio-host.ts` 는 `LivePorts.pendingApprovals` 를 넘기지 않는다(승인 저장소가 Codex 소유). 연결하려면 `liveOperation(..., { reporting, pendingApprovals: deploymentId => 승인 호스트 조회 })` 로 넘긴다. 넘기지 않아도 승인은 삭제되거나 새 리더에게 상속되지 않는다. 승인 호스트는 `leaderChangedAt` 이전에 요청된 승인을 재검증 대상으로 처리하면 된다.

**필수 패치 — `src/forge/rooms.ts:91`.** 지금은 리더 일시 중지가 저장만 되고 대화방 권한에는 반영되지 않는다. 화면은 "일시 중지 전에 요청된 승인은 다시 확인해야 한다"고 안내하므로 이 패치가 들어가야 문구가 사실이 된다.

```ts
import { effectiveLeader } from "../domain/deployments/types.js";
const leaderId = effectiveLeader(dep) === "ai" && dep.leaderAgentId && selected.has(dep.leaderAgentId)
  ? dep.leaderAgentId : undefined;
```

재배포는 같은 AI 리더가 유지되면 일시 중지 상태를 그대로 이어받는다.

보고 정책도 같다. 1.2의 연결 전까지 저장된 보고 설정은 "Try a report" 미리보기에만 쓰인다. 상향 보고는 최초 발생 시각 기준으로 한 번만 일어나며, 전송 후 `ReportSubject.escalated = true` 를 넘겨야 한다.

### 1.5 Work Insights 데이터 (P15) — 작업 피드

`src/forge/studio-feed.ts` 의 표본에는 `requestedAtMs`, `firstResponseAtMs`, `fulfilledAtMs`, `dependencyKey`, `aiAssisted` 값이 없다(피드 항목에 해당 필드가 없음). 따라서 실제 화면에서는 회신 대기·반복 병목·AI 지원 비교가 항상 "표본 없음"으로 나온다. `personalTaskFeed` 항목에 이 값이 추가되면 `studio-feed.ts` 한 곳에서 채우면 된다. 계산과 표시는 이미 구현되어 있다.

## 2. 병합 시 주의

- `ui/shell/StudioRoutes.tsx` 를 수정했다. 허용 목록에도 금지 목록에도 없는 파일이다. 변경은 추가뿐이다: 새 작업의 클라이언트 메서드, 그리고 `callStudio` 가 실패 시 `Object.assign(new Error("Studio request refused"), { code })` 를 던지도록 한 것. Codex가 같은 파일을 고쳤다면 `studioClient` 객체에서 줄 단위 충돌이 날 수 있다.
- `src/forge/studio-resolvers.ts` 의 `ApiErrorCode` 에 `DUPLICATE_NAME`, `LIMIT_REACHED` 를 추가했다.
- `src/domain/reports.ts` 의 `routeReport` 결과에 `notes` 필드가 추가되었다(기존 필드는 그대로).
- `src/domain/deployments/types.ts` 의 새 필드는 모두 선택 필드라 기존 저장 기록과 호환된다.
- 새 studio 작업 이름: `studio.groups`, `studio.export`, `studio.import`, `studio.projects`, `studio.leadership.suspend`, `reports.settings.get|save|preview`, `reports.snooze`, `memory.search`, `memory.history`, `coach.settings`, `coach.brief`. `memory.decide` 는 `expiresInDays` 를 받는다. 새 project 작업: `waitingOn.detail`, `activity.detail`.
- `src/index.ts`, `interactive.ts`, `action-policy.ts`, 승인·Jira 작업 호스트, 실행 호스트, Guardian, 원장, `App.tsx`, `Destinations.tsx`, `PersonalPages.tsx`, `WorkView.tsx`, `ui/overview/`, `ui/messenger/`, `test/final-local-*`, 매니페스트와 패키지 파일은 건드리지 않았다.

## 3. 검증 방법

```powershell
npm run check
node test/claude-ui-browser.mjs
```

`claude-ui-browser.mjs` 는 `npm run build` 뒤에 실행한다. 로컬 Chrome에서 빌드된 UI를 실제 studio 작업과 메모리 저장소에 연결해 확인한다. Jira는 스텁이고 모델은 호출하지 않는다.
