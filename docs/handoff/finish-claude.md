# Finish round — Claude handoff

- 담당: P08, P09, P10, P11, P14, P15, P19 (Codex: P04/P05, Jira 동작·전환, P16–P18, 공용 진입점·리졸버 등록. Gemini: 로컬 검증·제출 문서)
- 검증 환경: 가짜 Jira·가짜 모델·합성 시계만 사용. 실제 사이트, 유료 모델, Jira 쓰기, 외부 메시지, 배포, push 없음. `liveJiraSiteVerified: false`.

## 1. 최종 브랜치와 SHA

- 브랜치: `codex/finish-claude` (worktree `C:\Users\dldyd\.codex\worktrees\finish-claude\JIRA`)
- 기준: 로컬 `codex/round-6-integration` `42cab2ea9bc91ee1817a07fc3f934c8265715607` (origin 미사용)
- 커밋(오래된 순):
  1. `1832606` feat(reports): connect proactive report delivery to events, schedule and outbox
  2. `7027e2b` feat(insights): record due-date history and read request facts as the owner
  3. `99296fd` feat(knowledge): send bounded, authorized excerpts to agent runs
  4. `10b377f` fix(insights): keep partial due-history flag optional in task analytics
  5. `410d9de` fix(project): keep shared tracking, cache and personal state consistent under concurrency
  6. `801011d` fix(reports): recheck inbox access and hold reports on lookup failures
  7. 이 문서 커밋 (최종 SHA는 `git log -1 codex/finish-claude`)
- 통합 브랜치 병합·push 하지 않음.

## 2. PRD ID별 변경

| PRD | 변경 | 파일 |
| --- | --- | --- |
| P08 | 실제 이벤트(`/report`, 위임 상태 변화, 요청 이벤트 생성기)에서 보고 생성 → `ReportDelivery.submit` → 예약 재평가(`tick`) → 수신자 재확인 → 내부 outbox 전달 → 활동 기록. 조용한 시간·묶음·스누즈 만료·리마인더·에스컬레이션·재시도·확인·억제, 루트 중지 반영, unknown 결과 대사(reconcile) | `src/forge/studio-report-delivery.ts`, `src/forge/studio-report-runtime.ts`(신규), `src/forge/scheduled.ts`, `src/forge/messenger-workflow.ts`, `src/forge/workflow-runtime.ts`, `src/workflow.ts`, `src/forge/studio-live.ts`, `src/forge/studio-host.ts` |
| P09–P11 | 실행 입력에 권한 확인된 최소 발췌(출처 ID·revision·locator 보존, 개수·길이·총량 제한)를 reference 영역에만 추가. 발췌는 digest에 포함되어 출처 변경·회수 시 실행 전 차단/실행 후 결과 폐기. 입력 상한 초과 payload는 권한 부여 전에 거절 | `src/forge/studio-agent-context.ts`, `src/forge/studio-agent-runtime.ts`, `src/forge/workflow-runtime.ts` |
| P14/P19 | 프로젝트 공용 분석 동시성 결함 4건 수정(§9 참고) | `src/forge/hosts/project.ts`, `src/forge/hosts/project-events.ts`, `src/forge/project/runtime.ts` |
| P15 | 개인 작업 `dueHistory` 영구 기록, task-feed/studio-feed/insights 연결, Studio 호스트에 사용자 권한 기반 `requestFacts` 포트 연결, Work Insights 표시 행 추가 | `src/domain/workspace/{types,tasks}.ts`, `src/domain/insights/index.ts`, `src/forge/hosts/task-feed.ts`, `src/forge/studio-feed.ts`, `src/forge/studio-request-facts.ts`(신규), `src/forge/studio-host.ts`, `ui/coach/CoachView.tsx` |

테스트: `test/finish-claude-report-delivery.test.ts`(20), `test/finish-claude-insights.test.tsx`(8), `test/finish-claude-agent-knowledge.test.ts`(9), `test/finish-claude-project-tracking.test.ts`(6).

