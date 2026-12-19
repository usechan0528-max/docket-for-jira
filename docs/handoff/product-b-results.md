# Product B 결과 인계 (02-review · 04-workspace)

담당: Claude · Track B · Product completion
범위: P05, P12–P14, P18 (승인, 프로젝트 분석, 개인 업무, 승인된 Jira 조치, Guardian 연결)

## 1. 기준과 구현

| 항목 | 값 |
|---|---|
| 기준 SHA | `c6a6e94f3157681c998abb2dc90d03a9368b9592` |
| 브랜치·워크트리 | `codex/product-b` · `C:/Users/dldyd/.codex/worktrees/product-b/JIRA` |
| 구현 SHA | `6c6105cda94241b1c47ebcca03f1487b1af461c5` (코드 마지막 커밋. 이 문서는 바로 다음 docs 커밋) |
| 사전 확인 | 기준이 `main` 조상임을 확인, 작업 트리 깨끗함, `.harness.lock` 없음. 공유 체크아웃은 바꾸지 않았다 |
| 배포·푸시·병합 | 하지 않음. 쓰기 관문과 Guardian 관문은 기준값(`{guardian:false, jiraWrites:false}`) 그대로다 |

| 커밋 | 내용 |
|---|---|
| `e35d101` | fix(approvals): 확인 불가(401·불완전 원천)를 거부와 분리하고, 수정된 근거를 제한된 근거와 분리 |
| `1747b28` | fix(approvals): 근거가 수정된 요청은 요청자에게만 보이고 결정은 막음 |
| `abb74f2` | fix(jira-actions): Jira가 거부한 쓰기를 `WRITE_FAILED`로 보고하고 초안 보존 |
| `8d50230` | fix(jira-conversion): 담당자를 `{accountId}` 참조로 전송 |
| `05b7bbb` | feat(guardian): 확정된 분석 판본을 실행 원장을 거쳐 Guardian에 보고 |
| `9363ec5` | test(guardian): 시험 타입 오류 수정 |
| (마지막 두 커밋) | fix(guardian): 이전 판본 읽기 실패가 분석을 막지 않게 함 · docs(handoff): 이 인계 문서 |

### 변경 파일

| 파일 | 소유 | 변경 |
|---|---|---|
| `src/forge/action-policy.ts` | B | 엄격 근거 리더 `approvalEvidence`, `currentSources` → `"current"\|"changed"\|"gone"`, 확인 불가 시 `RESULT_UNKNOWN` |
| `src/forge/approval-store.ts` | B | 목록 읽기 중 `RESULT_UNKNOWN`은 전체 실패로 전파(부분 목록·0건으로 위장하지 않음) |
| `src/forge/hosts/jira-write-forge.ts` | B | `forgeTargetVersion`: 403/404만 `null`, 그 밖은 `RESULT_UNKNOWN`. `createFields`의 assignee |
| `src/forge/hosts/jira-actions.ts` | B | `WRITE_FAILED` 매핑 |
| `src/forge/hosts/common.ts` | **A 공유** | `HostCode`에 `WRITE_FAILED` 한 줄과 메시지 추가(재시도 불가). 아래 §6-1 참조 |
| `ui/shell/PersonalPages.tsx` | B | `readFailure`, `confirmFailure`. 확인 불가와 회수 구분, 거부된 쓰기 뒤 초안 유지 |
| `src/domain/guardian/{guardian,types}.ts` | B | 예산 포트 비동기 허용, reserve/settle/release 예외 흡수 |
| `src/forge/guardian-events.ts` | B 신규 | 분석 결과 → Guardian 사건 변환, 실행 원장 예산 포트, 실패 흡수 래퍼 |
| `src/forge/hosts/project-events.ts` | B | 선택 포트 `guardian`. 새로 확정된 결과 판본마다 1회 제출 |
| `test/product-b-*.test.ts` | B 신규 | 승인 접근 4건, Jira 쓰기 3건, Guardian 연결 5건 |
| `test/integration-routes.test.ts` | 공유 시험 | 엄격 리더 spy 추가, 수정된 근거의 새 계약으로 기대값 변경 |
| `test/personal-pages.test.tsx` | B | `readFailure` 사례 |

## 2. PRD 범위

