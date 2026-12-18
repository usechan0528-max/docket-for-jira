# 4차 A·B·C 로컬 통합 검증

2026-12-19 · `codex/round-4-a` · 검증 코드 `94e7aac70625e369d21b054161172c669b238d6a`

[A 결과](round-4-a-results.md) `e6d4340`에 [B 결과](round-4-b-results.md) `5df2092`를 `dfc265d`로, [C 결과](round-4-c-results.md) `437d5c2`를 `7f527b7`로 병합했다. 충돌은 없었다. 별도 QA 작업은 포함하지 않았다.

## 결과

`npm run test:integration`에 4차 UI 검사를 추가했다. 첫 실행을 통과한 뒤 B가 인계한 대상 조회 장애를 재현했다. 수정 후 같은 명령을 다시 실행해 내부 `npm run check`의 Node 308개, Vitest 465개, pytest 70개와 Chrome 검사 6종이 통과했다. anyio의 pytest 10 관련 경고가 1건 있었다. Jira·Bridge·HTTP·모델은 합성 자료이며 저장소는 SQLite다.

| 역할 및 조건 | 기대와 관찰 |
|---|---|
| 승인자, 정상 조회 후 429·503·네트워크 오류·불완전한 JSON | 기존에는 429에서 빈 목록이 표시됐다. 수정 후 모두 조회 불가로 표시되고 파생 항목을 숨겼다. |
| 승인자, 첫 조회 403·404 또는 조회 사이 권한 회수 | 처음부터 볼 수 없는 대상은 제외했다. 두 번째 조회에서 사라진 대상은 전체 집계를 보류했다. 복구 후 1건을 다시 확인했고 쓰기는 없었다. |
| 개인 및 공용 사용자, 네 진입점 | 로딩·빈 상태·조회 불가·오래된 인용·채널 불일치·권한 회수·키보드 복귀·한영 장문·차트 대체 표를 5개 폭, 2개 테마와 2개 밀도로 검사했다. |

[회귀 시험](../../test/round4-evidence-consumers.test.ts)에서 실제 Forge 승인 조회 어댑터를 모의 HTTP와 연결했다. [채널 응답](../../src/forge/studio-live.ts)은 복구 권고와 철회 중단 여부만 추가 전달하며 누락된 배치 ID는 노출하지 않는다.

## 실환경 관문

`npm run forge:preflight`는 통과했다. `forge lint`는 오류 0, 경고 0이지만 외부 통신 변경에 대한 MAJOR_VERSION_RULE 승인 1건으로 종료됐다. 배포·설치 변경·푸시가 없어 기존 사이트에 롤백할 변경은 없다. 로컬 비교 기준은 병합 전 A의 `e6d4340`이다.

승인된 동일 빌드에서 QA KAN과 Dev DD의 M01–M10 및 T01–T08 확인이 남았다. 추가 계정 검증은 보류 중이다. 실사이트 SQL 경합·큐 재전달·유료 모델·Guardian·쓰기·전체 실환경 회귀는 미검증이다. 로컬 통과로 단계 상태를 완료 처리하지 않았다.

## 2026-12-19 개발 환경 3.0.0 후속 검증

위 실환경 관문 기록 이후 사용자 승인으로 진행했다. 배포 기준은 `2d7c5047da711d44e6a4da8c570fec4979686441`이며 검증 코드 `94e7aac` 이후 인계 문서만 추가된 상태다. Forge development 배포 생성은 03:36 KST, 확인은 03:41 KST다.

- MAJOR_VERSION_RULE 1건을 승인해 배포했다. QA와 Dev의 기존 Jira 설치를 각각 메이저 3으로 업그레이드하고 CLI에서 모두 3 (Latest), development로 확인했다. production 환경은 변경하지 않았다.
- 버전 3의 범위는 read:jira-work와 storage:app이며 외부 주소는 https://api.anthropic.com 하나다. Forge가 Runs on Atlassian 비대상으로 판정했다. 배포 직전 모델 활성화 스위치가 없었다. 모델 실행, Guardian, Jira 쓰기, 팀 생성, 설정 변경을 요청하지 않았다.
- 동일한 기존 로그인 계정으로 두 설치를 조회했다. 신규 설치, 별도 사용자 및 접근 회수 검증은 포함하지 않았다. Forge development 최근 10분 로그 조회는 성공했지만 반환된 행이 0개라 호출 성공이나 장애 부재의 증거로 사용하지 않는다.