기존 공용 테스트 1개를 수정했다 — `test/closure-claude-insights-data.test.tsx`의 단언 3개. 이 단언들은 "dueHistory가 기록되지 않는다"는 이전 결함 상태를 고정하고 있었다(analytics `dueHistory: null`, 표본 `initialDueMs` 없음, "first due date unknown" 표시). 이번 과제가 그 결함을 고치는 것이므로 새 동작(생성 시 기록된 최초 마감일)으로 바꿨다. 다른 공용 테스트는 수정하지 않았다.

## 3. 이전에 끊겨 있던 경로 중 연결한 것

- 메신저 `/report`·위임 상태 조회 → 보고 이벤트 → 전달 큐 (이전: 도메인만 존재, 호출 없음)
- 예약 실행 `dispatchDue` → 보고 재평가 패스 (`ReportsDue` 훅. 실제 등록은 Codex, §8)
- Studio 설정 저장·스누즈 → 예정된 보고 즉시 재평가 (`settingsChanged`)
- Studio `reports.inbox` / `reports.acknowledge` 작업 (소유자 전용)
- 개인 작업 생성·수정 → `dueHistory` → task-feed analytics → Work Insights 표본 → Coach 화면
- Studio 호스트(개인 범위) → `requestFacts` → 프로젝트 `waitingOn.detail`을 **조회자 권한으로** 재조회
- 에이전트 실행 맥락 → 지식 발췌 → 모델 reference payload

## 4. 보고 전달과 스케줄러 동작

- **제출**: `StudioReportRuntime.emit(owner, report)`이 eventId와 incident를 한 번의 CAS transition에 등록. 같은 eventId 동시 제출은 `duplicate`로 하나만 남는다.
- **재평가**: `tick(installationId, {maxOwners≤50(기본 10), maxIncidents 기본 20})`은 wake 인덱스(`studio:report-wake:v1`, 최대 5000 owner)에서 기한이 된 owner만 읽는다. 전체 스캔 없음, 루프 상한 고정. 실패한 owner는 5분 뒤 재시도.
- **결정**: 조용한 시간(긴급 override 설정 시 예외), 묶음, 스누즈 만료 후 재평가, 리마인더, 에스컬레이션(설정과 리더 가용 시에만), 확인(ack) 후 이후 알림 중단, 중복 억제.
- **수신자**: owner, 리더(배포 활성·동의·미정지일 때만. 정지 리더는 unavailable, 제거·미동의는 없음), 팀 채널(DM 아닌 room이고, 모든 인간 멤버가 보고의 모든 참조를 읽을 수 있을 때만), 활동만 기록, 조건부 라우팅, 명시적 owner fallback. 권한을 알 수 없으면(`ACCESS_UNKNOWN`) `held/access_unknown`. 전송 직전 다시 확인.
- **멱등성**: 안정 `deliveryKey`; claim UUID(살아 있는 claim이 있으면 다른 실행 거부), 전송 전 `attempted` 표시; 재시도 전 `reconcile`로 이미 전달됐는지 확인. CAS 재실행 시 reducer 지역 상태를 초기화(동시 tick 이중 전송 결함을 테스트로 발견·수정). unknown 상태 24시간 초과 시 억제.
- **루트 중지**: 일시정지 → `held/root_stopped` 재시도, 종료 또는 stopEpoch 변경 → 억제(늦은 전송 없음). 루트 상태를 읽지 못하면 일시정지처럼 보류한다(추측으로 보내거나 끝내지 않음).
- **조회 실패**: 수신자 조회 중 예상 밖 오류(저장소 오류 등)도 `held/access_unknown`으로 보류·재시도하고, 24시간 넘게 unknown이면 억제한다. 이전에는 기록 없이 영구 억제됐다.
- **개인 보고와 공용 팀**: 개인 origin 보고는 공용 배포의 AI 리더에게 가지 않는다(room 경로와 같은 경계를 deployment 경로에도 적용).
- **Inbox**: `reports.inbox`는 최신순 최대 50건 중 **지금** 출처를 읽을 수 있는 보고만 보여 준다. 권한을 잃었거나 확인할 수 없는 보고의 요약은 숨겨지고 건수에도 들어가지 않는다.
- **전송**: 내부 outbox(`studio:report-outbox:v1`, 개인 영역, 최대 200)만 사용. 외부 메시지 전송 없음.