| PRD | 이번 라운드 결과 | 남은 것 |
|---|---|---|
| P05 승인·요청 | 근거 재검증을 세 상태로 나눔. 401·원천 불완전은 "확인 불가"로 목록 전체 실패, 확정 거부(403/404)만 회수. 수정된 근거는 요청자만 보고 결정 불가. 판본 충돌은 근거 변경과 별도 코드 | G4–G7(§5) |
| P12 프로젝트 분석 | 변경 없음. 제한 댓글이 공유 분석에 들어가지 않음을 Guardian 근거 경로에서도 재확인(근거는 `shared`만, 최대 20건) | 실사이트 M03·M07 |
| P13 개인 업무 | 승인함·작업의 읽기 실패 문구 분리, 확인 불가 시 이전 데이터 비움 | 전환 완료 후 되돌아감 등(§5) |
| P14 승인된 Jira 조치 | 거부된 쓰기를 `VERSION_CONFLICT`로 오보하던 문제 수정, 초안 유지 후 재확인 가능. 담당자 필드 형식 수정 | 쓰기 범위·색인(A), 기타 필드 형식 |
| P18 Guardian | 실제 프로젝트 이벤트 경로에 연결(선택 포트). Off 0회, 정상·명백한 금지·자체 이벤트 0회, 모호 사건 판본당 1회, 루트 예산과 정산을 A의 `advanceRun`·`budget`으로 검증 | 운영 deps 조립과 라우팅(A, §6-3) |

## 3. 실행 명령과 결과

모든 결과는 가짜 Jira, 가짜 모델, 고정 시계, 격리 저장소(in-memory RevisionStore)로 얻었다. 실제 Jira·모델·외부 서비스 호출은 0회다.

| 명령 | 결과 |
|---|---|
| 기준 `npm run check` (c6a6e94) | 종료 0. Node 398, Vitest 163파일 1,018건, pytest 70 |
| `npx vitest run test/integration-routes.test.ts test/product-b-approval-access.test.ts test/access-codex-sources.test.ts test/access-gemini-approval-visibility.test.ts test/host-approvals.test.ts` | 47 통과 |
| `npx vitest run test/host-jira-actions.test.ts test/host-common.test.ts test/personal-pages.test.tsx test/product-b-jira-writes.test.ts` | 통과 |
| `node --test test/jira-actions.test.mjs test/jira-conversion.test.mjs` | 39 통과 |
| `npx vitest run test/product-b-guardian-wiring.test.ts test/host-guardian.test.ts test/host-project-events.test.ts test/round4-first-integration.test.ts` 외 Guardian·안전 묶음 | 61 통과 |
| `node --test test/guardian.test.mjs test/closure-codex-guardian.test.mjs` | 21 통과 |
| `npx tsc --noEmit`, `npx tsc -p ui/tsconfig.json --noEmit` | 오류 없음 |
| 최종 `npm run check` (구현 HEAD + 시험 타입 수정) | 종료 0. Node 398, Vitest 166파일 1,031건(+13), pytest 70 |

첫 최종 검사는 `test/product-b-guardian-wiring.test.ts`의 `tsc` null 가능성 오류 3건으로 실패했다. 비null 단언으로 고친 뒤 다시 실행해 통과했다.

각 수정은 실패하는 시험을 먼저 쓰고 고쳤다. 예외: `8d50230` 담당자 형식은 수정과 시험을 같은 단계에서 넣었고, 수정 전 실패를 따로 기록하지 않았다.

## 4. 모의와 실환경의 경계

| 검증함(모의) | 검증 못 함(실환경) |
|---|---|
| 승인 목록·건수·상세·결정·취소의 재검증 분기(현재/변경/삭제/401/403) | 실제 Jira에서 공개 → 제한 전환 직후의 회수. 이전 인계(`live-access-codex.md`)대로 판본 불일치와 분리된 실측이 없다 |
| 쓰기 거부·응답 유실·재대조(자동 재발송 없음)·초안 보존 | 실제 쓰기. `write:jira-work` 범위가 manifest에 없어 실환경에서는 401/403이 난다 |
| Guardian Off/Observe 비교, 호출 수, 원장 job·예산 기록 | 운영 deps가 조립되지 않아 실환경 Guardian 호출 경로 자체가 없다 |
| 루트 예산 한도에서 `budget_unavailable` → 사람 검토 | 실제 모델 비용과 청구 대조 |

