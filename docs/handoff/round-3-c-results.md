# 3차 Track C 작업 결과 및 인계 (`round-3-c-results`)

- **작업 경로**: `C:\Users\dldyd\.codex\worktrees\round-3-c\JIRA`
- **브랜치**: `codex/round-3-c`
- **기준 커밋 (`git merge-base HEAD codex/round-2-integration`)**: `6991858658f9d5ac1c12466f5e82bbe618b04ed7` (`6991858`)
- **소유 경계 준수**: Phase `03-studio`, `06-learning`, `07-release`(Step 0·3) 및 Track C 모듈·문서만 변경. Track A 공통 파일(`manifest.yml`, `package.json`, `package-lock.json`, `src/contracts.ts`, `src/index.ts`, `src/forge/studio-host.ts`, `src/forge/studio-live.ts`, `ui/shell/*`, `ui/components/*`, `phases/index.json`) **0건 수정**. 타 트랙 병합·푸시·프로덕션 배포·외부 제출 미수행.

---

## 1. 커밋 목록 (`6991858..HEAD`)

1. `5a777a2` `feat(studio): add participant grant updates, channel recovery reconciliation and cross-scope isolation guard`
   - `src/forge/studio-deployments.ts`, `ui/studio/trackCClient.ts`, `test/round3-studio-channels.test.ts`
2. `50d1533` `feat(learning): add Knowledge stale-citation verification and verify unified runtime & B-fed Overview scopes`
   - `src/forge/studio-knowledge-memory.ts`, `test/round3-skills-km-insights.test.ts`
3. `17a4a96` `test(ui): verify four production Jira entry points, bilingual wrapping, empty/error states and chart tables`
   - `src/domain/verification/usabilityProtocol.ts`, `test/round3-ui-verification.mjs`
4. `6532e34` `docs(submission): prepare English Codegeist 2026 submission kit, synthetic demo script, storyboard and checklist`
   - `docs/submission/DEVPOST_SUBMISSION.md`, `docs/submission/SYNTHETIC_DEMO_SCRIPT.md`, `docs/submission/VIDEO_STORYBOARD.md`, `docs/submission/RELEASE_CHECKLIST.md`, `test/round3-submission-kit.test.ts`
5. 본 인계 문서 및 Phase `03`/`06`/`07`(Step 0·3) 기록 갱신 커밋 (`docs(handoff): record Round 3 Track C results and owned phase summaries`)

---

## 2. 구현 및 검증 요약 (4대 지시 항목)

### 1) Studio 참여자 권한 · 배치/철회 · 채널 복구 · 리더십 · Playground · PM/QA 호환
- **참여자 권한 관리 (`StudioDeploymentStore.updateParticipants`)**: 공용 프로젝트 배치의 인간 참여자(`canSend`, `canPin`)를 프로젝트 관리자만 부여·수정·회수하도록 강제하고, 변경 즉시 Track A `publishTeamChannels`로 전체 권한 채널 디렉터리를 재발행(회수 시 해당 사용자의 방 접근 즉시 제거). 개인 팀에는 소유자 외 인간 참여자 추가 차단.
- **권위 채널 목록·버전·부분 실패 복구 (`getChannelRecoveryStatus`, `reconcileChannelDirectory`)**:
  - `studio:deployments:v1`의 `stateVersion`·`channelDirectoryVersion`·`revocationEpoch`와 Track A `messenger:deployments` 실제 리비전을 비교하여 드리프트(`inSync: false`, `recoveryAction: "republish_authoritative_channels"`)를 감지.
  - 드리프트 상태에서 `studioTeamDirectory`는 fail-closed(빈 배열 반환)로 동작하고, `reconcileChannelDirectory` 호출 시 현재 `messenger:deployments` 실제 버전 기준으로 활성 배치만 멱등 재발행하여 동기화 복구(회수된 `assignmentId` 재사용 0건, `/^dep-\d+$/i` 비충돌 유지).
- **개인↔공용 격리 (`assertNoCrossScopeExchange`)**: 개인 팀과 공용 팀(또는 서로 다른 소유자/프로젝트 범위) 간 자동 위임, 비공개 자료 교환, 기억 전송을 `CROSS_SCOPE_EXCHANGE_BLOCKED`로 차단.
- **리더십 & PM/QA 프리셋 호환**: `RELEASE_REVIEW_PRESET` 양방향 변환, 리더 교체 시 승인권 승계 0건(`inheritedApprovalIds: []`, `revalidationRequiredApprovalIds` 반환, `autoExecutedCount: 0`), Playground 제한 댓글 제외·운영 쓰기 0건·실모델 시험 시 Track A `BudgetState` 정산 검증.

