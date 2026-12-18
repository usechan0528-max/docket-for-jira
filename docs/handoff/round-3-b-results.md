# 3차 Track B 결과 · Jira 분석·승인·안전 제어

[3차 지시문](round-3-b.md) · [2차 B 인계](track-b-round-2.md) · [2차 통합 기록](round-2-integration.md)

- 브랜치 `codex/round-3-b` · 기준 SHA `6991858` (`git merge-base HEAD codex/round-2-integration`)
- 담당 02(review), 04(workspace). 공용 셸·리졸버·manifest·패키지는 변경하지 않았다.
- 모든 검증은 가짜 Jira·모델·예산·SQLite 저장소로 수행했다. 실사이트 검증은 없다.

## 커밋

| 커밋 | 내용 | 지시 항목 |
|---|---|---|
| `0051123` | 시간창별 Jira 변경량 한도를 쓰기 직전에 원자적으로 예약 | 3 · 디스패치 직전 재검증, P16.3 |
| `6f41253` | C용 권한 재검증 근거 피드(대기·승인·위험) | 1 · C 인계 |
| `c854f18` | 죽은 작업자가 남긴 Release Review `running` 단계 회복 | 3 · 부분 실패와 안전한 재시도 |
| `7bf1380` | 원장 예외 fail-closed, 미래 시각 정리 방지, 피드 완결성·리소스 ID, 늦은 작업자 펜싱 | 독립 검수 지적 1–7 |
| (이 문서) | 결과 인계 | — |

## 1. Jira 변경량 한도 (P16.3)

**문제.** `PolicyLimits.maxJiraWritesPerWindow`는 정책 판정의 사전 검사에만 쓰였다. 사용량은 로더가 주입한 값이었고, 실제 쓰기를 세는 운영 경로가 없었다. 동시에 확인된 여러 쓰기가 함께 한도를 넘을 수도 있었다.

**변경.**
- `createSafetyGate`에 선택적 `volume`(`WriteVolumeLedger` + `limit()`)을 추가했다. 정지 검사 다음, 쓰기 직전에 프로젝트별 슬라이딩 창(기본 1시간, `JIRA_WRITE_WINDOW_MS`)에 해당 `dispatchId`를 예약한다.
- 원장 예약이 예외를 던져도 `LIMIT_REACHED`로 닫는다. 디스패치는 `blocked`, 초안 잠금은 해제된다(검수 지적 1).
- 정리는 행의 최신 시각과 호출 시각 중 이른 쪽을 기준으로 한다. 시계가 앞선 호출 하나가 살아 있는 항목을 지우지 못한다(검수 지적 7).
- Jira가 명시적으로 거절한 시도(`failed`)도 한 칸을 쓴다. 과소 전송 방향의 의도된 보수 처리다(검수 지적 8).
- 예약은 `RevisionWriteVolume`가 프로젝트 행 하나에 대한 `RevisionStore.transition`으로 처리한다. 만료분 정리, 한도 확인, 추가가 한 번의 조건부 쓰기다.
- 같은 디스패치를 다시 예약하면 성공으로 처리해 한 번만 센다. 한도·원장 조회 실패는 `LIMIT_REACHED`로 닫는다(fail closed).
- 한도를 넘으면 디스패치를 `blocked`로 남기고 Jira 호출은 0회다. 호스트 코드는 `BUDGET_HELD`이고 초안 잠금은 풀린다. 창이 지나면 같은 초안을 한 번 보낼 수 있다.
- `preview`에 `limitReached`를 추가했다. 가득 차면 `canConfirm: false`다.
- 한도 값은 승인 정책 로더(`ports.policy.load`)의 `limits.maxJiraWritesPerWindow`를 그대로 쓴다.

**테스트.** `host-jira-actions.test.ts` 5개 추가
- 한도 2에서 동시 확인 3건 → 쓰기 2건, 1건 `BUDGET_HELD`
- 재생은 한도를 다시 쓰지 않음, 창 경과 후 1회 전송
- 프로젝트별 집계, 정지 상태에서는 예약 없음, 원장 CAS·설치 격리
- 원장 예외 시 `BUDGET_HELD`·`blocked`·편집 가능·Jira 0회, 미래 시각 예약이 기존 항목을 지우지 않음

## 2. Track C 근거 피드

`personalEvidenceFeed(deps, caller) → HostResult<EvidenceFeedPage>` (`src/forge/hosts/evidence-feed.ts`, 계약은 파일 머리말)

