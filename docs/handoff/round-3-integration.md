# 3차 통합 검증 인계

기준 `6991858`에서 만든 `codex/round-3-integration`에 A `a629b22`, B `4a6f6a6`, C `fcd3e26`을 순서대로 병합했다. 병합 커밋은 `8f7b0a0`, `02b168b`, `60ec472`이며 충돌은 없었다. 연결 수정은 `636fe09`이다. 원격으로 푸시하지 않았다.

## 연결과 검수 범위

- Studio의 일반 재시도는 마지막 확정 버전을, 명시적 복구는 조회한 채널 저장 버전을 검사한다. 연결된 프로젝트 권한을 다시 읽고 저장 도중 권한이 사라지면 게시를 거부한다. 참여자 관리, 채널 상태·복구, Knowledge 인용 검사를 연결했다. 복구는 마지막 확정 권한을 재게시하므로 실패한 권한 회수는 먼저 재시도한다.
- Release Review는 작업을 선점하기 전에 210초 후 재전달을 예약한다. 임대가 갱신된 작업은 보류하고, 중단된 실행 단계는 중복 호출·정산 없이 명시적 재시도 대상으로 전환한다. 사이트, 작업 버전, 권한, 중지 세대를 재검증한다. 실제 큐 장애 재현은 남았다.
- 개인 Overview는 현재 사용자로 프로젝트를 열거하고 B의 근거 피드를 다시 읽는다. 프로젝트 50개 초과, 불완전한 응답, 조회 실패 시 관련 수치를 숨긴다. Insights와 Coach는 동의한 경우에만 현재 허용된 집계를 쓴다.
- 전역 `jira.actions`는 개인 초안과 미리보기만 허용한다. `DOCKET_JIRA_WRITE_LIMIT`는 설치와 프로젝트별 상한 설정이며 기본값은 0이다. 미리보기와 쓰기 예약은 같은 RevisionWriteVolume 기간을 사용한다. 한도 설정으로 Jira 쓰기 권한을 얻을 수 없다. 승인자 결정, Guardian, Jira 실행은 잠겨 있다.

## 자동 검증

`npm ci` 후 `npm run test:integration`을 실행했다. 내부 `npm run check`의 Node 307개, Vitest 436개, pytest 70개가 통과했다. anyio의 pytest 10 관련 경고가 1건 있다. Chrome 검증 5종에 3차 UI 검증을 포함했다. 다섯 화면 너비, 두 테마 및 밀도, 키보드 복귀, 한영 긴 문장, 접근 거부, 차트 대체 표를 로컬에서 검증했다. 자동 시험의 Jira, Bridge, 모델, 비용, SQL은 모의 환경이다.

[74개 항목별 시험 근거와 잔여 조건](round-3-coverage.md)에서 P01–P19, A01–A37, M01–M10, T01–T08을 확인한다. 실환경 관문이 열리기 전의 로컬 회귀 결과다. T09는 출품 범위에서 제외한다.

## 실제 Forge 개발 환경

`forge:preflight`와 Forge lint를 통과했다. Docket Review Desk의 development 2.3.0으로 업데이트한 뒤 CLI에서 두 설치가 모두 Up-to-date인 것을 확인했다. QA는 [KAN-1](https://docket-jira-qa-2026.atlassian.net/browse/KAN-1), Dev는 [DD-1](https://docket-jira-dev-2026.atlassian.net/browse/DD-1)이다. 동일 계정과 기존 합성 데이터로 확인했다.

| 관찰 위치 | QA | Dev |
|---|---|---|
| 전역 Overview, Studio | 대기·승인·위험 0건, 채널 일치 | 대기·승인·위험 0건, 채널 일치 |
| My Tasks | 업데이트 전 개인 업무 1건 유지 | 0건 유지 |
| 프로젝트 Waiting On | No visible requests | No visible requests |
| Agent Settings | 수동 전환, 활성화, 일시 정지, 재개, 원복 | 같은 순서로 확인 |
| Completion Check | 해야 할 일 · No explicit requests | 미해결 · No explicit requests |
| 설정 복구 후 Analyze now | Project analysis is off. | Project analysis is off. |

두 프로젝트 모두 분석 Off, 모드 automatic으로 복구했다. 일시 정지 중 이미 계산된 결과는 계속 표시됐다. 백그라운드 읽기 허용, 모델 호출, Jira 업무 변경, Guardian 실행은 하지 않았다. 시험 직후 development 최근 10분 로그 최대 100건에서 ERROR, Unhandled, FATAL 일치 행은 없었다.

## 남은 관문

1. M03·M05·M06·M08·T01·T06·T08은 위 표에 해당하는 일부 동작만 확인했다. 두 번째 사용자 검증은 사용자 요청으로 보류했다. 신규 설치 안내 재현, 제한 댓글·회수·다른 계정 격리, 25건 자동 탐색과 이벤트 복구, 실제 데이터가 있는 피드, 동시 예약, PM·QA 검토와 복사 검증이 남아 있다. 개발 사이트 두 곳은 같은 Forge 환경을 사용한다.
2. M01–M10 및 T01–T08 전체 통과 전에는 Guardian이나 Jira 쓰기를 열지 않는다. 실제 모델 실행은 승인된 정책, 단가·한도와 서명된 청구 증빙이 필요하다. 실제 쓰기는 별도 승인 후 테스트 사이트에서만 검증한다.
3. 위 조건이 충족되면 동일 빌드에서 C의 최종 UI 검수와 P01–P19·A01–A37 전체 회귀를 진행한다. Rovo 결정은 이후에 기록하며 채택 시 B01·T10·A38과 영향 범위 회귀를 추가한다. 제출 자료는 초안이며 운영 배포와 외부 제출은 하지 않았다.