## 5. 남은 차단 사유와 미해결 결함

B 소유이지만 이번 라운드에서 고치지 못한 항목이다. 회귀로 넘기기 전에 판단이 필요하다.

| ID | 내용 | 위치 |
|---|---|---|
| G4 | 근거 없는 승인 요청 생성이 가능하다. Jira 참조가 없으면 근거 검사가 `"current"`를 돌려준다 | `src/forge/service.ts:141`, `action-policy.ts` |
| G5 | 실제 저장소에서 lapse/superseded와 `expireDue`가 저장되지 않는다(actorId `"system"`이 저장소 검사와 맞지 않음). 대상이 바뀐 요청의 reject가 `VERSION_CONFLICT`로 보고된다 | `approval-store.ts` |
| G6 | 승인 목록에 페이지 나눔이 없다 | `hosts/approvals.ts` |
| G7 | 전역 승인함이 personal 범위만 나열한다(상세·결정도 personal로 고정) | `interactive.ts:225` (A 라우팅) |
| W1 | 전환 미리보기가 reporter·security를 받지만 `checkPayload`가 거부한다. 사용자·라벨·옵션 유형 사용자 정의 필드를 문자열로 보낸다 | `jira-write-forge.ts` |
| W2 | 정책이 다른 승인자를 요구하면 전환이 막힌다. `convert:` 대상의 requestApproval 경로가 없다 | `jira-actions.ts` |
| W3 | 실패 후 초안을 다시 찾을 수 없다. `get`이 라우팅에서 `DISABLED`이고, 전환 컴포넌트 key가 다시 마운트된다 | `interactive.ts:193`, `PersonalPages.tsx` |
| W4 | `canRecover`/`getJson`이 401·5xx를 거부로 처리해 미확정 전송을 숨기고, pending 20칸을 계속 차지한다 | `jira-write-forge.ts` |
| W5 | 전환된 작업이 Done이 되거나 JQL에서 빠지면 낡은 개인 항목으로 되돌아간다 | `my-work.ts:148`, `work-items.ts:221` |
| W6 | 후속 게시와 commentPilot 경로가 라우팅되지 않았다. 실제 댓글 경로가 원본 댓글의 공개 범위를 다시 검사하지 않는다 | `jira-actions.ts` |
| W7 | AI 접근 회수 시 `stopTask`가 설치 전체 `stopEpoch`를 올린다(다른 사용자 작업까지 정지) | `interactive.ts:146` |
| W8 | `studio-workspace-data` 캐시가 작업별 거부를 무시한다(현재 운영 호출자 없음) | `studio-workspace-data.ts` |
| W9 | `LOCK_LEASE` 5분 동안 초안을 다시 읽지 않는다 | `jira-actions.ts` |
| R1 | Guardian 시간 초과 뒤 늦게 도착한 settle은 실행 엔진이 실패한 job을 거부하므로 비용이 미확정으로 남는다. `confirmBilling`이 대조한다 | `guardian-events.ts` |

| R2 | 승인 쓰기가 확정된 뒤의 읽기 재검사에서 401이 나면 `RESULT_UNKNOWN`이 호출자로 올라간다. 결정은 이미 저장됐으므로 "미확정, 대조 필요"라는 뜻은 맞다. 다만 호스트가 이 코드를 대조 안내로 보여 주는지는 시험하지 않았다 | `approval-store.ts:136` |
| R3 | 승인 대상 어댑터 `currentVersion`이 `null` 대신 `NOT_AVAILABLE`을 던진다. 목록 도중 대상이 사라지는 경합에서 목록 전체가 실패한다(안전 쪽이지만 가용성 문제) | `action-policy.ts:168`, `domain/approvals/service.ts:184` |
| R4 | (기존 동작) `requestApproval`이 어떤 이유로 실패해도 "Approval is required"를 보여 준다. 쓰기 관문이 닫혀 있어 현재 경로는 없다 | `PersonalPages.tsx:721` |
| R5 | 관문을 열면 Guardian 모델 호출이 프로젝트 이벤트 호출 안에서 작업 시간 예산 밖으로 실행된다. Forge 시간 제한을 넘길 수 있으므로 A가 6-3에서 큐로 분리할지 정해야 한다 | `project-events.ts:212` |