- **서버 내부 전용.** C의 호스트에서 서버가 만든 `Caller`로만 호출한다. Jira 쓰기와 모델 호출이 없다.
- **권한 재검증.** 대기 요청은 `projectHost`의 `waitingOn`(me·others)을 거친다. 프로젝트 열람, 이슈별 접근, 현재·미변경 공용 결과가 매번 다시 확인된다. 승인은 `approvalsHost`의 `awaiting_me`을 거치며 범위 권한·승인자 자격·현재 대상이 확인된다.
- **최소 정보.** 항목에는 ID·상태·기한 구간·위험 사유·경로만 있다. 인용, 댓글 본문, 산출물 문구, 이름, 근거는 없다. 본문은 경로를 열 때 다시 권한을 확인해 보여 준다.
- **건수와 완전성.** `counts`는 반환된 항목 수와 같다. 열람 권한이 없는 프로젝트는 조용히 빠진다. 읽기에 실패한 프로젝트는 `complete: false`로 표시한다. 이때 0이 아니라 "확인 불가"로 보여야 한다.
- **`fingerprint`.** 항목의 출현·소멸·상태 변화로 바뀐다. 사라진 항목의 파생 자료는 지우고, 파생 결과를 이 값으로 다시 만든다.
- **`overview`·`resourceIds`.** C의 `PersonalOverviewFeeds` 형식(`waitingOn`, `risks`)과 승인 목록이다. `issueKey` 필드에는 이름공간이 붙은 리소스 핸들(`issue:<id>`, `key:<이슈 키>`, `project:<id>`, `approval:<id>`)을 넣고, `resourceIds`가 그 전체 집합이다. `hasResourceAccess`는 이 집합으로 만든다.
- **완결성 규칙(검수 반영).** 후보가 50개를 넘거나 형식이 틀린 ID가 있으면 `complete: false`다. 승인 목록 조회 실패는 항상 "확인 불가"로 본다. 프로젝트별 조회는 직렬로 수행하며, 두 번째 조회부터 저장소 행이 바뀌지 않음을 시험했다.

**테스트.** `host-evidence-feed.test.ts` 7개
- 대기 요청 노출과 인용문 비노출, 이슈 권한 철회 시 항목·건수·지문 재계산, Jira 쓰기 0
- 프로젝트 권한 상실 시 전체 0건이고 `complete` 유지, 읽기 실패 시 `complete: false`
- 승인자에게만 승인 항목 표시, 결정 후 사라짐
- 호출자 없음 거부, 피드 조회 시 모델 호출 0
- 후보 51개·잘못된 ID·승인 조회 실패 시 `complete: false`, 반복 조회 시 저장소 행 불변, 모든 overview 항목이 `resourceIds`에 포함

## 3. Release Review 단계 회복

**문제.** 작업자가 단계 실행 중 죽으면 QA 또는 PM이 `running`으로 남았다. 그러면 재시도도 재실행도 할 수 없었다(2차 인계의 남은 공백).

**변경.**
- 단계 임대 `stageLeaseMs(limits) = timeoutMs × 2 + 60초`가 지나면, 다음 전달이 그 단계를 `failed`·`interrupted`·재시도 가능으로 닫는다.
- 잃어버린 시도가 이미 모델을 호출해 과금됐을 수 있으므로 `modelCalls`에 1을 더한다. 4회 상한 쪽으로 보수적이다.
- 자동 재실행은 하지 않는다. 사용자가 명시적으로 재시도해야 하며, 재시도는 기존 `maxStageAttempts`와 호출 상한을 따른다.
- 각 모델 호출 직전에 작업 버전 조건부 커밋으로 펜싱하고 임대를 갱신한다. 회복된 단계를 늦게 깨어난 작업자가 다시 모델에 보내지 못한다(검수 지적 4).
- 임대 안의 중복 전달은 아무것도 하지 않는다. 모든 전이는 기존과 같이 작업 버전 조건부 쓰기다.

**테스트.** `host-release-review.test.ts` 2개
- 임대 안에서는 유지, 경과 후 `interrupted` 종료, 늦은 중복 전달 무시, 재시도 후 QA 1회·PM 1회로 완료, `modelCalls` 3
- Jira 읽기에서 멈춘 작업자가 회복 이후 깨어나도 모델 호출 0, 예산 예약 0

## 검증 결과

