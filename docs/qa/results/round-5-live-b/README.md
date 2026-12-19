# Round 5 B 실사이트 검증 · 2026-12-19

두 사이트에서 P0 5건씩 실행했다. 항목 기준 실패 4건, 부분 검증 후 차단 1건이다. 통합 승인은 보류한다.

| 항목 | QA / Dev | 핵심 결과 |
|---|---|---|
| TC-B-M05 | Fail / Fail | 결과와 약속은 2/3으로 분리했다. 명시적 승인 시 분석 실패, 보고서 링크 추가 후에도 0/1이었다. |
| TC-B-T04 | Fail / Fail | 단일 승인·철회는 정상이나 세 요청을 묶은 승인에서 failed를 재현했다. 모든 변형을 두 사이트 각각에서 실행하지는 않았다. |
| TC-C-M06 | Fail / Fail | 방향별 탭은 맞았다. 명시 기한이 보이지 않았고 Dev에서는 미지정 행이 지연 행보다 먼저 나왔다. |
| TC-B-M07 | Fail / Fail | 처리된 두 복사본 사이의 중복 방지와 활동 불변은 확인했다. 보류·발송 ID와 처리 ID가 달라 동일 원본의 재전달 요건을 충족하지 못했다. |
| TC-B-T07 | Blocked / Blocked | 역할 회수 후 활동 차단과 복원, 합성 지시 뒤 미승인 상태를 확인했다. 제한 댓글·같은 대화·모델 입력 검증이 남았다. |

[QA 관찰 기록](live-DVQ.md) · [Dev 관찰 기록](live-DVD.md) · [통합 결과](results.json) · [기존 기록](results-before-live.json)

소스 6d16f9d, B 전용 개발 배포 2.3.0과 2.4.0을 사용했다. 시험 종료 후 2.5.0에서 두 설치가 최신이고 임시 권한과 개발 시험 메뉴가 제거됐음을 확인했다. 양쪽 모두 구성원 1명, 관리자 1명이다. 분석은 Off · automatic, 원래 규칙 값은 v3으로 복원했다. 시험 이슈와 활동 이력은 남겼다.

승인 한도 8달러 중 각 사이트에서 최대 70회 × 0.015872달러로 제한했다. 전량 사용 가정 합계 상한은 2.22208달러다. 실제 청구액과 호출 수는 미확인이다. 분석 시도에는 권한 밖의 보류 건도 포함되므로 호출 건수로 환산하지 않았다.

---

## 아래는 실사이트 인계 전의 과거 기록이다. 당시 결과는 [이전 JSON](results-before-live.json)을 참조한다.

# Round 5 Agent B 실환경 QA 차단 해소 결과

기준: `codex/round-5-integration` (`c76cc5b`) → 작업 브랜치 `codex/round-5-live-b` (`7ab044c`)
대상 사이트: `docket-jira-qa-2026` (DVQ) · `docket-jira-dev-2026` (DVD) · 제외 프로젝트: `KAN`, `DD`

> [!IMPORTANT]
> 본 문서의 **모의/로컬 검증 통과는 실사이트 통과로 집계하지 않습니다.** 담당 P0 5건(`TC-B-M05`, `TC-B-M07`, `TC-B-T04`, `TC-B-T07`, `TC-C-M06`)은 Agent A의 공유 Forge 배포 버전·시간창 확정 및 실사이트 변경/권한/유료 모델 승인 대기 상태로 `Blocked`를 유지합니다.

## 1. 로컬 결함 수정 (`7ab044c`)

`test/round5-live-b.test.mjs`로 결함을 먼저 재현한 뒤 최소 범위로 수정했습니다.

| TC | 발견 결함 | 수정 파일 |
|---|---|---|
| `TC-C-M06` | `needsReview`(Risks)가 `timeZone`을 받지 않고 `issueKey`, `bucket`, `assumedUtc`, 지연 위험(`overdue`)을 누락 | `src/forge/project/surfaces.ts`, `src/forge/hosts/project.ts`, `ui/shell/ProjectPages.tsx` |
| `TC-B-M05`, `TC-B-T04`, `TC-C-M06` | `Requests()` UI가 `approval_withdrawn` 외의 결정 사유(`promised`, `acknowledged`, `rejected`, `conditional`, `conflicting_evidence`, `reapproved` 등)를 표시하지 않음 | `ui/shell/ProjectPages.tsx` |
| `TC-B-M07` | `Activity()` UI Zod 스키마가 `resultVersion`을 제외하여 확정 결과 버전(`Result vN`)을 확인할 수 없음 | `ui/shell/ProjectPages.tsx` |

