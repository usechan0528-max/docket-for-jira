# 4차 Track C 작업 결과 및 인계 (`round-4-c-results`)

- **작업 경로**: `C:\Users\dldyd\.codex\worktrees\round-4-c\JIRA`
- **브랜치**: `codex/round-4-c`
- **시작 기준 SHA (`HEAD` before edits)**: `ab6bdfdb6bf5a1fe6f1be302d36d6fbf1edbe865` (`ab6bdfd`)
- **조상 커밋 확인**: `62cd5fba6ab0d6345d76badceedc311174d7575a` (`git merge-base --is-ancestor` 통과), Round 4 모델 정책(`docs/TRACKS.md`) 및 인계 문서 확인 완료.
- **소유 경계 준수**: Phase `03-studio`, `06-learning`, `07-release`(Step 0·3) 및 Track C 모듈·문서만 변경. Track A 공통 파일(`manifest.yml`, `package.json`, `package-lock.json`, `src/contracts.ts`, `src/index.ts`, `src/forge/studio-host.ts`, `src/forge/studio-live.ts`, `ui/shell/*`, `ui/components/*`, `phases/index.json`) 및 Track B 증거 생산자·Jira 액션 모듈 **0건 수정**. 병합·푸시·배포·제출·Guardian 활성화·실제 Jira 쓰기 미수행.

---

## 1. 커밋 목록 (`ab6bdfd..HEAD`)

1. `16ad384` `fix(studio): guard inactive deployments and detect interrupted revocations before channel restore`
   - `src/forge/studio-deployments.ts`, `test/round4-studio-recovery.test.ts`
2. `a25e91a` `fix(coach): clear derived evidence on revoke or denial and verify partial/50+ project feeds`
   - `ui/coach/ConnectedCoach.tsx`, `test/round4-evidence-skills-km.test.ts`
3. `cff4847` `test(ui): verify four surfaces across loading, unavailable, stale, denied, empty and bilingual states`
   - `test/round4-ui-verification.mjs`
4. `c3cd735` `docs(submission): align English submission kit and checklist with actual Round 4 build`
   - `docs/submission/DEVPOST_SUBMISSION.md`, `docs/submission/SYNTHETIC_DEMO_SCRIPT.md`, `docs/submission/VIDEO_STORYBOARD.md`, `docs/submission/RELEASE_CHECKLIST.md`, `test/round4-submission-check.test.ts`
5. 본 인계 문서 및 Phase `03`/`06`/`07`(Step 0·3) 기록 갱신 커밋 (`docs(handoff): record Round 4 Track C results and owned phase summaries`)

---

## 2. 구현 및 검증 요약 (4대 지시 항목)

### 1) Studio 참여자 권한 · 중단된 철회 재시도 · 버전 충돌 · 낡은 ID · 브라우즈 상실 · PM/QA 호환
- **비활성/철회 배치 변경 차단 (`StudioDeploymentStore`)**: `updateParticipants`, `updateLeadership`, `setAgentConsent`, `revokeDeployment`가 이미 철회(`Undeployed`)된 배치 ID에 대한 후속 변경을 `NOT_AVAILABLE`로 차단해 철회된 권한이 되살아나지 않도록 보강.
- **중단된 철회 감지 (`getChannelRecoveryStatus`)**: `studio:deployments:v1`의 활성 `assignmentId`와 `messenger:deployments` 실제 방 목록을 대조해 활성 배치가 채널에서 이미 빠진 경우 `pendingRevocationDetected: true`, `missingAssignmentIds`, `recommendedAction: "retry_interrupted_revocation"`을 반환하여 채널 복구 전에 실패한 철회를 먼저 재시도하도록 안내.
- **종합 시나리오 검증 (`test/round4-studio-recovery.test.ts`, 4/4 통과)**:
  - 중단된 철회(outage trigger) → 감지 → 철회 재시도 선행 → 반복 `reconcile` 후에도 빈 방 유지(철회 권한 미복원).
  - 낡은 `expectedVersion` / 존재하지 않거나 이미 철회된 `deploymentId` 차단, 회수된 참여자(`dev-1`)가 리더십 변경·복구 후에도 미복원.
  - 연결된 프로젝트 `BROWSE_PROJECTS` 상실 시 반복 `studio.channels.reconcile` 모두 fail-closed(`ok: false`, 채널 `null`).
  - 개인↔공용 팀 교차 위임·자료 교환 차단, PM/QA `RELEASE_REVIEW_PRESET`의 예산·권한 부재 시 `budget_held`(모델 호출 0, 쓰기 0, 제한 댓글 제외).