| 명령 | 결과 |
|---|---|
| `npm run check` (검수 반영 후) | 통과. Node 303, Vitest 380(이번 추가 14), Python 70. anyio 폐기 예정 경고 1 |
| `npm run test:integration` (검수 반영 후) | 통과. check 전체 + 가짜 Bridge Chrome 검사 4종(네 진입점·권한 변경·좁은 패널, Messenger, Track C UI, 2차 C 다섯 화면) |
| 대상 테스트 | `host-jira-actions` 21, `host-evidence-feed` 7, `host-release-review` 17, `release-team.test.mjs` 22 통과 |
| 독립 검수 | `haiku-reviewer`가 `6991858..c854f18`를 읽기 전용으로 검수. 지적 1–7 반영, 8은 의도로 문서화 |

## 모의 대 실사이트

| 항목 | 모의 | 실사이트 |
|---|---|---|
| 변경량 한도 예약 | 통과(가짜 Jira·SQLite) | 미검증. 실제 Forge SQL에서 동시 예약 경합 확인 필요 |
| 근거 피드 | 통과(가짜 Jira·모델) | 미검증. C 호스트 연결 전 |
| 단계 회복 | 통과(가짜 큐·시계) | 미검증. Forge 비동기 이벤트 재전달 간격 확인 필요 |
| M01–M10 · T01–T08 (02/4) | 2차 기록 그대로 모의 통과 | **blocked**. 실제 Jira Cloud 두 환경·Forge 배포·앱 ID 없음 |
| Guardian · Safety Center · 승인 후 쓰기 | 게이트 닫힘 확인 | **보류**. 읽기 전용 관문 통과와 별도 승인 전 실행하지 않음 |
| Rovo 결정 (07/2) | — | A 전체 회귀 이후. 아직 결정하지 않음 |

## 남은 관문

1. **02/4 첫 통합.** A가 등록된 앱 ID와 Forge 로그인, 두 검증 환경을 준비해야 한다. 그 뒤 B가 같은 읽기 전용 빌드로 M01–M10과 T01–T08을 실행한다. 환경·리비전·역할별 계정·기대/관찰 결과·쓰기 0·Guardian 호출 0을 기록한다. 그때까지 02/4는 blocked다.
2. **Guardian·실제 쓰기.** 위 관문 통과와 별도 승인 후 테스트 환경에서만 검증한다. `FIRST_INTEGRATION_GATES`는 그대로 닫혀 있다.
3. **Rovo.** A 회귀 이후 결정을 기록한다. 채택 시 B01·T10·A38을 실행하고 A 재회귀를 요청한다.

## 다른 트랙 요청

### Track A
- **등록.** `jiraActionsHost`가 아직 `src/forge/interactive.ts`에 등록되지 않았다. 등록할 때 `RevisionWriteVolume`가 기본으로 쓰이고, 정책 로더의 `limits`가 한도의 원천이 된다. 현재 승인함 경로는 `policy.load`가 `disabled`인데, 쓰기를 열기 전에 실제 정책 로더가 필요하다.
- **정책 사용량.** 정책 로더의 `usage.jiraWritesInWindow`는 `RevisionWriteVolume.count(installationId, projectId, now, JIRA_WRITE_WINDOW_MS)`로 채우기를 권한다. 그러면 미리보기 판정과 쓰기 직전 예약이 같은 값을 본다.
- **피드 연결.** `personalEvidenceFeed`의 `projects(caller)`에 서버측 프로젝트 열거가 필요하다(2차 요청 5와 같음). 결과는 C 호스트 포트로 넘긴다.
- **재전달.** Release Review 큐 소비자는 실패하거나 처리 중이던 작업을 임대(기본 3분) 이후 재전달해야 회복이 동작한다. 재전달이 없으면 `running`이 남는다.
- 2차 인계의 A 변경 요청 1–9는 유효하다.

### Track C
- 개인 Overview에서 `reviewService`·`approvalStore`를 직접 받는 대신 `personalEvidenceFeed(...).overview`를 사용하기를 요청한다. `hasResourceAccess`는 피드가 돌려준 리소스 ID 집합으로 만들고, `complete: false`일 때는 대기·승인 위젯을 "확인 불가"로 표시한다.
- 근거 피드 항목에는 본문이 없다. 제목이 필요하면 경로를 통해 권한을 다시 확인하고 읽는다.
- 개인 업무 피드(`personalTaskFeed`) 계약은 변경 없다.

## 재현

```sh
npm ci
npm run check
npx vitest run --config vitest.config.mts test/host-jira-actions.test.ts test/host-evidence-feed.test.ts test/host-release-review.test.ts
```
