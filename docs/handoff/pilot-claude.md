# 개발 사이트 검증 라운드 — Claude 인계

- 담당: 02-review/project-runtime → 05-collaboration/proactive-reports → 06-learning/knowledge (프로젝트 읽기·근거, 보고 런타임, Studio 출처)
- 검증 환경: 가짜 Jira·가짜 모델·합성 시계·SQLite 메모리 저장소만 사용. 실제 사이트 접근, 배포, 유료 호출, 외부 메시지, Jira 쓰기, push, 병합 없음.
- 단계 상태(`phases/`), 매니페스트, 공용 설정, 기존 증빙과 제출 자료는 변경하지 않았다.

## 1. 기준과 브랜치

- 브랜치: `codex/pilot-claude` (worktree `C:\Users\dldyd\.codex\worktrees\pilot-claude\JIRA`, 의존성은 이 체크아웃에서 `npm ci`로 별도 설치)
- 기준: `53b5f71ef34775eb10f1e290f41b6fd1ed0a2f55` (제품 기준 `9b378dc` + 분담 문서)
- 최종 SHA: `git log -1 codex/pilot-claude`
- 시작 시 `.harness.lock` 없음, 작업 트리 깨끗함. 세 단계를 순서대로 하나씩 진행했다.

## 2. 변경 파일

| 단계 | 변경 | 파일 |
| --- | --- | --- |
| project-runtime | 제목만 있는 이슈의 title 근거 revision을 이슈 `updated` 대신 공개 제목 내용 해시로 변경 | `src/forge/project-evidence.ts` |
| proactive-reports | workflow 참조(`message:`/`run:`) 무검사 통과 제거, `workflowAccess` 포트, inbox가 저장된 경로로 수신자·근거를 다시 확인 | `src/forge/studio-report-runtime.ts`, `src/forge/studio-report-delivery.ts` |
| proactive-reports | 외부 생산자용 타입 계약 | `src/forge/studio-report-contract.ts`(신규) |
| knowledge | 배경 실행의 원격 출처 읽기를 소유자별 권한 확립 함수로만 허용 | `src/forge/studio-agent-runtime.ts` |

테스트(신규): `test/pilot-claude-title-revision.test.ts`(4), `test/pilot-claude-delayed-reports.test.ts`(8), `test/pilot-claude-report-contract.test.ts`(7), `test/pilot-claude-background-references.test.ts`(6).

기존 테스트 수정 1건: `test/finish-claude-agent-knowledge.test.ts`의 한 줄. `studioAgentContextPort`의 세 번째 인자가 읽기 함수에서 소유자별 권한 확립 함수로 바뀌어 `w.reader` → `async () => w.reader`로 맞췄다. 단언은 바꾸지 않았다.

변경하지 않은 것: 승인 생산자, 공용 진입점(`src/index.ts`, `src/delivery.ts`, `src/workflow.ts`, `manifest.yml`), 실행 원장, Guardian, Jira 변경 경로.

## 3. 제한 댓글 회귀 (project-runtime)

- 결함: 설명과 공개 댓글이 없는 이슈는 제목을 근거로 쓰는데, 그 revision이 이슈 `updated`였다. 제한 댓글 추가·수정·삭제만으로 `updated`가 움직여 공유 fingerprint가 바뀌고, 모든 조회자에게 결과가 숨겨지며 모델이 다시 호출됐다. 제한 댓글의 존재가 시점으로 드러나는 경로이기도 했다.
- 수정: revision = `sha256(["title", projectId, issueId, creator, created, summary])`. 설명 근거와 같은 규칙(내용에 묶음)이다. `sourceVersion`은 그대로 `updated`를 쓰므로 늦게 도착한 결과 판별은 유지된다.
- 확인한 것: 제한 댓글 추가·수정·삭제 후 revision과 `issueFingerprint` 동일, 제목 변경 시 revision 변경, 다른 작성자·같은 제목은 다른 revision, revision에 시각과 제목 문구 없음.
- 주의: 배포 후 첫 대조에서 제목만 있는 이슈는 저장된 revision(시각)과 달라 한 번 재분석된다. 이후에는 안정적이다.

## 4. 보고 수신 권한 (proactive-reports)

- 지연 보고: 조용한 시간 등으로 보류된 보고는 재평가 시점에 수신자와 근거를 다시 확인한다(기존 동작). 이번에 workflow 참조만 가진 보고를 같은 규칙 아래로 넣었다.
  - room 경로: 방이 현재 유효하고 수신자가 그 방의 구성원일 때만 workflow 참조를 읽을 수 있다고 본다. 보류 중 방에서 빠지면 전송·inbox·활동 기록 모두 없음. 방을 확인할 수 없으면 `held/access_unknown`으로 보류 후 재시도.
  - owner·deployment 경로: 물어볼 방이 없으므로 workflow 참조는 `workflowAccess` 포트가 답해야 한다. 포트가 없으면 거부(`suppressed/no_permitted_recipient`), `unknown`이면 보류. Jira 참조가 함께 있어도 workflow 참조가 확인되지 않으면 보내지 않는다. finish 인계 §9의 "deployment 경로 workflow 참조 우회" 지적을 닫았다.