### 2) Skills 통합 원장 · Knowledge/Memory · Track B 근거 피드(`Unavailable` vs `Empty`, 50개 초과 프로젝트)
- **Coach 오류·동의 철회 시 파생 근거 즉시 파기 (`ui/coach/ConnectedCoach.tsx`)**: 조회 실패(`catch`) 또는 동의 철회(`setInsightsConsent(false)`) 시 `evidence`, `goals`, `exported` 상태를 즉시 초기화해 잔여 파생 수치·내보내기 본문이 화면에 남지 않도록 보강.
- **Track B `personalEvidenceFeed` 실연동 검증 (`test/round4-evidence-skills-km.test.ts`, 2/2 통과)**:
  - **Empty vs Unavailable 구분**: 0개 프로젝트 정상 조회(`complete: true`) → `count: 0`, `unavailable` 미설정, Coach `{ waiting: 0, approvals: 0, risks: 0 }`; 반대로 부분 프로젝트 실패 또는 **51개(50개 초과) 프로젝트** → `complete: false` → Overview `waiting_on`/`approval_inbox`/`top_risks`/`work_status` 전부 `{ unavailable: true, count: 0, items: [] }`, Coach `evidenceSummary: null`.
  - **접근 회수 및 동의 철회**: 이슈 접근 회수 직후 파생 건수 즉시 `0`으로 감소, 동의 철회 시 `evidenceSummary: undefined`, `insights.status: "consent_required"`, 내보내기 거부.
  - **Skills & Knowledge/Memory**: 통합 `"ledger"` `RunService.emergencyStop`/`resume`, Pinned 문서 리비전 변경(`rev-1 → rev-2`) 만료 인용(`stale`), `revokeSourceAccess` 시 Pinned 청크 파기 + Track B `WorkspaceStore` `DerivedLedger` 무효화 + `quote: null`, Memory 영구 삭제 본문 파기 및 `withoutMemory: true` 재실행 검증.

