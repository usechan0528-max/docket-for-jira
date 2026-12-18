# Track B 통합 어댑터 인계

> 2차 연결(호스트 계층, 첫 통합 모의 판정, Track A 변경 요청, Track C 피드)은 [track-b-round-2.md](track-b-round-2.md)를 본다.

## 연결한 것 (`src/domain/integration/`)

| 포트 (소비 측) | 어댑터 | 구현 기반 |
| --- | --- | --- |
| actions `PolicyDecider` | `createPolicyDecider` | approvals `evaluate` → policy `decideAction` (승인함과 같은 정책 로더·Jira 권한 재조회) |
| actions `ApprovalVerifier` | `createApprovalVerifier` | approvals `claimApprovedAction`, `computeChangeHash` |
| actions `SafetyGate` | `createSafetyGate` | safety-center `emergencyActive`, `stopCheck` |
| conversion `PrivateTaskReader` / `PrivateTaskLinker` | `createPrivateTaskReader` / `createPrivateTaskLinker` | workspace `getTask`, `system.linkConvertedIssue` |

공통 입력 포트 `ActionTargetResolver.resolve(installationId, TargetRef)`는 이슈 ID를 서버에서 `{projectId, issueKey}`로 바꾼다. 알 수 없으면 모든 어댑터가 닫힌 쪽(disabled / missing / STOPPED)으로 처리한다.

## 결정 사항

- 종류 매핑: comment→post_comment, assignee→change_assignee, priority→change_priority, due_date→change_due, transition, create_issue. `convert:` 액션의 create_issue는 `convert_private_task`.
- 정책이 require_approval이어도 승인자가 확인 사용자 본인뿐이면 실행기의 최신 초안 확인(해시·버전)으로 충족되므로 `automatic`으로 넘긴다. 다른 승인자가 있으면 `require_approval`.
- 해시 결합: 실행기의 payloadHash와 승인의 changeHash는 계산 방식이 다르다. 승인 요청을 만들 때 `actionApprovalAfter(draft, display)`로 `after.docketAction = {actionId, draftVersion, payloadHash}`를 넣는다. 검증 시 어댑터가 액션 종류·해석된 대상·현재 Jira 버전·이 바인딩으로 changeHash를 다시 계산해 비교한다. 다른 본문, 다른 초안 버전, 다른 액션, 바뀐 대상 버전은 통과하지 않는다.
- 클레임 키는 `dispatchKey(installationId, actionId, draftVersion)`이다. 승인 하나는 디스패치 하나만 허용하고, 같은 디스패치의 재시도(예: Emergency Stop으로 막힌 뒤 재개)는 클레임을 재생한다.
- 사유 매핑: 만료→expired, 거절→rejected, 대체·취소·대상 변경→superseded, 해시 불일치→hash_mismatch, 실행자 불일치·이미 클레임·정책 거부→not_eligible.

## 레인 변경

- workspace: `PersonalTask`에 선택 필드 `jiraIssueKey`, `jiraConversionId` 추가. `system.linkConvertedIssue(scope, taskId, issueId, meta?)`가 이 둘을 함께 기록한다. 테스트: `test/workspace-private-tasks.test.mjs` 마지막 항목.

## 테스트

- `test/track-b-integration.test.mjs` 14건: 승인된 액션 1회 쓰기와 재전송 재생, 다른 본문·초안·대상 버전 거부, disabled 정책 무쓰기, 다른 액션 사용 불가, 실행자·만료·설치 바인딩, 거절, Emergency Stop 차단 후 재개, 프로젝트 영역 일시정지, 소유자 전용 변환·링크 1회. 모든 경우 가짜 Jira 쓰기 수를 정확히 검사한다.
- `npm run check` 통과 (node 268, pytest 70).

## 남은 공백

- SafetyGate는 `LIMIT_REACHED`를 만들지 않는다. 쓰기 한도는 정책 결정(`LIMIT_EXCEEDED`→disabled)에 의존한다. 사용량(`usage`)은 정책 로더가 제공해야 한다.
- SafetyGate는 설치·프로젝트 영역만 본다. 에이전트·팀·작업 범위 정지는 사용자 확인 쓰기에 작업 ID가 없어 연결하지 않았다.
- PolicyDecider는 항상 `initiatedBy: "user"`로 평가한다. 실행기 포트에 `proposedBy`가 없어 AI 제안 초안의 규칙 매칭은 사용자 기준이다.
- 승인 검색은 설치의 승인 목록을 훑는다. 실제 Forge 저장소에서는 `(actionId, draftVersion)` 색인이 필요하다.
- 링커는 버전 확인 뒤 내부 갱신 사이에 경합 창이 있다. 링크 필드만 추가하므로 내용은 바뀌지 않는다.
- Forge 리졸버 등록과 실제 Jira/저장소 어댑터는 범위 밖이다.
