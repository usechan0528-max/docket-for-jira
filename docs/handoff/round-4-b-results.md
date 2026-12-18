# 4차 Track B 결과 · Jira 분석·승인·안전 제어

[4차 지시문](round-4-b.md) · [4차 공통 기준](../TRACKS.md) · [3차 통합 기록](round-3-integration.md) · [항목별 검증 범위](round-3-coverage.md)

- 브랜치 `codex/round-4-b` · 기준 SHA `ab6bdfdb6bf5a1fe6f1be302d36d6fbf1edbe865` (`62cd5fb` 조상 확인, 4차 모델 정책·지시문 포함)
- 담당 02(review), 04(workspace). 공용 셸·리졸버·manifest·패키지·`src/forge/model.ts`·`review-grant.ts`는 변경하지 않았다.
- 모든 검증은 가짜 Jira·모델·예산·SQLite로 수행했다. 이번 작업에서 실사이트 접속, 계정 생성·초대·권한 변경, 모델 호출, Jira 쓰기, Guardian 실행은 하지 않았다.

## 커밋

| 커밋 | 내용 | 지시 항목 |
|---|---|---|
| `5eefafc` | §5 6단계 예시(2계정·영어 신규 문구), 라벨 제외·재포함, 일시 정지 중 유실 이벤트, 접근 회수 후 집계 시험 | 1 |
| `18aefc6` | 대상이 바뀐 승인을 `awaiting_me`에서 제외. B 피드 → C Overview·Coach 합성 시험 | 2 |
| `511760f` | 승인 이후 만료·대상 변경·접근 회수·정지와 변환 재검증 시험 | 3 |
| `7b739b0` | 검수 반영: null 버전은 변경으로 보지 않음, 대상별 1회 조회, 거부 코드 단언 | 검수 1·4·5 |
| (이 문서) | 사례표, 결과 인계, 담당 단계 기록 | 4 |

## 1. 첫 통합 공백 (M01–M10 · T01–T08, 모의)

`test/round4-first-integration.test.ts`는 읽기 전용 빌드의 프로젝트·이벤트 호스트를 그대로 쓴다. Jira 대역은 읽기 메서드 두 개만 가지며 그 밖의 속성 접근은 쓰기 시도로 기록한다. 모든 사례에서 기록은 0건이었다.

- **6단계 예시(T04·M05·M06·M07, A01–A05·A13).** Mina 요청 → 3건 0/3. Jin의 결과 2건과 금요일 약속 → 2/3, 약속은 승인 아님. QA 링크 규칙 미리보기 2/3 유지·공유 행과 모델 호출 불변, 적용 1/3, 복원 2/3, 요청 ID 동일. 승인 → 3/3·대기 제거. 철회 → 2/3·검토 1건, 승인·철회 두 근거 인용, 활동 3건 이상.
- **6단계(다른 순서).** 요청 전 "QA passed"와 요청 후 "QA passed"는 파일 전달이 아니다. 실제 링크가 붙은 뒤에만 1/1.
- **T06.** 30건 중 제외 라벨 1건은 모델 입력에 없고 29건 current. 분석된 이슈에 라벨을 붙이면 완료 점검은 `phase: "excluded"`만 보여 주고 대기·활동에서 사라진다. 라벨을 떼면 같은 결과로 복귀한다. 일시 정지 중 댓글 2개의 이벤트를 잃어도 모델 호출이 없다. 재개 후 조정 한 번으로 최신 상태를 1회 분석하고, 다시 조정해도 추가 호출이 없다.
- **T07·M09.** 제한 댓글은 모델 입력·저장 행·모든 화면에 없다. Jin의 이슈 권한을 회수하면 Waiting On(me·team·others), Activity, Needs review, 상태, Overview 어디에도 해당 요청 ID·원본 ID·인용이 남지 않는다. Mina의 공유 결과는 유지된다. Mina가 기여 이슈 하나를 못 보게 되면 관리자 합계를 숨긴다.

## 2. 근거 피드와 C 소비자

**발견한 결함.** 승인 요청 이후 대상 이슈가 바뀌어도 `awaiting_me` 목록이 그 승인을 계속 "내 결정 대기"로 셌다. 승인 시점의 `decide()`는 `superseded`로 막으므로 잘못된 쓰기는 없었다. 그러나 B의 근거 피드, C의 Overview 승인함 위젯, Coach 요약이 실제로 결정할 수 없는 항목을 집계했다.

**변경.** `src/domain/approvals/service.ts`의 `list`는 `awaiting_me`일 때 대상의 현재 버전을 다시 읽는다. 확인된 버전이 `sourceVersion`과 다를 때만 제외한다. 버전을 알 수 없으면(null) 변경으로 보지 않고 기존 열람권 검사에 맡긴다. 한 번의 목록 조회에서 대상별 버전은 한 번만 읽는다. 조회 중 예외는 해당 범위의 목록 실패이고, 피드는 이를 `complete: false`(확인 불가)로 처리한다. 읽기 경로는 상태를 쓰지 않으며 `superseded` 기록은 결정 시점에만 남는다. `requested_by_me`·`all`은 그대로라 요청자는 낡은 요청을 보고 수정할 수 있다.