### 3) 네 진입점 로컬 Bridge UI 검증 (Loading · Empty · Unavailable · Stale · Denied · 한영 장문)
- 실제 프로덕션 Vite 빌드(`ui/dist`)를 대상으로 [round4-ui-verification.mjs](file:///C:/Users/dldyd/.codex/worktrees/round-4-c/JIRA/test/round4-ui-verification.mjs) 실행 통과:
  - **4개 진입점**: `jira:globalPage`, `jira:projectPage`, `jira:projectSettingsPage`, `jira:issuePanel`
  - **5개 너비**: `1200`, `960`, `768`, `480`, `320` px 전 구간 가로 오버플로 `0px`
  - **테마 & 밀도**: Light / Dark ADS 토큰 및 `Comfortable` / `Compact` 전환
  - **상태 전체**: `loading`(`Checking access…`, `Loading Overview…`), `empty`(`No decisions waiting for you.`, `No teams deployed`), `unavailable`(`Jira evidence could not be verified. Try again later.`, `Jira evidence unavailable.`), `stale_citation`(`Stale citation. Search again.`), `channel_drift_warning`(`Retry any interrupted revocation first.`), `denied_clears_stale_ui`(거부 시 이전 차트·배너 완전 삭제), `keyboard_escape_focus_restore`, `long_korean_english_input_and_quote`, `accessible_chart_table`(`th[scope="col"]`/`th[scope="row"]`).

### 4) 영문 제출 키트 · 역할별 설정 안내 · 합성 데모 스크립트 · 스토리보드 · 릴리스 체크리스트 갱신
- 실제 `manifest.yml`(App ID `ari:cloud:ecosystem::app/60fb820c-42f0-4d80-81e2-486a7f08744f`, `nodejs26.x`, 4개 Jira 모듈, 현재 읽기 전용 스코프), Round 4 직접 Anthropic Claude 백엔드 정책(`ANTHROPIC_API_KEY`, `https://api.anthropic.com`, 무음 폴백 금지, Runs on Atlassian 자격 영향), 2개 개발 사이트(`QA KAN`, `Dev DD`) 단일 계정 관찰 기준에 맞춰 [DEVPOST_SUBMISSION.md](file:///C:/Users/dldyd/.codex/worktrees/round-4-c/JIRA/docs/submission/DEVPOST_SUBMISSION.md), [SYNTHETIC_DEMO_SCRIPT.md](file:///C:/Users/dldyd/.codex/worktrees/round-4-c/JIRA/docs/submission/SYNTHETIC_DEMO_SCRIPT.md), [VIDEO_STORYBOARD.md](file:///C:/Users/dldyd/.codex/worktrees/round-4-c/JIRA/docs/submission/VIDEO_STORYBOARD.md), [RELEASE_CHECKLIST.md](file:///C:/Users/dldyd/.codex/worktrees/round-4-c/JIRA/docs/submission/RELEASE_CHECKLIST.md)를 갱신하고 [round4-submission-check.test.ts](file:///C:/Users/dldyd/.codex/worktrees/round-4-c/JIRA/test/round4-submission-check.test.ts)로 검증.
- 누락된 설치 링크, 실영상 URL, Rovo 결정, 전체 실회귀 결과는 `[PENDING]`으로 정직하게 유지했으며 T09는 제외(`7f23e6c`, 조작 참여자 0명).

---

## 3. 테스트 결과 (로컬·모의 vs 실환경 명확 구분)

| 검증 항목 | 환경 구분 | 결과 | 상세 수량 |
|---|---|---|---|
| `npm.cmd run check` | 로컬·모의 (SQLite + 가짜 Jira/모델) | ✅ 통과 | `forge-pins` 통과, `tsc --noEmit` + `ui/tsconfig.json` 통과, `vite build` 통과, Node **307/307**, Vitest **84파일 / 445/445** (신규 3파일 7테스트 추가), pytest **70/70** (기존 `anyio` 경고 1건) |
| `npm.cmd run test:integration` | 로컬·가짜 Bridge Chromium (5종) | ✅ 통과 | `surface-browser.mjs`, `messenger-browser.mjs`, `track-c-ui-browser.mjs`, `round2-ui-browser.mjs`, `round3-ui-verification.mjs` 전원 통과 |
| `node test/round4-ui-verification.mjs` | 로컬·가짜 Bridge + 실제 `ui/dist` | ✅ 통과 | 4개 진입점 × 5개 너비 × 2 테마 × 2 밀도 × loading/empty/unavailable/stale/denied/한영장문/차트표 (`liveJiraSiteVerified: false`) |
| 2개 개발 사이트(`QA KAN`, `Dev DD`) 단일 계정 확인 | 실환경 (Round 3 통합 `62cd5fb` 기준) | ⏸️ 부분 완료 | 4개 진입점 기본 스모크 확인 완료(다중 계정 실시험은 사용자 요청으로 보류) |
| 전체 실환경 UI 인수 · `M01`–`M10` · `T01`–`T08` · `P01`–`P19` · `A01`–`A37` | **실환경 (차단·대기)** | ⏸️ 대기 | Track A 직접 Anthropic 어댑터 및 Track B+A 읽기 전용 관문 통과 후 실행 |

---

## 4. 외부 차단 요인 및 다른 트랙 요청 사항

### 외부 차단 요인
1. **실제 모델 호출 및 Runs on Atlassian 허용 범위**: Track A의 `ANTHROPIC_API_KEY` 백엔드 어댑터 및 외부 통신(`https://api.anthropic.com`) 승인 전까지 실제 모델 호출 보류.
2. **읽기 전용 관문 (`M01`–`M10`, `T01`–`T08`)**: 두 사이트에서 전체 케이스 통과 전까지 Guardian·실제 Jira 쓰기·실사이트 최종 UI 인수 대기.
3. **실환경 다중 계정 검증**: 사용자 요청으로 보류 중(가짜 Jira/Bridge 자동화 테스트로 대체 검증).

### Track A 요청 사항
1. **`studio.channels.status` 응답 확장 (선택)**: `src/forge/studio-live.ts`가 `deployments.getChannelRecoveryStatus` 반환값에서 새로 추가된 `pendingRevocationDetected`, `recommendedAction`, `missingAssignmentIds`를 함께 전달해 주면 `ConnectedStudio`가 중단된 철회 재시도 우선 안내를 더 정밀하게 표시할 수 있습니다.
2. **`package.json` 통합 스크립트 (선택)**: `npm run test:integration`에 `node test/round4-ui-verification.mjs`를 추가해 주시면 loading/unavailable/stale/denied 상태까지 매 통합 실행마다 자동 검증됩니다.
3. **승인된 읽기 전용 통합 빌드 공유**: 두 사이트 읽기 전용 관문 통과 후 동일 빌드를 공유해 주시면 Track C 실사이트 4개 진입점 UI 인수를 완료하겠습니다.

### Track B 요청 사항
1. **증거 피드 계약 확인**: `test/round4-evidence-skills-km.test.ts`에서 `personalEvidenceFeed`의 빈 피드(`complete: true`)·부분 실패(`complete: false`)·51개 프로젝트(`complete: false`)·권한 회수 연동을 확인했습니다.
2. **Rovo 채택 결정**: Track A 동일 빌드 전체 회귀 이후 Rovo 채택 여부를 확정해 주시면 `docs/submission/DEVPOST_SUBMISSION.md`와 `RELEASE_CHECKLIST.md`의 Rovo 관련 항목을 반영하겠습니다.

---

## 5. 리뷰 및 보안 검수 요약 (`.claude/commands/review.md` · `security-audit`)

| 항목 | 결과 | 비고 |
|---|---|---|
| 아키텍처 준수 | ✅ | Track C 소유 파일(`src/forge/studio-deployments.ts`, `ui/coach/ConnectedCoach.tsx`, `docs/submission/*`, `phases/{03,06,07}/index.json`, `test/round4-*`)만 수정 |
| 기술 스택 준수 | ✅ | TypeScript strict + React + ADS 토큰 + `RevisionStore` 유지, 외부 의존성 추가 0건 |
| 테스트 존재 | ✅ | 신규 3개 Vitest 파일(7개 시나리오) + 실빌드 Chromium 4개 진입점 검증 스크립트 추가 |
| CRITICAL 규칙 | ✅ | 비활성 배치 변경 차단, 중단된 철회 우선 감지, 개인↔공용 격리, 50개 초과/부분 실패 `Unavailable` 표시, 거부·동의 철회 시 파생 데이터 즉시 삭제, 비밀키/`ANTHROPIC_API_KEY` 값/`eval`/`dangerouslySetInnerHTML`/로고 외 Deep Teal 0건 스캔 통과 |
| 빌드 가능 | ✅ | `npm run check`, `npm run test:integration`, `node test/round4-ui-verification.mjs` 전원 통과 |

## 2026-12-19 4차 QA 수정

기준 커밋 437d5c2, 직전 6a060ce. 이번 C 수정은 사용자 승인 범위에서 로컬 검증했다. `npm run check` 통과 (Node 307, Vitest 453, pytest 70). 자동화와 브라우저 종합 결과는 QA 브랜치에서 관리한다.

- 6a060ce에 C-002 예약 보고·검색 권한 회수, C-017 명시적 대체 보고 경로, C-036 기간·근거·갱신 시각 표시를 반영했다.
- C-024·047은 합성 12종의 원문·위치·버전과 재조회 권한을 확인했다. 직접 입력으로 원격 출처나 승인을 만들 수 없다. PDF·DOCX·Excel은 위치를 포함한 추출 JSON이 필요하며 바이너리 직접 업로드는 지원하지 않는다. 실사이트 Confluence 읽기 권한이 현재 매니페스트에 없어 실연동 검증을 보류했다.
- C-028은 버전 일치와 프로젝트 권한 확인 후 문구를 바꾼다. 삭제 시 원문과 연결 제안을 지우고 편집 시각·버전만 남긴다.
- C-046은 직접 작성, 자연어 설명, 사용자 제공 완료 단계 및 반복 패턴 예시로 초안을 구성한다. 실제 외부 실행 없이 변수 4개를 치환하고 예상 출력·필요 권한을 표시한다. 초안에는 실행 권한이 부여되지 않는다.
- 근거는 test/round4-qa-studio.test.ts, test/studio-host.test.ts, test/round4-report-insights.test.ts, test/studio-feed.test.ts에 남겼다. 배포, 실제 모델 호출, 병합, 푸시는 하지 않았다.
