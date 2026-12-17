# Track B 인계 · 02-review / project-runtime

브랜치 `codex/track-b` · 요구사항 P02, P14, P16, P17, P19 · 선행: [request-engine](track-b-request-engine.md)

## 산출물

- `src/forge/project/runtime.ts` — `ProjectRuntime`. 전수 탐색(`reconcile`), 이벤트(`handleEvent`), 대기열 처리(`runPending`), `analyzeNow`, `pause`·`resume`, `setMode`(Automatic·Manual), `setExcludedLabels`, `applyPolicy`, `disable`, `status`, `results`, `activity`.
- `src/forge/project/types.ts` — 포트: `ProjectJiraPort`(목록 페이지·이슈 조회, 쓰기 없음), `ResultStore`(결과+활동 조건부 동시 확정), `RefreshSignals`(내용 없는 갱신 신호).
- `src/forge/project/memory-store.ts` — 참조용 메모리 저장소.
- `test/project-runtime.test.mjs` — A19, A22, A27–A31, A36, A37, 원자 확정, 지침 변경 재처리.

## 처리 규칙

- 탐색·이벤트·대조가 같은 이슈 대기열과 같은 분석 경로를 쓴다. 순서는 요청 우선(이벤트·Analyze now) → 미완료 또는 30일 내 갱신 → 갱신 최신순이다.
- 확정 조건: 실행 시작 시 중지 세대가 그대로이고, 활성·비중지 상태이며, 대상에서 빠지지 않았고, 저장된 원문 버전보다 새롭다. 결과와 활동은 `expectedResultVersion` 조건으로 한 번에 저장한다.
- 공유 가능 원문 지문이 같으면(제한 댓글만 추가된 경우 등) 모델 호출·활동·신호가 없다.
- 삭제·이동·접근 회수는 중지 중에도 즉시 결과와 활동을 제거한다. 비활성 프로젝트는 이벤트를 무시하고 아무것도 노출하지 않는다.
- 일일 한도는 UTC 날짜별 프로젝트 모델 호출 수다. 초과분은 `held`로 남고 다음 날짜에 자동 모드에서 재개한다.
- `complete`는 목록 대조가 끝나고 대기·재처리·보류·실패가 0일 때만 참이다.

## Track A 연동 매핑

- `ProjectJiraPort.getIssue` ← A의 `collectEvidence`(src/forge/evidence.ts). 필요한 변환: `Source.text`의 `@[accountId]` → `mentions`, 인용·코드 블록 구분(현재 A 어댑터는 평문만 제공), text 블록 URL·첨부 → `references`, `NOT_AVAILABLE` → `unavailable`, `SOURCE_INCOMPLETE` → `complete=false`, `sourceVersion`은 이슈 updated ms.
- `ResultStore` ← A의 `RevisionStore`(버전+이력 한 행 조건부 쓰기)로 구현 가능.
- 큐·재시도·중지 세대는 A의 run-engine이 준비되면 `runPending`의 순차 루프를 Async Events 소비자로 교체한다.

## 미검증

실제 Forge 이벤트 수신, 대량 처리 비용·지연, Realtime 신호 전송, 실제 저장소 원자성은 실사이트 검증 항목이다.