| 항목 및 기대 | QA KAN | Dev DD | 판정 |
|---|---|---|---|
| M10·T01 기존 설치 업그레이드와 네 진입점 열기 | 전역·프로젝트·설정·이슈 표시 | 네 화면 표시 | 업그레이드 확인, 신규 설치 미검증 |
| 기존 사용자 개인 데이터 유지 | My Tasks 1/1 | My Tasks 0/0 | 3차 관찰과 일치 |
| Overview와 승인함 일치, 결정·변경 차단 표시 | 대기·승인·위험 0건, 개인·프로젝트 승인함 읽기 전용 | 동일 | 빈 상태 확인, 실제 승인 미실행 |
| M01·T02 개인 프리셋 및 채널 확인 | Studio 채널 일치, PM·QA 팀 생성 전, Brief | 동일 | 생성·다계정 격리 미검증 |
| M02·T03 대화방과 실행 준비 | 개인 대화방 없음 | 동일 | 실행·재시도 미검증 |
| M03·T06 분석 상태 유지 | Off · automatic | Off · automatic | 활성화·이벤트 유실·대량 처리 미검증 |
| M06 세 탭과 M07 활동 | 타인 회신 대기·내 회신·팀 요청 모두 표시 항목 없음, 활동 없음 | 동일 | 빈 상태 확인, 실제 변경 이력 미검증 |
| M05·T04 이슈 패널과 프로젝트 키 조회 일치 | [KAN-1](https://docket-jira-qa-2026.atlassian.net/browse/KAN-1) 두 경로 모두 현재 결과 없음 | [DD-1](https://docket-jira-dev-2026.atlassian.net/browse/DD-1) 두 경로 모두 현재 결과 없음 | 경로 일치, 판정 내용 미검증 |

3차의 No explicit requests와 이번 결과 없음은 다른 상태다. 분석 Off에서 현재 평가가 없거나 접근이 제한된 경우 등을 화면만으로 구분할 수 없다. 결과 없음은 요청 0건으로 집계하지 않았다. Analyze now는 실행하지 않았다. M04·T05 규칙 변경, M08·T08 후속 초안, M09·T07 제한 댓글 및 접근 회수도 미검증이다. 전체 읽기 전용 관문은 아직 통과하지 않았다. 조회 중 원복할 Jira 변경은 없었고 양쪽 설치는 3.0.0을 유지한다.

## 2026-12-19 03:45 KST 프로젝트 분석 활성화 및 실제 판정

후속 요청에 따라 development 3.0.0의 QA KAN과 Dev DD에서 Agent Settings의 Enable analysis를 실행했다. 이전 상태는 모두 Off · automatic이었다. Refresh settings 후 양쪽 모두 Enabled · automatic으로 저장된 것을 확인했고 그대로 유지했다. 원복할 때는 해당 프로젝트에서 Disable analysis를 선택한다. 백그라운드 읽기 허가는 변경하지 않았다.

| 실사이트 | 분석 전 | Analyze now 각 1회 실행 후 | 이슈 새로고침 및 프로젝트 키 재조회 |
|---|---|---|---|
| [QA KAN-1](https://docket-jira-qa-2026.atlassian.net/browse/KAN-1) | 현재 결과 없음 | 해야 할 일 · No explicit requests | 두 경로 일치 |
| [Dev DD-1](https://docket-jira-dev-2026.atlassian.net/browse/DD-1) | 현재 결과 없음 | 미해결 · No explicit requests | 두 경로 일치 |

현재 계정에 보이는 두 이슈 모두 설명과 댓글에 명시적 요청이 없었다. Jira 상태는 그대로였으며 Docket의 판정은 승인이나 이행 완료를 뜻하지 않는다. 현재 결과가 없는 상태에서 실제 판정을 생성하고 저장 결과를 다시 읽는 경로를 확인했다. 프로젝트 직접 조회는 rulesOnly를 사용한다. 실제 유료 모델, 백그라운드 이벤트 자동 처리, 요청·회신·철회가 있는 M05·T04 전체 시나리오는 이번 결과로 검증되지 않았다. Jira 원문·댓글·상태 변경은 하지 않았다.