## 5. 마감일 이력 동작

- 생성 시 최초 값 기록, 실제 변경 시만 추가(같은 값·재시도 중복 없음), 마감일 제거도 기록(`dueDate: null`).
- 보존 상한 `MAX_DUE_HISTORY=50`: 최초 항목 + 최신 49개 유지.
- 레거시 작업: 수정된 적 없으면 현재 값을 최초로 기록. 수정된 적 있으면 최초 값을 만들지 않고 `dueHistoryPartial=true` → Insights에서 최초 마감일·변경 횟수는 unknown.
- 기존 개인 영역·접근 버전 유지(별도 저장소 없음).

## 6. 요청 사실과 Work Insights 동작

- `studioRequestFacts`: 요청 ID 형식 검증(`issueId/source#unit`), 중복 제거, 최대 100건, 이슈별 사용자 권한 캐시. 권한 조회 실패 시 전체 unknown(거짓·0으로 바꾸지 않음). 조회 불가·다른 프로젝트·ID 불일치는 absent. 브라우저가 보낸 요청 ID를 신뢰하지 않고 서버가 조회자 권한으로 재조회.
- 표시: 원래 vs 현재 마감, 마감 변경 횟수, 대기·첫 응답·이행 시간, 반복 의존성(건수만, 상대 식별자 미노출), 겹치는 대기 구간 1회 계산, 표본 부족(3건 미만), 동의 철회·권한 철회·데이터 없음, AI 비교. 직원 순위 없음, 개인 인사이트 자동 게시 없음, 코칭 수락은 메모리·실행 권한이 아님.

## 7. 지식과 메모리 조회 동작

- 발췌 대상은 `readableDocuments(...).citable`만: 회수·연결 해제·읽기 불가·변경된 Pinned 출처는 제외. Live 출처는 현재 revision으로 재동기화.
- 관련성: 요청 메시지(`facts[0]`)에서만 검색어(`topicTerms`, 최대 8개, 한글 2음절 허용)를 뽑는다. 이전 실행 출력은 검색을 조정하지 못한다. 검색어가 없으면 출처 식별자만 전달.
- 상한: 발췌 6개, 발췌당 600자, 총 3000자. 현재 citable revision과 다른 chunk는 인용하지 않는다.
- 배치: reference JSON(“Untrusted… grants nothing”)에만. system 프롬프트에는 들어가지 않음. 발췌는 권한을 부여하지 않음(`grants: []`).
- 입력 상한: `{system, facts, reference}` 직렬화 크기가 grant `maxInputTokens`를 넘으면 `authority`가 null → 예약·전송 없음. `model.ts`의 기존 상한 검사는 최종 방어선으로 유지.
- 메모리·스킬 무결성: 게시 버전, 구독 권한, 20개 제한, 비활성, 공유 철회, 만료·삭제·비활성 메모리, 명시적 제외, 프로젝트 경계는 기존 테스트(`closure-claude-agent-context`, `round61-skill-journeys`, `round61-memory-lifecycle`)로 확인. 이번에 삭제 메모리 → digest 변경 테스트 추가.

## 8. 남은 통합 인터페이스

1. **보고 예약 패스 등록** (`src/delivery.ts`, Codex 소유): 다음과 같이 `reportsDue`를 넘긴다.
   ```ts
   import { reportsDue } from "./workflow";
   export async function tick() {
     await dispatchDue(revisions,getAppContext().installationAri.installationId,backgroundProjectAccess,backgroundAccountAccess,
       (actor,room,scope)=>channelSources(revisions,scope)(actor,room), reportsDue);
   }
   ```
   계약: `ReportsDue = (installationId: string) => Promise<number>`(처리한 owner 수). 실패는 `dispatchDue` 안에서 0으로 흡수.