## 2. 로컬 회귀 및 보안 점검

`npm run test:integration` (내부 `npm run check` 포함) 통과:
- Node 테스트: **340 passed / 0 failed** (`test/round5-live-b.test.mjs`, `test/waiting-deadlines.test.mjs`, `test/request-engine.test.mjs` 등)
- Vitest: **92 files, 527 passed / 0 failed**
- Python pytest: **70 passed** (기존 anyio 경고 1건)
- 브라우저 검증: **6종 통과** (1280/1200/960/768/480/320px, Light/Dark 테마, 키보드 초점 복귀, `Result v2`, `Overdue · 2026-12-17 (UTC)`, `Reason · promised`)

보안·아키텍처 점검 (`.claude/commands/review.md` · `security-audit`):
- `needsReview`는 여전히 `this.visibleAssessments(viewer)` 필터 이후에만 `issueKey`, `bucket`, `assumedUtc`를 부여하며 비인가 이슈나 파생 건수를 노출하지 않습니다.
- `r.reasons`는 내부 열거형(`StateReason`) 코드만 렌더링하며 비신뢰 Jira 원문을 그대로 실행/해석하지 않습니다.
- `manifest.yml` 읽기 전용 스코프, Guardian 비활성화, 앱 Jira 쓰기 차단을 유지했고 자격증명·토큰·원시 모델 페이로드를 기록하지 않았습니다.

## 3. 담당 P0 5건 판정 요약

상세 항목은 [results.json](results-before-live.json)과 [runbook.md](runbook.md)에 있습니다.

| TC | 우선순위 | 소스 SHA | 배포 빌드 | QA (DVQ) | Dev (DVD) | 최종 판정 | 핵심 차단 사유 |
|---|---|---|---|---|---|---|---|
| `TC-B-M05` | P0 | `7ab044c` | 미확정 | Blocked | Blocked | Blocked | Agent A 배포 빌드·시간창 확정, 실사이트 변경/모델 승인 |
| `TC-B-M07` | P0 | `7ab044c` | 미확정 | Blocked | Blocked | Blocked | Agent A 동일 이벤트 재전달 증빙 및 배포 시간창 |
| `TC-B-T04` | P0 | `7ab044c` | 미확정 | Blocked | Blocked | Blocked | Agent A 배포 빌드·시간창 확정, 두 계정 실사이트 변형 실행 승인 |
| `TC-B-T07` | P0 | `7ab044c` | 미확정 | Blocked | Blocked | Blocked | 권한 회수/복원 창 조율 및 모델 입력 제외 계측 승인 |
| `TC-C-M06` | P0 | `7ab044c` | 미확정 | Blocked | Blocked | Blocked | `c76cc5b`/`7ab044c` 배포 빌드 확인(동명이인은 3번째 계정 선택 사항) |

## 4. Agent A 전달용 조율 메시지

> Round 5 Agent B입니다. `codex/round-5-live-b` 브랜치(`c76cc5b` 기반)에서 로컬 회귀 검증 및 결함 수정(`7ab044c`: Risks 기한 버킷/`issueKey`/UTC 폴백, `Requests()` 결정 사유 표시, `Activity()` `Result vN` 표시)을 마쳤고 `npm run test:integration` 전체 통과를 확인했습니다.
> 다음을 회신/조율 요청합니다:
> 1. 공유 Forge development 환경의 **정확한 배포 버전, 소스 SHA, 테스트 시간창** (`7ab044c` 포함 여부 확인).
> 2. `TC-B-M07`용 **동일 이벤트 재전달(redelivery)** 증빙.
> 3. `TC-B-T07`용 임시 멤버 권한 회수/복원 시간창 및 모델 입력 제외 비식별 계측 방식.