**합성 시험** `test/round4-evidence-consumers.test.ts`는 C의 `TrackCPersistentHost`에 B의 `personalEvidenceFeed`를 studio-host와 같은 방식으로 연결한다.
- 이슈 권한 회수 시 C 위젯의 건수가 피드와 같고, `issue:<id>` 핸들과 요청 ID가 남지 않는다. 다른 사용자 화면은 그대로다.
- 프로젝트 51개, 형식이 틀린 ID, 목록 조회 실패에서는 대기·승인·위험·작업 위젯이 `unavailable`이고 Coach 요약이 `null`이다. 0으로 표시하지 않는다.
- 승인 대상 열람권 상실, 대상 버전 변경, 만료 시 승인자 피드와 승인함 위젯에서 빠진다. 대상 변경 판정은 저장 행을 바꾸지 않는다.

PM–QA–PM 근거 사슬, 만료 임대, 부분 실패, 작업자 중단 후 단일 재시도는 기존 `host-release-review`·`release-team` 시험(3차 `c854f18`)으로 통과를 재확인했다. 새 결함은 없었다. 실제 큐 재전달은 A의 실환경 항목이다.

## 3. 쓰기 전 검증 (모의, 쓰기·Guardian 비활성 유지)

`test/host-jira-actions.test.ts`에 2건을 추가했다. 승인이 끝난 뒤의 상황을 검사하며 기존 게이트가 모두 막았다.
- 결정 후 만료 → 거부, 승인 클레임 없음. 대상 이슈 변경 → 미리보기 `stale`, 확인 거부. 요청자의 승인 접근 상실 → 거부. 정지 → `STOPPED`, 재개 후 같은 초안을 1회 전송하고 재확인은 `replayed`.
- 변환: 확인 누락, 정지, 미리보기 후 개인 업무 수정에서 모두 거부, Jira 쓰기 0.

명시적 확인, 낡은 초안, 동시 클릭, 응답 유실 후 재전송 금지, 미리보기와 전송의 변경량 한도 일치, 프로젝트별 한도, 정지 범위는 기존 시험에 있다. `FIRST_INTEGRATION_GATES`는 `{ guardian: false, jiraWrites: false }`로 유지했다. Guardian이 명백한 위반과 정상 처리에서 모델을 호출하지 않는 동작은 `host-guardian` 시험으로 재확인했다.

## 4. 두 사이트 사례표