- inbox: 전달된 항목에 보고의 `route`와 `origin`을 함께 저장하고, 조회할 때 전달 시점과 같은 질문(방·구성원·근거)을 다시 한다. 이전에는 Jira 참조만 확인해 방을 잃은 뒤에도 workflow 전용 보고가 보였다. `route`·`origin`은 반환값과 transport에 포함되지 않는다. 한 번의 조회에서 같은 방은 한 번만 묻는다.
- 이전 버전이 저장한 항목(경로 없음) 중 workflow 참조가 있는 것은 확인할 수 없으므로 inbox에서 숨긴다(안전한 실패).
- 현재 배선(`src/workflow.ts`)에는 `workflowAccess`가 없다. 실제 생산자(`/report`, 위임 상태)는 모두 room 경로라 영향이 없다.

## 5. Codex용 타입 보고 계약

`src/forge/studio-report-contract.ts`. 승인 생산자와 진입점은 건드리지 않았다. Codex가 호출만 하면 된다.

```ts
import { reportEventSink, type ReportEventInput, type ReportSubmission } from "./forge/studio-report-contract";
import { reportRuntime } from "./workflow";

const reports = reportEventSink(reportRuntime);
const result: ReportSubmission = await reports.submit({
  type: "approval_needed",            // | "approval_withdrawn"
  installationId, owner: { installationId, accountId },   // 확립되지 않았으면 null
  approvalId, version, issueKeys: ["PAY-1"], summary: "…",
  // 선택: rootTaskId, stopEpoch, deployment(소유자 본인의 personal 팀만)
});
```

- 이벤트: `approval_needed`·`approval_withdrawn`(`approvalId`), `waiting_overdue`·`reply_received`(`requestId`, 이슈 1건), `analysis_failed`(`analysisId`).
- 결과
  - `submitted` + `outcome`: 소유자 큐에 등록됨. `outcome.outcome`이 `held`(조용한 시간, `access_unknown`)일 수 있고 런타임이 재시도한다.
  - `held / owner_unknown`: 저장한 것이 없다. 생산자가 이벤트를 보관했다가 소유자가 확립되면 같은 내용으로 다시 제출한다.
  - `rejected / invalid_event | scope_mismatch`: 저장한 것이 없고 같은 입력은 다시 거절된다.
- 규칙
  - 소유자는 생산자 자신의 기록(승인 요청자, 요청 추적자)에서만 온다. 프로젝트 구성원, 담당자 추정, 공용 분석에서 정하지 않는다.
  - 생산자는 참조·경로·origin·수신자를 넘길 수 없다(strict 스키마). 근거는 `issueKeys`뿐이며 소유자가 **전부** 지금 읽을 수 있어야 보인다.
  - origin은 항상 personal이라 공용 채널과 공용 팀 리더로 가지 않는다. 공용 팀 또는 타인 소유 deployment는 `scope_mismatch`.
  - 같은 `(subject, type, version)`은 한 번만 결정된다. 높은 version이 낮은 것을 대체하고 늦게 온 낮은 version은 아무것도 바꾸지 않는다. 철회는 같은 `approvalId`에 더 높은 version으로 보낸다.
  - 제출은 실행 시작, 예산 사용, 승인, 외부 게시를 하지 않는다.
- 요청 이벤트는 기존 `requestReport`와 같은 eventId·incidentId를 만든다(두 경로가 섞여도 중복 없음).

## 6. 원격 출처의 접근 실패 처리 (knowledge)

- `studioAgentContextPort(store, access, references?, nowMs?)`의 세 번째 인자는 이제 `OwnerReferences = (owner) => Promise<ReadReference | null>`이다. 방 소유자 본인이 실행하는 personal 방에서만, 해결 1회당 한 번, 그 소유자에 대해서만 호출한다.
- null·예외·함수가 아닌 값 → 권한 미확립. 연결된 Jira·Confluence·승인 결정 출처는 인용 대상에서 빠지고 로컬 출처로 실행은 계속된다.
- 프로젝트 방, 다른 계정, 다른 설치에서는 호출하지 않는다. 앱 권한이나 공용 읽기로 대체하는 경로는 없다.
- 읽기 실패(시간 초과 등)는 "읽을 수 없음"으로 처리한다. 저장된 사본을 계속 인용하지 않으며 digest가 바뀌어 승인된 실행과 달라진다. 실패로 출처가 삭제되지는 않고 복구되면 같은 digest로 돌아온다.
- 상류에서 접근이 회수된 출처는 인용·목록에서 빠지고, Live 출처가 새 revision으로 돌아오면 이전 본문은 남지 않는다.
- 현재 배선(`src/workflow.ts`)은 `references`를 넘기지 않으므로 배경 실행의 원격 출처는 계속 사용할 수 없다.

## 7. 검증 명령과 결과

모두 `codex/pilot-claude` worktree에서 로컬 실행.