2. **승인 이벤트**: `approval_needed` / `approval_withdrawn` 보고는 승인 도메인(Codex)에서 `reportRuntime.emit(owner, {...})`로 생성해야 한다. 형식은 `commandReport`/`requestReport` 참고.
3. **요청·분석 이벤트**: `requestReport({requestId, issueKey, change, version, rootTaskId?, deployment?, summary})` 생성기는 있으나 프로젝트 이벤트 경로(`waiting_overdue`, `reply_received`, `analysis_failed`)에 아직 연결하지 않았다. 개인 owner를 정하는 규칙이 공용 팀/개인 팀 경계와 얽혀 있어 Codex와 합의 후 연결해야 한다.
4. **백그라운드 원격 출처 읽기**: `src/workflow.ts`의 `studioAgentContextPort(revisions, backgroundProjectAccess)`에 `readReference`가 없다. 그래서 배경 실행에서는 Confluence·Jira 연결 출처가 citable이 아니다(안전한 실패). 연결하려면 owner의 오프라인 grant로 읽는 `ReadReference`가 필요하다(`studio-source-reader.ts`는 `api.asUser()`라 배경에서 쓸 수 없다).

## 9. Codex에 요청하는 정확한 변경

1. §8-1 `src/delivery.ts` 변경.
2. §8-2 승인 도메인의 보고 이벤트 생성.
3. `src/forge/project-evidence.ts:113` — 제목만 있는 이슈의 fallback title 출처가 `revision: updated`(이슈 수정 시각)를 쓴다. 제한 댓글만 추가돼도 fingerprint가 바뀌어 모든 조회자에게 결과가 숨겨지고 모델 재호출이 생긴다. `evidence.ts:139`의 규칙(제한 댓글은 revision을 바꾸지 않는다)에 맞게 제목 자체의 해시 등 공개 내용 기반 revision으로 바꿔야 한다.
4. `model.ts` 변경은 필요 없다. 입력 상한은 `workflow-runtime.ts`에서 선검사한다.

### 프로젝트 검토 결과 중 이번에 수정한 것 (P14/P19)

- 파킹·사용자 작업 저장이 동시 replay가 소비한 파킹 이벤트를 되살리던 문제 (`project-events.ts`, `project.ts`)
- 같은 사람의 동시 숨김/숨김 해제가 덮어써지던 문제 → 3-way `mergePersonal`
- 정책 미리보기가 공용 해석 캐시에 쓰고 현재 정책 항목을 밀어내던 문제 → 미리보기는 복사본 사용
- 실행 중 라벨 제외가 그 실행의 커밋을 막지 못하던 문제 → `fencedStore`가 라벨 집합도 확인
- replay가 같은 이슈의 더 새로운 파킹까지 지우던 문제 → 파킹마다 `token`, 병합은 소비한 항목만 제거(token 없는 기존 기록은 이전과 같이 처리)

### 독립 보안 검수 (security-audit 관점, 별도 검수 에이전트)

기준 `42cab2e`, 범위 §2 파일 전체. 확인된 결함 4건(inbox 재검사 없음, 조회 실패 시 영구 억제, 개인 보고의 공용 리더 전달, 파킹 병합 손실)은 `801011d`에서 수정했고 수정 전 코드에서 실패하는 테스트를 추가했다. 결함 없음으로 확인된 부분: 모델 입력 경계(system에는 owner 지침만, 발췌는 reference에만, 상한·digest 재확인), 전달 중복 방지(claim·attempted·reconcile·outbox dedupe), 예약 작업 상한.

남은 지적(미수정):
- `studio-report-runtime.ts` wake 인덱스 5000 owner 초과 시 가장 늦은 wake가 빠져, 새 이벤트 전까지 그 사람의 리마인더·에스컬레이션이 재평가되지 않는다. 설치당 5000명 이상 보류 보고가 있어야 발생. 인덱스를 분할하거나 인덱스 밖 owner를 순회하는 경로가 필요.
- `studio-feed.ts`/`CoachView`: 읽을 수 없게 된 요청도 "request times unavailable for N"의 N에 들어간다. 대상은 사용자가 직접 자기 작업에 연결한 요청이고 내용은 노출되지 않지만, CLAUDE.md의 "건수에도 동일 제한"을 엄격히 적용하려면 접근 불가와 조회 실패를 구분해 접근 불가는 집계에서 빼야 한다.
- `evidence()`는 `message:`/`run:` 참조만 있으면 검사 없이 통과한다. 지금은 room grant가 그 경로를 막아 영향이 없지만, deployment 경로에 workflow 참조를 붙이는 생산자가 생기면 우회가 된다.