빌드는 3차 통합 기록의 development 2.3.0 하나다. QA [KAN-1](https://docket-jira-qa-2026.atlassian.net/browse/KAN-1)과 Dev [DD-1](https://docket-jira-dev-2026.atlassian.net/browse/DD-1)은 같은 Forge development 환경이다. 실사이트 열은 3차 통합 기록을 옮긴 것이고, 이번 작업에서 새로 관찰하지 않았다. 두 번째 계정이 필요한 항목은 사용자 요청으로 보류했다. **통과로 기록하지 않는다.**

| 항목 | 역할·입력 | 기대 | 모의(이번) | QA KAN | Dev DD | 쓰기/Guardian |
|---|---|---|---|---|---|---|
| M01 · T02 | Mina·Jin 개인 프리셋, 재접속 | 본인 설정 유지, 타 계정 조회 0 | 통과(`release-team`, `host-release-review`) | 미검증(2계정 보류) | 미검증 | 0 / 0 |
| M02 · T03 | 팀방 지시, QA 실패, 재시도 | QA→PM 연결, 근거 미조작, 중복 0 | 통과(기존) | 미검증(실제 큐) | 미검증 | 0 / 0 |
| M03 · T06 | 30건, 라벨 제외, 정지 중 유실 이벤트 | 누락 0, 재개 후 1회 분석 | 통과(`round4-first-integration`) | 부분: 수동·활성화·일시 정지·재개·원복 | 부분: 같은 순서 | 0 / 0 |
| M04 · T05 | 관리자 QA 링크 규칙, 비관리자 | 미리보기 쓰기 0, 2/3→1/3→2/3 | 통과(6단계 예시, `host-project`) | 미검증 | 미검증 | 0 / 0 |
| M05 · T04 | §5 6단계, 영어 신규 문구 | 약속·철회는 승인 아님 | 통과(6단계 예시) | 미검증(실데이터 없음) | 미검증 | 0 / 0 |
| M06 | Waiting on me/others/team, 시간대 | accountId별 분리 | 통과 | 부분: No visible requests | 부분: 같음 | 0 / 0 |
| M07 | 승인·철회 활동 | 같은 변경 1회 기록 | 통과 | 미검증 | 미검증 | 0 / 0 |
| M08 · T08 | 후속 초안 확인 | 복사만, 게시 DISABLED | 통과(`first-integration`) | 미검증 | 미검증 | 0 / 0 |
| M09 · T07 | 제한 댓글, 권한 회수, 주입 | 모든 화면·모델 입력 유출 0 | 통과(`round4-first-integration`) | 미검증(2계정 보류) | 미검증 | 0 / 0 |
| M10 · T01 | 영문 안내만으로 신규 설치 | 재현·복구 | 사전 조건만(`forge-preflight`) | 부분: 2.3.0 Up-to-date | 부분: 같음 | 0 / 0 |

**02/4 판정: blocked 유지.** 필수 실사이트 사례가 남아 있어 Guardian 비교와 실제 쓰기 검증은 열지 않았다. Rovo 결정은 A의 전체 회귀 이후 기록하며, 지금은 **미결정**이다. B01·T10·A38은 실행하지 않았다.

## 모델 정책 점검 (4차)

B 소유 경로인 Release Review와 프로젝트 분석은 A가 넘긴 허가로만 모델을 호출한다. `review-grant.ts`는 정확한 모델 ID, 활성 모델 목록, 단가·한도·만료·사용자·프로젝트·설치를 요구한다. 허가가 없으면 작업을 보류(`parked`)한다. 이번 작업에서 실제 모델·키·Codex 모델 설정은 다루지 않았다.

## 검증 결과

| 명령 | 결과 |
|---|---|
| `npm ci` | 통과 |
| 대상 시험 | `round4-first-integration` 5, `round4-evidence-consumers` 4, `host-jira-actions` 23, `host-approvals`·`host-evidence-feed`·`approval-store` 통과 |
| `npm run check` | 통과(검수 반영 후). Node 307, Vitest 449, pytest 70 (anyio 경고 1) |
| `npm run test:integration` | 통과(`511760f`, 검수 반영 전). 내부 check Node 307, Vitest 448, pytest 70. 가짜 Bridge Chrome 검사 5종(네 진입점·권한 변경, Messenger, Track C UI, 2차 C 다섯 화면, 3차 UI 검증). 실사이트 검증은 `liveJiraSiteVerified: false` |

## 독립 검수

`haiku-reviewer`가 `ab6bdfd..511760f`를 읽기 전용으로 검수했다(security-audit 관점: 권한 회수 후 파생 정보, 승인 혼동, 이중 게시, 모델 신뢰 경계).
- 1 반영: null 버전을 "대상 변경"으로 보던 판정을 확인된 다른 버전으로 좁혔다. 일시적 Jira 오류 자체는 A 요청 3.
- 2 유지: 대상 조회 예외는 해당 범위 전체를 확인 불가로 닫는다. 과하지만 fail-closed이며 조회 포트는 현재 예외를 던지지 않는다.
- 3 기록: 대상이 바뀐 승인은 만료 전까지 요청자에게 `pending`으로 보이고 승인자의 대기함에서는 빠진다. 승인 시 `superseded`로 처리되므로 쓰기 위험은 없다. 요청자가 수정·취소하거나 만료를 기다린다.
- 4 반영: 대상별 1회 조회. 5 반영: 거부 코드 단언(`APPROVAL_REQUIRED`·`CONFIRMATION_REQUIRED`·`STALE_DRAFT`) 추가, 대상 변경 사례가 승인 재검증에서 거부됨을 확인, 목록 수준 시험 추가. 6은 C 요청.

## 모의 대 실사이트

| 항목 | 모의 | 실사이트 |
|---|---|---|
| 6단계 예시·라벨·유실 이벤트·회수 | 통과 | 미검증. 실제 댓글 데이터와 두 번째 계정 필요 |
| 대상이 바뀐 승인 목록 제외 | 통과 | 미검증. 쓰기 관문이 닫혀 실제 승인 흐름 없음 |
| B 피드 → C Overview·Coach | 통과(합성) | 미검증. A의 서버측 프로젝트 열거로 연결됨, 실데이터 피드 확인 필요 |
| 승인 이후 재검증·변환 | 통과 | 보류. 읽기 전용 관문 통과와 별도 승인 전 실행하지 않음 |

## 다른 트랙 요청

### Track A
1. **허가 단가 0.** `review-grant.ts`와 `workflow-runtime.ts`의 허가 스키마는 `inputRate`·`outputRate`에 0을 허용한다. 4차 직접 Anthropic 연결에서는 0 단가가 비용 한도를 무력화할 수 있다. 활성 모델의 실제 단가와 일치하는 양수만 받거나, 0을 "가격 미확인 → 보류"로 다루기를 요청한다.
2. **동일 빌드.** 02/4 실사이트 사례는 A가 지정한 하나의 빌드에서 진행한다. 두 번째 계정 시험 재개 시 빌드 리비전·설치 ID를 함께 넘겨 주기를 요청한다.
3. **대상 버전 조회 오류 구분.** `forgeTargetVersion`(`jira-write-forge.ts`의 `getJson`)은 429·5xx·네트워크 오류도 null로 돌려준다. 운영 `canViewTarget`이 같은 함수를 써서, 일시적 오류에서 승인이 "확인 불가"가 아니라 조용히 빠진다(기존 동작). 확인된 404·프로젝트 불일치만 null로 두고 전송 오류는 예외로 올리면 피드가 `complete: false`로 표시한다. B 소유 파일이지만 운영 Jira 포트 계약이라 A와 함께 정하기를 요청한다. `awaiting_me`는 대상별로 한 번 읽지만 `canViewTarget`과 같은 조회가 항목마다 한 번 더 있다.
4. 3차 B 인계의 A 요청(`jiraActionsHost` 등록, 정책 사용량 연결, 재전달)은 유효하다.

### Track C
- `studio-workspace-data.ts`의 승인 집계(약 1059–1078행)는 대기 필터·대상 확인·승인자 확인 없이 대기 승인을 센다. 현재는 `evidenceSnapshot`이 연결되어 쓰이지 않지만, 대체 경로로 돌아가면 피드와 건수가 달라진다. 피드만 쓰도록 정리하기를 요청한다(기존 코드, 독립 검수 지적 6).
- 승인함 위젯 건수는 이제 대상이 바뀐 승인을 포함하지 않는다. 요청자 화면에 "대상 변경됨" 표시가 필요하면 `requested_by_me` 목록에서 상태를 계산해야 한다. B에 별도 필드가 필요하면 요청해 달라.

## 남은 관문

1. **02/4 실사이트.** 두 번째 계정, 제한 댓글, 25건 이상 실데이터, 이벤트 유실 복구, 실제 피드, PM·QA 실행을 동일 빌드에서 확인해야 한다. 사용자 요청으로 보류 중이다.
2. **Guardian·실제 쓰기.** 위 관문 통과와 별도 승인 후 테스트 사이트에서만 검증한다.
3. **Rovo.** A 회귀 이후 결정한다. 채택 시 B01·T10·A38을 실행한다.

## 재현

```sh
npm ci
npm run check
npx vitest run --config vitest.config.mts test/round4-first-integration.test.ts test/round4-evidence-consumers.test.ts test/host-jira-actions.test.ts
```

## 2026-12-19 · 통합 QA 후속 확인

기준 `5df2092`에서 `725e0f5`까지 B 승인함과 회귀 시험을 변경했다. 승인 엔진과 권한 정책은 유지했다.

- **TC-B-006.** [승인함](../../ui/shell/PersonalPages.tsx)은 요청자 확인과 각 규칙을 별도로 표시한다. Alex가 먼저 승인하면 Any는 Alex 1명으로 충족된다. All은 Mina도 승인해야 충족되며, Sequential은 첫 Alex 승인을 거부하고 Mina 다음에 다시 Alex의 승인을 받는다. 어떤 방식도 Mina의 필수 확인 전에는 실행 검증을 통과하지 못한다. 그룹 완료는 `requirements[].satisfied`와 `approvedBy`로, 요청 전체의 승인 여부는 `status`로 구분해 시험한다. [승인 회귀](../../test/approval-inbox.test.mjs) · [화면 회귀](../../test/personal-pages.test.tsx).
- **TC-B-026.** [합성 시험](../../test/request-engine.test.mjs)에서 Jin의 검토 예정 → Alex 추측 → Jin 승인 → Jin 철회 순으로 대기 → 검토 → 이행 → 검토를 확인했다. 각 근거의 인용과 작성자가 원문과 일치했다. 철회 시 승인 효력과 이행 주체를 지우고 A03·A21에 따라 `needs_review`로 전환한다. 승인 여부는 미충족이며 일반 대기와 구분한다. 실제 모델 3회 평가는 별도 승인과 예산이 필요하다.
- **검수.** 수정 전 승인함 표시 시험 2개 실패를 재현하고 수정 후 같은 파일 5건이 통과했다. 승인 상세는 접근권을 확인한 응답만 사용하며 순차 승인 대기자는 현재 차례만 표시한다. 만료 후 대기 표시와 결정 버튼은 없다. `npm run test:integration` 내부의 `npm run check`가 Node 309건, Vitest 451건, pytest 70건 통과했고 pytest 경고 1건이 남았다. Chrome 모의 통합 검사도 통과했다. 실제 Jira 쓰기, Guardian, 유료 모델 호출, 추가 계정 검증은 수행하지 않았다.