확인: `src/`, `ui/`에 `asApp` 사용은 없다. 모델 출력과 Jira 원문은 근거 인용 검사와 판본 검사를 거친 뒤에만 쓰인다.

### 범위 검수

`.claude/commands/review.md` 방식으로 c6a6e94..HEAD 변경 파일을 독립 검수자(haiku-reviewer, Haiku 5.5, 읽기 전용)가 검토했다. 지정 모델 검수로 기록하지 않는다. 지적 6건 처리:
- 프로젝트 이벤트에서 Guardian용 이전 판본 읽기가 실패하면 분석 전체가 `ignored`가 되던 회귀: 실패 시험을 먼저 쓰고 수정했다. 이제 Guardian 보고만 건너뛴다.
- 시간 초과 뒤 늦은 정산: R1. 승인 쓰기 후 재검사: R2. 대상 어댑터: R3. requestApproval 문구: R4(기존). 이벤트 시간 예산: R5.
- 보안 확인: asApp 없음, 401·5xx를 허가로 보는 경로 없음, 제한 댓글은 `evidence.ts`에서 제외됨, 정상·금지·자체 사건은 예산 예약 전에 건너뜀.

## 6. A에게 필요한 통합 수정 (정확한 패치 제안)

### 6-1. `src/forge/hosts/common.ts` (이미 브랜치에 포함, 승인 요청)

```diff
-  | "STALE_DRAFT" | "DUPLICATE" | "RESULT_UNKNOWN";
+  | "STALE_DRAFT" | "DUPLICATE" | "RESULT_UNKNOWN" | "WRITE_FAILED";
@@ const messages: Record<HostCode, string> = {
-  RESULT_UNKNOWN: "The result is not confirmed yet. Docket will reconcile it before retrying."
+  RESULT_UNKNOWN: "The result is not confirmed yet. Docket will reconcile it before retrying.",
+  WRITE_FAILED: "Jira refused the change and nothing was applied. Review the draft before confirming again."
```

`retryable` 집합에는 넣지 않는다(재시도 불가).

### 6-2. `manifest.yml`: 쓰기 범위와 dispatch 색인

쓰기 관문을 열기 전에만 넣는다. 범위 추가는 재설치 동의가 필요하다.

```diff
   scopes:
     read:jira-work:
       allowImpersonation: true
+    write:jira-work:
+      allowImpersonation: true
     storage:app: {}
```

`findDispatch`의 JQL `issue.property[docket.dispatch].dispatchId = "..."`는 색인이 있어야 결과를 낸다. 색인이 없으면 응답 유실 뒤 대조가 항상 "없음"을 돌려준다.

```diff
 modules:
+  jira:entityProperty:
+    - key: docket-dispatch-property
+      entityType: issue
+      propertyKey: docket.dispatch
+      values:
+        - path: dispatchId
+          type: string
```

### 6-3. Guardian 운영 연결 (`src/analysis.ts`, 필요하면 `src/index.ts`)

```diff
+import {guardianEvents,ledgerGuardianBudget} from "./forge/guardian-events";
+import {guardianDeps} from "./forge/guardian-runtime"; // A가 만드는 조립 함수
 function processEvent(event:unknown,observe?:ProjectEventDeps["observe"]) {
   const installationId=getAppContext().installationAri.installationId;
+  const guardian=guardianEvents(guardianDeps({store:revisions,installationId,
+    budget:ledgerGuardianBudget(revisions,installationId,{limits:rootLimits,now:Date.now})}));
   return projectEventHandler({...rulesOnly,installationId,revisions,
     backgroundGrant:projectId=>automaticGrant(revisions,installationId,projectId),
+    guardian,
     ...(observe?{observe}:{})
   },event);
 }
```

`guardianDeps`가 채울 `GuardianHostDeps`:
- `gates`: `FIRST_INTEGRATION_GATES`. `guardian:false`이면 Off라서 호출 0회다.
- `reviewer`: A의 모델 포트
- `budget`: 위 `ledgerGuardianBudget`. `rootLimits(rootTaskId)`는 `installation`, `root:<id>`, `guardian` 세 범위를 모두 돌려줘야 한다. 하나라도 없으면 `reserveCall`이 거부해 사람 검토로 넘어간다.
- `safety`: `ExecutionControlStore`와 연결된 P16 포트
- `access`: 현재 권한 판본을 주는 포트
- `permissions`, `admins`, `defaults`, `clock`

