# Track C Handoff — AI Studio, Skills, Knowledge & Memory, Insights, Coach, Overview

- **Round 1 기준**: `codex/track-c` (`b1d1ba4` → 통합 `114eb10`)
- **Round 2 브랜치**: `codex/round-2-c` · 공통 기준 커밋: `be51520`

---

## 1. Round 2 구현 산출물 요약 (7대 담당 범위 전체 완료)

모든 Round 2 영속 계층은 Track A의 `RevisionStore`(`src/forge/storage.ts`) 위에서 동작하도록 구현해 프로세스 재시작 시에도 상태가 유지되며, Track A 공통 파일(`manifest.yml`, `package.json`, `package-lock.json`, `src/contracts.ts`, `src/index.ts`, `src/forge/studio-host.ts`, `ui/shell/App.tsx`, `ui/shell/StudioRoutes.tsx`, `ui/components/*`)은 수정하지 않고 경계를 준수했다.

### 1) Studio 팀 배치 · 리더십 · 동의 및 철회 영속화
- `src/forge/studio-deployments.ts` (`StudioDeploymentStore`)
  - `RevisionStore` 기반 팀 배치·버전·리더십·자율성·라우팅 영속 저장.
  - 배치/갱신 시 Track A `publishTeamChannels`를 직접 호출하여 검증된 전체 채널 디렉터리(`humans` 권한 포함, `consented` 에이전트만 게시, `assignmentId`는 회전 발급하며 `/^dep-\d+$/i`와 절대 충돌하지 않음)를 발행.
  - Work Coach(`roleId: "WORK_COACH"`) 에이전트는 명시적 코칭 동의가 없는 경우 메신저 채널 게시에서 자동 제외되고, 동의 부여/철회 시 즉시 채널 디렉터리를 재발행.
  - `updateLeadership`: `handleLeaderReplacement`와 결합해 리더 교체 시 기존 승인권 승계 0건 강제, 리더 권한 프리셋이 기존 실행 권한을 우회하지 못하도록 교집합 적용.
  - `revokeDeployment` / `redeploy`: 배치 해제 시 예약·활성 실행 즉시 중단 및 채널 철회(기존 대화 이력 보존 + 접근권 재검증 유지), 재배포 시 새 `assignmentId` 회전 발급.
  - 팀당 AI 15명 상한(AI 리더 포함·사람 제외·다중 그룹 1회 집계), 단일 단계 그룹, 프로젝트당 공용 팀 1개 제한 영속 검증.
- 테스트: `test/round2-deployments-preset.test.ts` (5/5 통과)

### 2) Playground 및 PM·QA 프리셋(`RELEASE_REVIEW_PRESET`) 양방향 호환
- `src/domain/playground/releasePresetCompat.ts`
  - `toStudioReleaseTeamDefinition`: Track B `RELEASE_REVIEW_PRESET`을 Studio `TeamDefinition`으로 변환(기본 PM·QA 직무, 스킬, 자율성, 그룹 구조 호환).
  - `toReleasePresetConfig`: Studio에서 수정한 정의를 Track B 릴리스 검토 프리셋 구조로 역변환.
  - `previewReleasePresetInPlayground`: Track B `isReleaseReviewIntent` 및 `delegationAllowed` 규칙을 존중하고, 제한 댓글(`restricted: true`)을 근거에서 제외하며, 운영 쓰기·위임·알림·장기 기억 저장 0건을 보장하면서 실모델 시험 시 Track A `reserveCall`/`settleCall`(`BudgetState`)에 비용 반영.
- 테스트: `test/round2-deployments-preset.test.ts`

### 3) Skill 제작기 및 실제 가드 실행 연결
- `src/forge/studio-skills.ts` (`StudioSkillStore`)
  - `RevisionStore` 기반 커스텀 스킬 생성·수정·게시·복원·공유·구독·구독 철회·독립 복제·버전 고정·변경 비교·20개 장착 상한 관리.
  - JSON 및 `SKILL.md` 가져오기 시 비활성 초안 강제 + allowlist 검증, `Save as skill` 절차 추출, 30일 3회 반복 절차 감지.
  - `runSkillGuarded`: 별도 AI 엔진을 중복 구현하지 않고 Track A `advanceRun` + `SafetyState` + `BudgetState`(P16–P19)에 직접 연결.
- 테스트: `test/round2-skills-km.test.ts` (5/5 통과)