### 2) Skills 통합 실행 원장 · Knowledge/Memory 인용 검증 · Track B 피드 기반 Insights/Coach/Overview
- **Skills ↔ Track A 통합 설치 원장(`"ledger"`)**: `RunService.emergencyStop` / `resume` 세대 연동, 예산 한도 초과 시 `budget_held`, 권한 거부(`authorized: false`) 시 fail-closed, 중복 `runId` 추가 차단 검증.
- **Knowledge 권한 소스 · 제한 댓글 · 만료 인용(Stale Citations) · 회수 무효화**:
  - `connectJiraIssueEvidence`: `"restricted"` 및 Jira 역할 제한 객체(`{ type: "role", value: ... }`) 댓글 제외, 한국어·영어 원문 보존.
  - `verifyCitations` / `listAccessibleSources` 신규 구현: 리비전 변경(`rev-1` → `rev-2`) 시 `status: "stale"`, `stale: true`와 전후 리비전 표시; `revokeSourceAccess` 시 `Pinned` 청크 즉시 파기 + Track B `WorkspaceStore.invalidateTask`(`DerivedLedger`) 무효화 + 인용 `quote: null` 제거; 접근 거부 시 `status: "denied"`, `quote: null`, 소스·검색 건수 0.
- **Memory**: 명시적 동의 저장, `agent_common` 식별자(이슈키·이메일·계정ID·멘션) 거부, 개인↔공용 전송 차단, 영구 삭제 파기, `withoutMemory: true` 재실행 검증.
- **Track B 피드 기반 Insights · Coach · 개인/프로젝트 Overview**:
  - 개인 Overview·Insights·Coach가 Track B `personalTaskFeed`(`studioFeedPorts`)를 통해 공유 업무만 반영하고 비공개 메모를 제외하며, 업무 삭제/공유 철회 시 건수와 분석 지표가 즉시 `1 → 0`으로 감소함을 검증.
  - 프로젝트 공용 Overview(`ProjectReviewService`)가 접근 불가 이슈(`PAY-99`)의 위험·요약·건수와 개인 업무/메모를 완전히 배제함을 검증.