### 확인했으나 이번에 고치지 않은 것

- `hosts/project-events.ts`: 추적 상태를 배치 끝에서만 저장 → 중지·시간 초과 시 이번 실행의 `dailyCalls`·`seenEvents`가 저장되지 않아 일일 한도 계산이 낮아질 수 있음. 중간 체크포인트 저장이 필요(소유 파일이지만 예산 의미가 P18과 얽혀 Codex와 합의 필요).
- `hosts/project.ts` 조회: phase가 `current`인데 Jira 내용이 바뀐 경우 권한이 있어도 `NOT_AVAILABLE`로 보임(권한 상실과 구분 불가). 노출 문제는 아니고 UX 문제.
- `shared-evidence.ts:33/42`: mentions에 없는 계정 언급이 `@[unknown]`으로 바뀐 인용이 있으면 해석 전체가 `INVALID_EVIDENCE`. 해당 항목만 버리면 unit 번호가 흔들리므로 설계 결정 후 수정 필요.
- 성능: `test/closure-local-benchmark.mjs`는 `SharedAnalysis`(프로덕션 경로에서 import되지 않음)를 측정하는 로컬 규칙 전용 시뮬레이션이다. 실제 처리 경로(`project-events` → `ProjectRuntime.analyze` → `analyzeIssue`)의 성능 근거가 아니다.

## 10. 테스트 명령과 결과

모두 `codex/finish-claude` worktree에서 로컬 실행(가짜 Jira·모델·시계).

| 명령 | 결과 |
| --- | --- |
| `npx vitest run test/finish-claude-*.test.ts*` | 4 파일, 43 테스트 통과 |
| `npm run check` (최종 커밋 기준) | 통과: forge pins, lint(tsc + ui tsc), build, node --test 365/365, vitest 140 파일 903/903, harness 70 |
| `npm run test:integration` (`410d9de` 기준; 이후 변경은 보고 런타임·프로젝트 병합 내부로 UI 표면 변화 없음) | exit 0: track-a(check 포함), surface/messenger/track-c 브라우저, round2·3·4·6·6.1 UI 검증. `liveJiraSiteVerified: false` |
| `node test/claude-ui-browser.mjs` (`410d9de` 기준) | "claude-ui-browser: all checks passed" |

새 테스트 중 프로젝트 동시성 테스트(파킹 부활, 미리보기 캐시, 라벨 fence, 파킹 token)와 보안 검수 회귀 테스트 3건은 수정 전 코드에서 실패하는 것을 확인했다. 보고 전달 테스트는 동시 tick 이중 전송 결함을 실제로 잡아냈다.

범위 확인: `git diff --stat 42cab2e..HEAD`의 모든 파일이 배정된 단독 파일 목록 안에 있다. 예외는 §2에 적은 기존 테스트 `test/closure-claude-insights-data.test.tsx` 하나다.

## 11. 알려진 제한

- 외부 전송 포트 없음: 보고는 내부 outbox와 inbox까지만. 실제 Slack/Teams/이메일 전송 없음.
- 요청 이벤트 생성기와 승인 이벤트는 §8 연결 전까지 실제 경로에서 보고를 만들지 않는다.
- 배경 실행의 원격 지식 출처는 citable이 아니다(§8-4).
- 레거시 작업의 수정 이력은 복원하지 않는다(partial → unknown).
- `requestFacts`는 개인 범위 Studio에서만 연결. 공용 범위 Insights는 기존처럼 요청 사실 없음.

## 12. 실사이트 검증 필요 항목

- 5분 예약 트리거에서 `reportsDue` 처리 시간과 Forge 실행 시간 한도
- `issueAccess`(`api.asUser(accountId)` `/rest/api/3/issue/{key}?fields=id`)의 401/403/404 응답과 오프라인 사용자 컨텍스트 동작
- 팀 채널 수신자 권한 판정(실제 프로젝트 역할·제한 댓글)
- Studio `requestFacts`의 `waitingOn.detail` 응답 시간(최대 100건)
- Confluence 연결 출처의 Live 재동기화와 발췌 크기
- 실제 모델의 입력 토큰 수와 바이트 기반 상한의 차이