이어서 `interactive.ts`에 `guardian.call`/`safety.call` 라우팅으로 `guardianHost`와 `safetyHost`를 연결한다. 관문은 A만 연다.

### 6-4. `interactive.ts`: 초안 재조회(W3)

```diff
-      const review=["pending","draft","preview","reconcile","convertPreview","convertReconcile"];
+      const review=["pending","get","draft","preview","reconcile","convertPreview","convertReconcile"];
```

`get`은 읽기 전용이며 소유자·접근권 재검사를 `jiraActionsHost`가 한다.

### 6-5. A에게 주는 재검증 계약과 통합 시험

게시·결정·Guardian 제출 직전에 다음을 다시 검사한다. 하나라도 실패하면 실행하지 않는다.

1. 실행자: 현재 사용자 계정, 프로젝트 browse 권한, 이슈 읽기 권한. 401·5xx는 `RESULT_UNKNOWN`(재시도 가능)이고, 403/404만 확정 거부다.
2. 근거: 연결된 이슈·댓글을 엄격 리더(`approvalEvidence`)로 다시 읽는다.
   - `current`: 판본과 본문이 같다.
   - `changed`: 수정됐다. 요청자만 읽을 수 있고 결정은 할 수 없다.
   - `gone`: 삭제 또는 제한됐다. 숨기고 결정할 수 없다.
3. 대상 판본: `forgeTargetVersion` 값이 요청이 기록한 `sourceVersion`과 같아야 한다. 다르면 `VERSION_CONFLICT`다(근거 변경과 별개).
4. 승인: 승인 레코드의 상태·판본·승인자가 현재와 일치해야 한다. 근거가 없는 승인은 만들지 않는다(G4는 미해결).
5. 쓰기: 초안 판본, 사용자 확인 토큰, idempotency key, dispatch 표식으로 중복을 막는다. 응답이 유실되면 대조만 하고 자동 재발송하지 않는다.

통합 시험(병합 후 A가 실행):
- `npx vitest run test/product-b-approval-access.test.ts test/product-b-jira-writes.test.ts test/product-b-guardian-wiring.test.ts test/integration-routes.test.ts`
- `node --test test/jira-actions.test.mjs test/jira-conversion.test.mjs test/guardian.test.mjs`
- 6-3을 넣은 뒤: `test/host-project-events.test.ts`, `test/product-b-guardian-wiring.test.ts`의 "project events reconcile" 사례가 운영 deps로도 통과하는지 확인한다.

## 7. B 실측 시험표

이번 라운드에서 실측은 하지 않았다. 쓰기 관문을 열지 않았고, 모델 비용을 쓰지 않았고, 공유 설치를 바꾸지 않았다. 따라서 **모든 행이 blocked**다. "이전"은 `docs/qa/results/development/results.json`(rev `afaefad`) 값이다. 굵게 표시한 11건이 이전에 보류된 사례다.