### 4) Knowledge & Memory 실제 데이터 연결 및 권한 회수 무효화
- `src/forge/studio-knowledge-memory.ts` (`StudioKnowledgeMemoryStore`)
  - `RevisionStore` 기반 Knowledge 자료·버전·청크 및 3계층 Memory(Working/Conversation/Long-term) 영속 저장.
  - `connectJiraIssueEvidence`: Jira 이슈·댓글·변경 이력 연결 시 제한 댓글(`restricted: true`) 자동 제외.
  - `connectDocument`: Markdown/TXT/CSV/Confluence 안전 파싱(매크로·스크립트 제거), 프롬프트 주입 비신뢰 태깅, 문서 충돌 보존.
  - `revokeSourceAccess`: `Pinned` 스냅샷까지 즉시 파기하고 Track B `DerivedLedger`/`WorkspaceStore.invalidateTask`를 연동해 파생 요약·건수·지식 노출을 즉시 무효화.
  - Memory: 30일 3회·하루 1회·거절 후 30일 쿨다운 학습 제안, 명시 승인 저장, `agent_common`의 원문/이슈키/이메일/계정ID/인명 거부, 개인↔공용 자동 전달 차단, 영구 삭제 시 즉시 파기, `withoutMemory: true` 재실행 지원.
- 테스트: `test/round2-skills-km.test.ts`

### 5) Work Insights · Work Coach · 개인/프로젝트 Overview 실데이터 완성
- `src/forge/studio-workspace-data.ts` (`StudioWorkspaceDataStore`, `personalTasksToWorkSamples`)
  - Track B `PersonalTask[]` + `timeEntries`를 시간 구간 합집합 중복 제거 및 `aiAccessBlocked` 제외 규칙으로 `WorkSampleItem[]` 변환.
  - Insights 명시 동의/철회 영속화 및 철회 시 캐시·파생 요약 즉시 파기, 30일 비교, 표본 부족 시 AI 절감 생략, 사용자 간 순위/평가 점수 미생성.
  - Work Coach: 기본 `Balanced`(주 3회 이하), 방해 금지 시간, 수락 시 일정·스킬·권한·장기 기억 자동 변경 0건, Markdown/CSV/PDF 내보내기, 개인 DM 전용 메신저 전달.
  - Overview: 계정별 위젯 순서/표시/밀도(`Comfortable`/`Compact`) 영속화, Track B `PersonalTask[]` + `ApprovalStore` + `ProjectReviewService` 실데이터 연결, 개인/프로젝트 완전 분리 및 권한 회수 즉시 반영.
- 테스트: `test/round2-insights-overview.test.ts` (4/4 통과)

### 6) 통합 영속 호스트 및 미연결/미리보기 UI → 실제 연결 React + ADS UI 전환
- `src/forge/track-c-host.ts` (`TrackCPersistentHost`): 정의·배치·스킬·지식/기억·인사이트/코치/Overview를 단일 `RevisionStore` 기반 호스트로 통합.
- `ui/studio/trackCClient.ts` (`TrackCBridgeClient`): Forge Resolver 또는 모의/로컬 어댑터와 통신하는 타입 안전 클라이언트.
- 연결형 React + ADS 뷰 6종 (기존 단독 뷰 props 100% 하위 호환 유지):
  - `ui/studio/ConnectedStudio.tsx` (생성·게시·배치·리더십·Playground 실연동)
  - `ui/skills/ConnectedSkills.tsx` (Skill Builder·가드 실행·JSON/`SKILL.md` 가져오기)
  - `ui/knowledge/ConnectedKnowledgeMemory.tsx` (자료 연결·권한 회수·기억 승인/삭제·기억 없이 재실행)
  - `ui/coach/ConnectedCoach.tsx` (동의/철회·Insights 표 대안·Coach 제안/내보내기)
  - `ui/overview/ConnectedOverview.tsx` (실데이터 Overview·위젯 표시/순서·밀도 전환)
  - `ui/studio/TrackCWorkspace.tsx` (Track A `StudioRoutes.tsx` 교체용 단일 통합 진입점)
- 테스트: `test/round2-track-c-host.test.ts` (1/1 통과), `test/round2-connected-ui.test.tsx` (4/4 통과)

### 7) 네 진입점 UI · 접근성 · 반응형 · T09 사용성 검증 준비
- `src/domain/verification/usabilityProtocol.ts` (`evaluateT09Usability`, `auditFourEntryPoints`)
  - 4개 Jira 진입점(Issue Panel, Project Page, Global Page, Admin Page)의 ADS 토큰·Deep Teal 로고 한정·크롬 미중복·반응형·접근성 체크리스트 평가.
  - T09 첫 사용자 에이전트 30초 / 팀 1분 목표(5명 중 4명 이상) 실측 집계 프로토콜.
- `test/round2-ui-browser.mjs`: Playwright headless Chromium으로 `TrackCWorkspace` 5개 화면을 `1200 / 960 / 768 / 480 / 320px`, Light/Dark 테마, Compact/Comfortable 밀도, 키보드 Escape 포커스 복귀, 차트 접근성 표, 한국어 원문 인용 보존까지 자동 검증.

