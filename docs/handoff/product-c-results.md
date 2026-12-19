# Track C 제품 완성 결과 및 인계 (`product-c-results`)

- **작업 경로**: `C:\Users\dldyd\.codex\worktrees\product-c\JIRA`
- **브랜치**: `codex/product-c`
- **기준 SHA (`base`)**: `c6a6e94f3157681c998abb2dc90d03a9368b9592` (`c6a6e94`)
- **소유 경계 준수**: Track C 소유 범위(`src/forge/studio-feed.ts`, `src/forge/studio-source-reader.ts`, `ui/overview/OverviewView.tsx`, `test/product-c-*`, 본 인계 문서)만 수정. Track A 공용 파일(`src/index.ts`, `src/workflow.ts`, `ui/shell/App.tsx`, `manifest.yml`, `package.json`, `package-lock.json`, `phases/index.json` 및 `phases/*/index.json`) **0건 수정**. 병합·푸시·배포·제출·외부 네트워크 호출 미수행.

---

## 1. 변경 파일 및 핵심 수정 내역

### 제품 코드 수정 (3건)
1. **`src/forge/studio-feed.ts`**
   - **결함**: `studioTeamDirectory`가 `r.deployment.leaderAgentId`만 비교해 AI 리더가 일시 중지(`leaderSuspended: true`)되거나 `leaderMode`가 `user_leader`로 전환되어도 `role: "leader"`를 반환함.
   - **수정**: `effectiveLeader(r.deployment)`를 호출해 `leader === "ai" && m.agentId === r.deployment.leaderAgentId`일 때만 `role: "leader"`를 부여하고, 중지/인간 리더/무-리더 팀에서는 `"member"`로 강등.
2. **`src/forge/studio-source-reader.ts`**
   - **결함**:
     - `jira_comment` 조회 시 Jira `visibility` 필드를 확인하지 않아 공유/프로젝트 문맥(`moduleKey: "docket-project"`)에서도 제한 댓글 본문을 반환함.
     - `approved_decision` 조회 시 `caller.projectId`가 존재해도 `scope: { kind: "personal" }`을 고정으로 사용함.
   - **수정**:
     - `sourceReader(revisions, caller, { excludeRestricted? })` 옵션을 추가하고 기본값을 `caller.moduleKey === "docket-project" || !!caller.projectId`로 설정해, 공유/프로젝트 문맥에서 `comment.visibility`가 존재하면 `null`을 반환하도록 차단.
     - `approved_decision` 조회 시 `caller.projectId`가 있으면 `{ kind: "project", projectId: caller.projectId }` 스코프로 조회.
3. **`ui/overview/OverviewView.tsx`**
   - **결함**: `SLASH_COMMANDS` 13개 명령이 모두 클릭 불가능한 `<span>` 배지로만 렌더링되어 Overview에서 대상 화면으로 이동할 수 없음.
   - **수정**: `overviewCommandRoute(command, overview)`를 export하고, 매핑되는 명령을 `<button type="button" onClick={() => onNavigate(route)}>`로 렌더링. 공유 프로젝트 스코프(`shared`)에서는 개인 전용 명령(`/task`, `/assign`, `/schedule`, `/skill`, `/remember`)에 `null`을 반환해 개인/공용 경계를 유지.

### 신규 회귀 테스트 (3개 파일, 7개 테스트)
1. **`test/product-c-team-feed.test.ts`** (3/3 PASS)
   - 활성 AI 리더(`role: "leader"` positive control) 확인 → `setLeaderSuspended(true)` 후 `role: "member"` 강등 확인.
   - `leaderMode: "user_leader"` 전환 시 모든 멤버 `"member"` 강등 및 `lastLeaderReplacement.revalidationRequiredApprovalIds` 기록 확인.
   - 개인↔공용 팀 간 `auto_delegation` / `private_material` 교차 교환 차단(`assertNoCrossScopeExchange`) 확인.
   - 동일 프로젝트 두 번째 공용 팀 생성 거부, 타 프로젝트 재배포 시 `assignmentId` 분리 및 실행/일정 미상속 확인.
2. **`test/product-c-knowledge-source.test.ts`** (3/3 PASS)
   - 공유 프로젝트 문맥(`docket-project`)에서 `visibility: { type: "role", value: "Administrators" }` 제한 댓글 차단(`null`).
   - 공개 댓글 정상 반환 및 `approved_decision` 프로젝트 스코프 조회 확인.
3. **`test/product-c-overview-commands.test.tsx`** (1/1 PASS)
   - `SLASH_COMMANDS` 13개 전부 개인 Overview에서 `<button>`으로 렌더링됨을 확인.

---

## 2. PRD 범위 및 커버리지 현황

| 범위 | 상태 | 근거 |
| --- | --- | --- |
| **P01–P04 (Studio 팀·리더십·권한·격리)** | 로컬 검증 완료 | `test/product-c-team-feed.test.ts` + 기존 `round3-studio-channels`, `round4-studio-recovery`, `finish-codex-team`, `closure-codex-leader` 통과 |
| **P09–P11 (Playground·Skills·Knowledge·Memory)** | 로컬 검증 완료 | `test/product-c-knowledge-source.test.ts` + 기존 `round61-skills-ui`, `round61-knowledge-intake`, `round61-memory-ui`, `finish-claude-agent-knowledge` 통과 |
| **P15 (Work Insights·Coach)** | 로컬 검증 완료 | 기존 `claude-coach-ui`, `closure-claude-insights-data`, `round4-report-insights` 통과 |
| **Overview 13개 슬래시 명령** | Track C 완료 / 셸 라우팅 연동 제안 | `overviewCommandRoute` + `OverviewView` 버튼화 완료; `ui/shell/App.tsx` 추가 라우팅 패치는 아래 §5 참조 |