### 3) 네 진입점 통합 UI · 접근성 · 반응형 · 장문 다국어 검증 (로컬 Chrome 증빙 — Track A 전달용)
- 실제 Vite 프로덕션 빌드(`ui/dist`)를 Playwright Chromium에서 직접 로드하는 [round3-ui-verification.mjs](file:///C:/Users/dldyd/.codex/worktrees/round-3-c/JIRA/test/round3-ui-verification.mjs) 실행 통과:
  - **4개 진입점**: `jira:globalPage`, `jira:projectPage`, `jira:projectSettingsPage`, `jira:issuePanel`
  - **5개 뷰포트**: `1200`, `960`, `768`, `480`, `320` px 모두 가로 오버플로 `0px`
  - **테마 & 밀도**: Jira Light / Dark ADS 토큰(`--ds-surface`, `--ds-text`) 및 `Comfortable` / `Compact` 전환 통과
  - **키보드 접근성**: 다이얼로그 `Enter` 열기 → `Escape` 닫기 → 원래 트리거로 포커스 복귀 확인
  - **장문 한영 혼합 텍스트**: 170자 이상 한영 혼합 Jira 댓글 원문 보존 + 전 뷰포트 줄바꿈/오버플로 0
  - **빈 상태 & 오류 상태**: Studio/Skills 빈 상태 안내 및 권한 회수·거부 시 `AccessError` 표시 및 이전 차트·데이터 완전 제거 확인
  - **접근성 차트 표**: Coach 동의 후 `<table class="coach-table">`의 `thead th[scope="col"]`, `tbody th[scope="row"]` 렌더링 확인
  - **T09 제외 명시**: `7f23e6c` 결정에 따라 Codegeist 2026 범위에서 제외(`T09_CODEGEIST_2026_EXCLUSION`), 참여자 수치 미조작(`0명`).

### 4) 영문 제출 자료 초안 · 합성 데모 스크립트 · 영상 스토리보드 · 릴리스 체크리스트
- `docs/submission/` 아래 4종 영문 제출 키트 초안 작성 및 `test/round3-submission-kit.test.ts` 자동 검증 통과(실환경 App ID·설치 링크·Rovo 결정·실영상 URL은 `[PENDING]`으로 정직하게 유지, 외부 제출은 명시적 소유자 승인 전 차단):
  - `docs/submission/DEVPOST_SUBMISSION.md`
  - `docs/submission/SYNTHETIC_DEMO_SCRIPT.md`
  - `docs/submission/VIDEO_STORYBOARD.md`
  - `docs/submission/RELEASE_CHECKLIST.md`

---

## 3. 테스트 결과 및 모의 vs 실환경 증빙 구분

| 검증 명령 | 환경 구분 | 결과 | 수량 / 상세 |
|---|---|---|---|
| `npm.cmd run check` | 로컬·모의 (SQLite + 가짜 Jira/모델) | ✅ 통과 | `forge-pins` 통과, `tsc --noEmit` + `ui/tsconfig.json` 통과, `vite build` 통과, Node **303/303**, Vitest **72파일 / 376/376** (신규 3파일 10테스트 추가), pytest **70/70** (기존 `anyio` 경고 1건) |
| `npm.cmd run test:integration` | 로컬·가짜 Bridge Chromium | ✅ 통과 | `surface-browser.mjs`, `messenger-browser.mjs`, `track-c-ui-browser.mjs`, `round2-ui-browser.mjs` 4종 모두 통과 |
| `node test/round3-ui-verification.mjs` | 로컬·가짜 Bridge + 실제 `ui/dist` | ✅ 통과 | 4개 진입점 × 5개 뷰포트 × Light/Dark × Compact/Comfortable × 키보드·한영장문·빈/오류·차트표 통과 (`liveJiraSiteVerified: false`) |
| 실제 Jira 2개 사이트 검증 | **실환경 (미실행 — 차단)** | ⏸️ 대기 | Forge CLI 로그인·등록 App ID 및 Track B+A 읽기 전용 게이트(`M01`–`M10`, `T01`–`T08`) 선행 필요 |

---

## 4. 다른 트랙 요청 사항 및 남은 게이트

### Track A 요청 사항
1. **권위 채널 목록·버전·복구 계약 연결 (`src/forge/studio-live.ts`, `ui/shell/StudioRoutes.tsx`)**:
   - `studio.participants` → `host.deployments.updateParticipants(actor, scope, deploymentId, expectedVersion, humans)` (공용 배치 관리자 권한 확인 후 `canSend`/`canPin` 갱신 및 `publishTeamChannels` 재발행).
   - `studio.channels.status` / `studio.channels.reconcile` → `host.deployments.getChannelRecoveryStatus(actor, scope)` 및 `host.deployments.reconcileChannelDirectory(actor, scope)` 연결 (부분 저장 실패로 `studio:deployments:v1.channelDirectoryVersion !== messenger:deployments.version`일 때 멱등 복구).
   - `ui/studio/trackCClient.ts`에 optional 메서드(`updateParticipants?`, `getChannelRecoveryStatus?`, `reconcileChannelDirectory?`)를 이미 추가해 두었으므로 기존 `StudioRoutes.tsx`를 깨지 않고 점진 연결 가능.
2. **Knowledge 만료 인용 조회 연결 (선택)**: `knowledge.verifyCitations`를 `host.knowledgeMemory.verifyCitations(...)`에 연결하면 UI에서 리비전 변경 시 `stale` 배지 표시 및 회수 시 인용문 삭제를 즉시 재사용 가능.
3. **실사이트 읽기 전용 빌드 제공**: 등록된 App ID 기반 읽기 전용 빌드가 두 환경에서 통과하면 Track C가 실 Jira 사이트에서 4개 진입점 UI 검수를 재실행할 예정.

### Track B 요청 사항
1. **PM/QA 프리셋 호환 확인**: `test/round3-studio-channels.test.ts`의 양방향 호환 및 제한 댓글 제외·P17 예산 정산 결과를 확인하고, 실 Jira 읽기 전용 게이트(`M01`–`M10`, `T01`–`T08`) 통과 후 결과를 공유해 주세요.
2. **Rovo 채택 결정**: Track A 전체 회귀(`P01`–`P19`, `A01`–`A37`) 이후 Rovo 채택 여부를 확정해 주시면 `docs/submission/DEVPOST_SUBMISSION.md`와 `docs/submission/RELEASE_CHECKLIST.md`의 `[PENDING]` 항목을 최종 확정하겠습니다.

### 남은 릴리스 게이트
1. Forge CLI 로그인 및 정식 App ID 등록 + 2개 Jira 개발 사이트 설치/업그레이드 (Track A).
2. 동일 읽기 전용 빌드로 2개 환경 `M01`–`M10`, `T01`–`T08` 통과 (Track B + A; 통과 전까지 Guardian·실제 Jira 쓰기 OFF 유지).
3. 승인 후 Guardian·실제 쓰기 검증 (Track B) → 실 Jira 사이트 4개 진입점 UI 검수 (Track C) → 동일 빌드 `P01`–`P19`·`A01`–`A37` 회귀 (Track A) → Rovo 결정 (Track B).
4. 프로젝트 Markdown 일괄 영문화, 실 Jira 5분 미만 데모 영상 녹화, 두 번째 환경 설치 재확인 후 **사용자 명시적 승인** 시 외부 제출.

---

## 5. 리뷰 및 보안 검수 요약 (`.claude/commands/review.md` · `security-audit`)

| 항목 | 결과 | 비고 |
|---|---|---|
| 아키텍처 준수 | ✅ | `src/forge/`, `src/domain/verification/`, `ui/studio/`, `docs/submission/`, `test/` 경계 및 Track A/B/C 소유 범위 준수 |
| 기술 스택 준수 | ✅ | TypeScript strict + React + ADS 토큰 + `RevisionStore` 유지, 외부 의존성 추가 0건 |
| 테스트 존재 | ✅ | 신규 3개 Vitest 스위트(10개 테스트) + 실빌드 Playwright Chrome 4진입점 스크립트 추가 |
| CRITICAL 규칙 | ✅ | 개인↔공용 교차 교환 차단, 제한 댓글 제외, Pinned 포함 회수 즉시 파기 및 `DerivedLedger` 무효화, 리더 교체 시 승인 승계 0건, 비밀키·`eval`·`dangerouslySetInnerHTML`·로고 외 Deep Teal 0건 스캔 통과 |
| 빌드 가능 | ✅ | `npm run check`, `npm run test:integration`, `node test/round3-ui-verification.mjs` 전원 통과 |