---

## 2. Track A 공통 파일 변경 요청 (통합 인계)

Track C는 소유 경계를 지키기 위해 아래 Track A 공통 파일을 수정하지 않았습니다. Track A 통합 시 아래 2건만 연결하면 Preview-only 상태가 실제 영속 기능으로 전환됩니다.

1. **`src/forge/studio-host.ts` 및 `src/index.ts`**:
   - 현재 `StudioHost`의 메모리 전용 `StudioResolverService` 및 `studio.deploy` `NOT_AVAILABLE` 응답을 `TrackCPersistentHost`(`src/forge/track-c-host.ts`)로 교체하고, Track A의 `RevisionStore`와 Track B의 `loadPersonalTasks` / `ApprovalStore` / `ProjectReviewService` / `DerivedLedger` 포트를 주입해 주세요.
   - 주의: 교체 시 `test/studio-host.test.ts`의 기존 `NOT_AVAILABLE` 단언을 영속 배치 및 `publishTeamChannels` 검증으로 함께 업데이트해야 합니다.
2. **`ui/shell/StudioRoutes.tsx` (및 `ui/shell/App.tsx`)**:
   - 현재 `<fieldset disabled>` 기반 `Preview only` 래퍼를 `TrackCWorkspace`(`ui/studio/TrackCWorkspace.tsx`) + `TrackCBridgeClient`(`ui/studio/trackCClient.ts`)로 교체해 주세요.
   - 기존 독립 뷰(`StudioView`, `SkillsView`, `KnowledgeMemoryView`, `CoachView`, `OverviewView`)의 props 계약은 그대로 유지했으므로 점진적 전환이 가능합니다.
   - 주의: 교체 시 `test/studio-routes.test.tsx`의 `Preview only` 문구 단언을 연결형 인터랙션 검증으로 업데이트해야 합니다.

## 3. Track B 연동 확인 사항

- `src/domain/release-team/preset.ts` (`RELEASE_REVIEW_PRESET`, `isReleaseReviewIntent`, `delegationAllowed`) → `src/domain/playground/releasePresetCompat.ts`에서 직접 재사용 및 테스트 완료.
- `src/domain/workspace/types.ts` (`PersonalTask`), `src/domain/workspace/ports.ts` (`DerivedLedger`), `src/domain/approvals/types.ts` (`ApprovalStore`), `src/forge/project/surfaces.ts` (`ProjectReviewService`) → `src/forge/studio-workspace-data.ts` 및 `src/forge/studio-knowledge-memory.ts`에서 직접 계약 연동 완료.
- 실 Jira 사이트 연동 시 Track B `WorkspaceStore`의 `listTasks` 및 `invalidateTask` 인스턴스를 `TrackCPersistentHost` 포트에 주입하면 종단 간 연동이 완료됩니다.

---

## 4. 검증 결과 및 남은 실환경 항목 (모의 검증 vs 실환경 명확 구분)

- **로컬·모의·브라우저 자동 검증 완료**:
  - `npm.cmd run check`: `forge-pins --check`, `tsc --noEmit`, `tsc -p ui/tsconfig.json`, `tsc`, `vite build ui --base=./`, `node --test`, `vitest run`, `pytest -q scripts` 전 항목 통과.
  - `node test/round2-ui-browser.mjs`: Playwright Chromium 기반 5개 연결 UI 뷰, 5개 뷰포트(`1200/960/768/480/320px`), Light/Dark, 접근성 표, 키보드 Escape 포커스 복귀, 원문 보존 통과.
  - `npm.cmd run test:surfaces`: 4개 Forge 진입점 브라우저 테스트 통과.
- **실 Jira 사이트 및 병합 후 검증 대기 항목 (따라서 Phase 03/06/07 단계는 `pending` 유지)**:
  1. Track A `studio-host.ts` / `StudioRoutes.tsx` 연결 및 3개 트랙 최종 병합 후 통합 회귀 테스트(Phase 07 Step 1).
  2. 실제 Jira 개발 사이트 배포 후 두 번째 환경 설치, 권한별 실데이터 동작, Forge Object Store 바이너리(PDF/DOCX/Excel) 파싱, `@forge/llm` 실제 비용·지연 측정.
  3. 실제 첫 사용자 5명 대상 T09 사용성 실측(30초/1분 목표, `evaluateT09Usability` 입력 수집).
  4. Track B Rovo 채택 여부 확정 후 최종 문서 일괄 영문화, 5분 미만 시연 영상 확인, 사용자 명시 승인 후 제출(외부 제출 자동 실행 금지).