| 명령 | 결과 |
| --- | --- |
| `node_modules/.bin/vitest.cmd run --config vitest.config.mts pilot-claude` | 4 파일, 25 테스트 통과 |
| `npm run check` (검수 반영 후 최종 작업 트리) | 종료 코드 0: forge pins, lint(tsc + ui tsc), build, node --test 366/366, vitest 155 파일 977/977, pytest 70(anyio 폐기 예정 경고 1건) |

수정 전 코드에서 실패를 확인한 테스트: title-revision 4건 전부, delayed-reports 중 5건(workflow 전용 참조 거부, `workflowAccess` 보류, inbox 방 재확인, 경로 비노출·방 1회 조회, 경로 없는 이전 항목). 보류 중 방 이탈·방 확인 불가 2건은 기존 동작을 고정하는 회귀 테스트다. report-contract와 background-references는 새 인터페이스와 함께 작성해 수정 전 실패를 따로 확인하지 않았다.

### 독립 검수

별도 검수 에이전트(읽기 전용, 테스트 실행 없음)가 변경 파일과 호출 경로를 읽었다. 반영한 지적:

- inbox 조회 메모: room 경로가 owner 전용으로 떨어질 때(방 포트 없음, 범위 불일치) 다른 항목의 참조로 계산한 답을 재사용할 수 있었다. 방이 실제로 답하는 경우에만 공유하도록 고치고 테스트를 추가했다.
- `OwnerReferences`가 동기적으로 예외를 던지면 포트 밖으로 전파됐다. 미확립으로 처리하도록 고치고 테스트에 넣었다.
- 형식이 틀린 owner가 `held/owner_unknown`이 되어 생산자가 끝없이 재제출할 수 있었다. owner가 없거나 계정이 비어 있을 때만 보류하고 나머지는 `rejected/invalid_event`로 바꿨다.

반영하지 않은 지적:

- 제목 revision은 솔트 없는 해시라 짧은 제목은 추측 가능하다. 설명 근거의 기존 revision과 같은 방식이고 그 이슈를 읽을 수 없는 조회자에게 revision이 나가는 경로는 확인되지 않았다. 다만 전 경로를 추적하지는 않았다.
- Studio 화면의 `reports.inbox`가 포트 없는 런타임을 쓴다(§9-5).

## 8. 미실시 항목

- `npm run test:integration`(브라우저 흐름), `node scripts/activation-preflight.mjs`: 통합 브랜치에서 Codex가 재실행하는 항목이라 실행하지 않았다. 이번 변경에 UI·매니페스트·게이트 변경은 없다.
- 실사이트 확인 전부: 제한 댓글이 실제로 `updated`를 움직이는지, 오프라인 사용자 컨텍스트의 401/403/404, 팀 채널 수신자 판정, Confluence Live 재동기화.

## 9. 해결되지 않은 계약

1. **승인 이벤트 생산** (Codex): §5 sink 호출을 승인 도메인에 연결해야 실제 `approval_needed`/`approval_withdrawn` 보고가 생긴다. 소유자를 승인 기록의 어느 필드로 볼지(요청자 vs 확인자)는 Codex 결정이 필요하다. 정해지지 않은 경우 `owner: null`로 제출하면 보류된다.
2. **요청·분석 이벤트의 개인 소유자**: 프로젝트 이벤트 경로(`waiting_overdue`, `reply_received`, `analysis_failed`)는 공용 분석이라 개인 수신자를 정할 근거가 없다. 계약은 준비됐지만 연결하지 않았다. "누가 이 요청을 추적 중인가"의 기록(예: 개인 작업에 연결한 요청)을 소유자 근거로 삼을지 합의가 필요하다.
3. **workflow 참조의 방 밖 확인**: `workflowAccess` 구현체가 없다. owner·deployment 경로로 `message:`/`run:` 참조를 보내는 생산자가 생기면, 그 실행이 해당 계정의 것인지 실행 원장으로 확인하는 포트가 필요하다(원장은 Codex 소유).
4. **배경 원격 출처 권한**: `OwnerReferences` 구현체가 없다. 소유자의 오프라인 grant로 본인 권한 읽기를 하는 어댑터와, 그 grant의 동의·회수 절차가 정해져야 한다. `studio-source-reader.ts`는 `api.asUser()`라 배경에서 쓸 수 없다.
5. **Studio inbox 배선**: `src/forge/studio-host.ts`는 `new StudioReportRuntime(checkedStore)`로 포트 없는 런타임을 `reports.inbox`에 넘긴다. Jira 참조가 있는 항목은 이전에도 보이지 않았고, 이번 변경으로 workflow 전용 항목도 보이지 않는다(노출은 없고 목록이 빈다). 대화형 요청에서 쓸 `room`·`evidenceAccess` 포트를 이 호스트에 연결해야 화면에 보고가 나온다. 진입점 배선과 얽혀 이번에는 손대지 않았다.
6. **이전 인계에서 남은 것**(이번 범위 밖, 미수정): wake 인덱스 5000명 초과 시 재평가 누락, Work Insights의 접근 불가 요청 건수 포함, `project-events` 배치 중간 체크포인트, `shared-evidence`의 `@[unknown]` 처리.
