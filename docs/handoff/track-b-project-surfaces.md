# Track B 인계 · 02-review / project-surfaces

브랜치 `codex/track-b` · 요구사항 P02, P05, P08, P10, P12, P14 · 선행: [project-runtime](track-b-project-runtime.md)

## 산출물

- `src/forge/project/surfaces.ts` — `ProjectReviewService`. 네 화면이 호출할 리졸버 계층이다.
  - Waiting On: `waitingOn(viewer, tab)`, `hide`·`unhide`(개인 두 탭에만 적용), `needsReview`(요청과 신고 분리).
  - Completion Check: `completionCheck(viewer, issueId)` — 검토 → 대기 → 이행 → 제외 순서, “Done · unresolved items” 표기, 접근 불가 시 건수 없이 `NOT_AVAILABLE`.
  - Agent Activity: `activity(viewer, filters)` 25건 페이지, 빈 상태 구분, `activityDetail`(당시 행과 현재 요청 대조).
  - 신고·정정: `report`는 상태를 바꾸지 않는다. `correct`는 지정 검토자만, `expectedVersion`으로 동시 저장을 거부한다. 결정은 근거 키와 지침 버전을 저장하고, 둘 중 하나라도 바뀌면 해당 요청을 `decision_conflict`로 검토에 보낸다.
  - 지침: `previewPolicy` → `publishPolicy`(미리보기 토큰·기준 버전·관리자 필수) → `restorePolicy`(초안 복제 후 다시 미리보기·배포). 근거 없는 승인·자동 게시·권한 우회 문구는 `UNSAFE_INSTRUCTION`으로 거부한다.
  - 후속 초안: `followUpDraft`·`copyDraft`는 요청자 본인, 단일 타 응답자, 대기 상태, 최신 결과 버전일 때만 허용한다. `postDraft`는 항상 `NOT_SUPPORTED`이고 Jira 쓰기 경로는 없다.
  - Agent Settings: `settingsView`, `updateSettings`(관리자·버전 조건) — 모드, 중지, 제외 라벨, 일일 한도, 검토자.
- `src/domain/review/instructions.ts` — 지침 초안 검증과 정규화.
- 요청 엔진 확장: `RequestPolicy.rules.requireLinkFor`(QA 보고서 링크 필수 규칙), `instructionsVersion`(구조화 규칙만 바뀌면 검증된 해석을 재사용해 모델 호출 0회).

## 미구현·미검증

- React 화면(`ui/project`)은 Track A의 UI 셸·ADS 컴포넌트가 병합된 뒤 이 서비스 위에 구현한다. 현재 브랜치에는 React 도구가 없다.
- 결정·신고·숨김·초안·지침 이력은 서비스 메모리에 있다. Track A `RevisionStore`로 영속화해야 한다.
- 근거 단위 가시성은 런타임 재분석(제한 댓글 제거)과 이슈 단위 접근 검사로 처리한다. 재분석 전 짧은 구간은 `results().current`에서 제외되는 것으로 보호한다.