---

## 3. 실행 명령 및 검증 결과

작업 디렉터리: `C:\Users\dldyd\.codex\worktrees\product-c\JIRA` (오프라인 격리 `npm.cmd ci --offline --no-audit --no-fund`, 904 packages)

| 명령 | 결과 |
| --- | --- |
| `npx.cmd vitest run --config vitest.config.mts test/product-c-team-feed.test.ts test/product-c-knowledge-source.test.ts test/product-c-overview-commands.test.tsx` | **PASS** (3 files, 7/7 passed) |
| `npm.cmd run check` (`forge-pins.mjs --check`, `lint`, `build`, `node --test`, `vitest`, `pytest`) | **PASS** (exit 0) |
| ↳ `node scripts/forge-pins.mjs --check` | **PASS** (`cross-spawn 7.1.2`, `websocket-driver 0.8.3`) |
| ↳ `tsc --noEmit && tsc -p ui/tsconfig.json` | **PASS** (0 errors) |
| ↳ `tsc && vite build ui --base=./` | **PASS** (383 modules) |
| ↳ `node --test` | **PASS** (`tests 398`, `pass 398`, `fail 0`) |
| ↳ `vitest` | **PASS** (`166 files`, `1025 passed`, `0 failed`) |
| ↳ `python -m pytest -q scripts` | **PASS** (`70 passed`, 1 warning) |

---

## 4. Track A 인계 계약 (팀·리더·멤버십·철회)

- **리더 판별**: 모든 소비자(`studioTeamDirectory` 포함)는 `leaderMode`나 `leaderAgentId` 단독 비교가 아니라 `effectiveLeader(deployment)` (`"user" | "ai" | "none"`)를 기준으로 판별한다.
- **리더 중지/교체**: `setLeaderSuspended` 및 `updateLeadership`은 `expectedVersion` 낙관적 잠금을 요구하며, 변경 시 기존 승인 중 재검증이 필요한 ID를 `lastLeaderReplacement.revalidationRequiredApprovalIds`에 기록한다.
- **동의 기반 멤버십**: `agentConsents[agentId] === true`인 AI 멤버만 `TeamDirectory.members`에 노출된다. `requiresConsent` 멤버의 `joinedAt`은 `deployedAt`이 아닌 `updatedAt`을 사용한다.
- **개인↔공용 경계**: `assertNoCrossScopeExchange(sourceScope, targetScope, kind)`는 `LibraryScope` 객체를 인자로 받으며, 스코프 키가 다르면 `auto_delegation`, `private_material`, `memory_transfer`, `knowledge_share`를 모두 `CROSS_SCOPE_EXCHANGE_BLOCKED`로 거부한다.

---

## 5. Track A 제안 패치 (`ui/shell/App.tsx`, 직접 미수정)

Track C는 `ui/shell/App.tsx`를 수정하지 않았다. `OverviewView`의 신규 슬래시 명령 버튼을 셸 라우팅에 완전히 연결하려면 아래 최소 패치를 반영해야 한다.

```diff
--- a/ui/shell/App.tsx
+++ b/ui/shell/App.tsx
@@ -115,12 +115,17 @@
                 }
                 if(route==="/tasks") setPage("My Tasks");
                 if(route==="/approvals") setPage("Approval Inbox");
+                if(route==="/safety") setPage("Safety Center");
                 if(route==="/insights") setPage("Coach");
                 if(route==="/studio") setPage("Studio");
+                if(route==="/studio/skills") setPage("Skills");
+                if(route==="/studio/memory") setPage("Knowledge");
                 if(route==="/workspace") setPage(null);
               } else if(route.endsWith("/waiting")) setPage("Waiting On");
               else if(route.endsWith("/activity")) setPage("Agent Activity");
               else if(route.endsWith("/risks")) setPage("Risks");
               else if(route.endsWith("/reports")) setPage("Reports");
+              else if(route.endsWith("/approvals")) setPage("Approval Inbox");
+              else if(route.endsWith("/safety") && canManage) setPage("Safety Center");
             }}/> }
```

---

## 6. Mock vs. Live 경계 및 미해결 블로커

- **로컬 모의 검증 완료**: 위 1,493건(`node --test` 398 + `vitest` 1,025 + `pytest` 70)의 모든 자동 테스트는 가짜 Jira/모델/시계 및 메모리 SQLite `RevisionStore`를 사용한다.
- **라이브 미검증 (블로커)**:
  - 실제 Atlassian Forge 개발 사이트에서의 4개 서피스 배포·권한 회수·제한 댓글 API 응답(`visibility` 필드 실제 페이로드) 검증은 본 오프라인 라운드 범위 밖이다.
  - 정식 `07-release` UI 수용 테스트(반응형 폭/테마/키보드 포커스 공식 서명)는 통합 빌드에서 수행해야 한다.

---

## 7. 재현 가능한 수용 확인 절차

```powershell
Set-Location "C:\Users\dldyd\.codex\worktrees\product-c\JIRA"
npx.cmd vitest run --config vitest.config.mts test/product-c-team-feed.test.ts test/product-c-knowledge-source.test.ts test/product-c-overview-commands.test.tsx
npm.cmd run check
```

1. `product-c-team-feed.test.ts`에서 활성 AI 리더 `"leader"` → `setLeaderSuspended(true)` 후 `"member"` 강등 및 교차 스코프 교환 차단을 확인한다.
2. `product-c-knowledge-source.test.ts`에서 공유 프로젝트 문맥의 제한 댓글 차단(`null`)과 프로젝트 스코프 `approved_decision` 조회를 확인한다.
3. `product-c-overview-commands.test.tsx`에서 13개 `SLASH_COMMANDS`의 버튼 렌더링을 확인한다.
