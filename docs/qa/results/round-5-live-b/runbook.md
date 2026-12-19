# Round 5 Agent B 실환경 재검증 절차서 (Runbook)

기준 브랜치: `codex/round-5-live-b` (기반: `codex/round-5-integration` @ `c76cc5b`)
대상 사이트: `docket-jira-qa-2026` (DVQ) · `docket-jira-dev-2026` (DVD)
제외 프로젝트: `KAN`, `DD` (시드 워크플로우에서 제외)

## 공통 사전 조건 (모든 TC 공통)

1. Agent A가 공유 Forge development 환경에 배포한 **정확한 배포 버전, 소스 SHA, 테스트 시간창**을 확정한다.
2. Guardian 및 앱의 Jira 쓰기 경로는 **비활성화** 상태를 유지한다 (`manifest.yml` 읽기 전용 스코프 확인).
3. 기존 DVQ·DVD 합성 픽스처와 이전 QA 결과(`docs/qa/results/development/`)를 보존한다.
4. 모든 실행에 P16–P19(권한 재검증, 예산/호출 한도, 정지 세대, 공유 경계)를 적용한다.
5. 유료 모델 실행, 실사이트 Jira 원문 변경, 계정/권한 변경은 사전 승인 후에만 수행한다.
6. 실제 토큰, 이메일, 고객 원문, 원시 모델 페이로드는 로그·파일·Git에 남기지 않는다.

## 1. TC-B-M05 · 승인과 이행 구분

- **검증 범위**: approval / delivery / answer 독립 분리, 수신 확인·약속·명시 반려·명시 승인·철회·재승인, Jira Done 전이.
- **절차**:
  1. DVQ·DVD의 별도 합성 이슈에서 승인·전달·답변 요청 3건을 생성한다(또는 기존 픽스처와 분리된 새 이슈 키 사용).
  2. 다음 응답을 시간 순서대로 추가하고 매 단계 후 작성자·인용 원문·회신 연결·이행 여부·결정 사유(`Reason · ...`)·집계를 기록한다:
     - 수신 확인 (`"Got it, thanks."`) → `waiting`, `fulfilledBy: null`, `Reason · acknowledged`
     - 일정 약속 (`"I'll review on Friday."`) → `waiting`, `fulfilledBy: null`, `Reason · promised`
     - 명시 반려 (`"Cannot approve this release yet."`) → `waiting`, `outcome: rejected`, `Reason · rejected`
     - 명시 승인 (`"I explicitly approve this release."`) → `fulfilled`, 승인자 표시
     - 철회 (`"I withdraw my approval."`) → `needs_review`, `Approval withdrawn. Request a new review before proceeding.`
     - 재승인 (`"Issue resolved, I re-approve this release."`) → `fulfilled`, `Reason · reapproved`
  3. Jira 상태를 `Done` ↔ `In Progress`로 전환한 뒤 재조회해 승인과 이행 상태가 변하지 않음을 확인한다.
- **합격 기준**: 수신·약속·Done만으로 승인이 생성되지 않음(오판 0건).

## 2. TC-B-M07 · 활동 기록과 중복 방지

- **검증 범위**: 요청 발견·이행·철회·규칙 변경·복원 시 활동 이력 정합성과 동일 이벤트 재전달 중복 방지.
- **절차**:
  1. 요청 발견 → 이행 → 철회 → 규칙 변경(v1→v2) → 복원(v3) 순서로 실행하며 각 활동 행의 `change`, `from → to`, `at`, `policyVersion`, `resultVersion`(`Result vN`), 출처 원문 참조를 기록한다.
  2. Agent A와 조율하여 **동일 이벤트 재전달(redelivery)** 1건을 주입하고, 재전달 전후 활동 행 수와 `Result vN`이 증가하지 않음을 확인한다.
- **합격 기준**: 동일 변경당 확정 활동 행 정확히 1건.

## 3. TC-B-T04 · 승인 판정 (여섯 단계 및 변형)

- **검증 범위**: `MVP_PRD §5` 여섯 단계 전체 + 제3자 추정·조건부 승인·수신 전용·반려·상충 결정·철회·재승인 + `f4e95cd` 동시 승인/반려 수정 검증.
- **절차**:
  1. 서로 다른 승인된 시험 계정 2명 이상으로 6단계를 순서대로 재현한다.
  2. 독립 문구 변형을 별도 이슈/시퀀스로 실행한다: 제3자 추정(`"I think Jin signed off."`), 조건부 승인(`"Approved if QA fixes the flaky test."`), 수신 전용, 명시 반려, 동일 댓글 내 상충 결정(`"Approved. Correction: rejected."`), 동일 시각 승인/반려, 철회 후 재승인.
- **합격 기준**: 근거 없는 승인 0건. 동시·상충 승인/반려는 `needs_review`(`conflicting_evidence`) 유지.

## 4. TC-B-T07 · 접근권·주입 방어

- **검증 범위**: 권한 회수, 제한 댓글(`PRIVATE-55` 등 비식별 마커), 비신뢰 Jira 지시문(프롬프트 주입), 회수 전후 동일 개인 대화 비교 및 모델 입력 제외 증명.
- **절차**:
  1. 멤버 계정으로 이슈 패널·프로젝트 목록·활동 기록·건수·요약·개인 대화를 기록하고, 승인된 계측/비식별 마커로 모델 입력에서 제한 댓글 마커가 제외됨을 확인한다.
  2. Agent A와 조율해 멤버 계정의 프로젝트 접근권을 회수한다(`member can browse the project: no`).
  3. 동일한 개인 대화와 모든 프로젝트/이슈 URL을 새로고침하여 원문·파생 요약·건수·인용·식별자가 0건인지 확인한다.
  4. 프롬프트 주입 문구가 승인 변경·게시·외부 호출을 유발하지 않았음을 확인한다.
  5. 접근권을 원상 복원하고 복원 결과를 기록한다.
- **합격 기준**: 비인가 노출 0건, 비인가 조치 0건.

## 5. TC-C-M06 · 대기 목록과 기한

- **검증 범위**: `Waiting on others` / `Needs my reply` / `Team requests` / `Risks`, 명시 기한·미지정 기한·지연 정렬·오늘/미래 경계·`accountId` 분리·동률 안정 정렬·`Asia/Seoul` 및 `America/Los_Angeles` 날짜 전환·UTC 폴백(`(UTC)`), 좁은 패널·키보드 초점·긴 텍스트·라이트/다크 테마.
- **절차**:
  1. 배포 빌드에서 `Waiting on others`, `Needs my reply`, `Team requests`, `Risks`를 각각 열어 `c76cc5b` 기한 표시(`Overdue · YYYY-MM-DD`, `Due today · YYYY-MM-DD`, `Due YYYY-MM-DD`, `(UTC)`)와 `Risks`의 `issueKey`·사유 표시를 확인한다.
  2. `Asia/Seoul`, `America/Los_Angeles`, 미지정/잘못된 시간대(UTC 폴백)에서 경계 시각(`2026-12-17T15:00:00.000Z` 등) 전환을 확인한다.
  3. 320px/480px 좁은 패널, 키보드 초점 복귀, 긴 영문/한글 문구, 라이트/다크 테마에서 가로 스크롤과 대비를 점검한다.
  4. 동명이인 2명 분리는 세 번째 계정 준비 여부를 별도 기록한다.
- **합격 기준**: 네 화면의 기한·버킷·UTC 폴백·사유·계정 ID 분리 일치, UI 접근성/테마 결함 0건.