| 사례 | 내용 | 이전 | 이번 로컬 근거 | 실측 전제·남은 것 | 상태 |
|---|---|---|---|---|---|
| TC-C-M01 | 개인 PM·QA 프리셋 | Pass | 변경 없음 | 병합 빌드 회귀 | blocked |
| **TC-A-M02** | QA 위임·PM 보고·재시도 | Blocked | 해당 없음(A) | 유료 모델 승인·예산, QA만 실패시키는 격리 환경 | blocked |
| **TC-B-M03** | 프로젝트 활성화·중지 | Blocked | `host-project-events`, Guardian 연결 시험 | 25건과 한도 보류 1건. 한도는 실제 예산을 소진해야 함 | blocked |
| TC-B-M04 | QA 링크 지침 | Pass | 변경 없음 | 병합 빌드 회귀 | blocked |
| **TC-B-M05** | 승인과 이행 구분 | Blocked | 수정된 근거·삭제·판본 충돌 분리 | 별도 반려와 수신 변형을 두 사이트에서 | blocked |
| **TC-C-M06** | 대기 목록과 기한 | Blocked | 승인함 확인 불가 문구 | 기한 경계·시간대 정렬, 세 번째 계정(동명이인) | blocked |
| **TC-B-M07** | 활동 기록과 중복 방지 | Blocked | Guardian 판본당 1회, 재제출 재사용 | Forge 같은 이벤트 강제 재전달은 제어 불가 | blocked |
| TC-B-M08 | 복사 전용 | Pass | 쓰기 관문 닫힘 유지 | 병합 빌드 회귀 | blocked |
| TC-B-M09 | 제한 댓글·권한 재확인 | Pass | 401과 403 구분, `gone` 숨김 | 공개→제한 직후 승인 회수를 판본 고정으로 실측 | blocked |
| **TC-A-M10** | 설치와 안내 자료 | Blocked | 해당 없음(A) | 앱이 없는 별도 사이트 | blocked |
| **TC-A-T01** | 설치·초기화 | Blocked | 해당 없음(A) | 미설치 사이트 | blocked |
| TC-C-T02 | 팀과 대화 분리 | Pass | 변경 없음 | 병합 빌드 회귀 | blocked |
| **TC-A-T03** | 위임·중복·실패 | Blocked | 해당 없음(A) | 실제 QA 실패 주입, 유료 모델 | blocked |
| **TC-B-T04** | 승인 판정 | Blocked | Guardian `third_party_claim` → 모호 사건 | 독립 반려·제3자 추정 등 전체 변형을 두 사이트에서 | blocked |
| TC-B-T05 | 지침 변경 | Pass | 변경 없음 | 병합 빌드 회귀 | blocked |
| **TC-A-T06** | 자동화 | Blocked | 해당 없음(A) | 역순·유실·중복 주입, 60일 전 완료 건 | blocked |
| **TC-B-T07** | 접근권·주입 방어 | Blocked | Guardian 근거는 `shared`만, 확인 불가 시 이전 데이터 비움 | 회수 전후 같은 개인 대화와 모델 입력 대조(모델 호출 필요) | blocked |
| TC-C-T08 | 화면 연결 | Pass | 거부된 쓰기 뒤 초안 유지 | 병합 빌드 회귀 | blocked |

A에게 보고할 빠진 설정·리졸버 연결:
- manifest `write:jira-work`와 `docket.dispatch` 색인(6-2)
- Guardian 운영 deps, `guardian.call`/`safety.call` 라우팅(6-3)
- `jira.actions` `get` 라우팅(6-4)
- 전역 승인함의 personal 고정(G7)

## 8. 재현 가능한 인수 절차

로컬(외부 호출 없음):

```powershell
git -C C:/Users/dldyd/.codex/worktrees/product-b/JIRA log --oneline c6a6e94..HEAD
```

```powershell
cd C:/Users/dldyd/.codex/worktrees/product-b/JIRA; npx vitest run test/product-b-approval-access.test.ts test/product-b-jira-writes.test.ts test/product-b-guardian-wiring.test.ts test/integration-routes.test.ts test/personal-pages.test.tsx
```

```powershell
cd C:/Users/dldyd/.codex/worktrees/product-b/JIRA; npm run check
```

확인할 것:
1. 승인: 401 → 목록 전체 "could not confirm your access", 403 → 해당 요청만 사라짐, 수정된 댓글 → 요청자만 1건 보이고 결정은 `ok:false`
2. 쓰기: Jira 400 → `WRITE_FAILED`, 초안 유지, 재확인 가능, 자동 재발송 없음
3. Guardian: Off 호출 0회·원장 비어 있음. Observe에서 정상·금지·자체 0회, 모호 사건 1회(재제출 재사용), job 1건과 예산 호출 1건(settled, 실제 3/최대 5), 루트 한도 4면 `budget_unavailable`

실측(A가 6-2·6-3을 넣고 관문 결정을 내린 뒤, 두 시험 사이트 DVQ·DVD):
1. `docs/qa/LIVE_DATA.md`의 자료를 만들고 7절의 B 행을 Track-B.md 절차대로 실행한다. 사이트별로 증빙을 분리한다.
2. TC-B-M09·T07: 같은 참여자·같은 댓글 판본으로 공개 → 제한 전환만 하고 승인 목록·건수·상세·결정을 다시 연다. 판본 충돌은 별도 단계에서 본문만 수정해 시험한다.
3. Guardian Observe: 관리자가 정책을 Observe로 바꾸고 모호 사건 1건(상충 근거)을 만든 뒤 호출 수와 원장 job·예산을 대조한다. 정상 이슈 1건, 앱 댓글만 바뀐 이슈 1건에서는 호출 0회여야 한다.
