# Track A · Forge 개발 사이트 검증

[01-foundation / forge-surfaces](../phases/01-foundation/step0.md)용 절차다. 이 문서는 설치나 실사이트 시험의 결과를 대신하지 않는다. 실제 고객 정보가 없는 개발용 Jira와 합성 이슈를 사용한다.

## 등록 및 설치

1. 저장소 루트에서 `npm ci`, `npm run check`를 실행하고 `ui/dist/index.html` 생성을 확인한다. Windows PowerShell에서 필요하면 `npm.cmd`를 쓴다.
2. `npm run forge -- whoami`로 배포 계정을 확인한다. 로그인은 [Forge CLI login](https://developer.atlassian.com/platform/forge/cli-reference/login/)의 대화형 절차를 사용한다. 토큰과 계정 출력은 기록하지 않는다.
3. `manifest.yml`의 `app.id`가 자리표시자이고 팀 앱이 없을 때만 등록 담당자가 [register](https://developer.atlassian.com/platform/forge/cli-reference/register/)를 한 번 실행한다. `npm run forge -- register "Docket for Jira"` 이후 발급된 ID를 대조한다. 기존 앱이면 팀의 등록 ID와 기여자 권한을 확인하고 재등록하지 않는다.
4. 승인된 개발 사이트 호스트로 예시를 바꾸고 아래 순서로 [배포](https://developer.atlassian.com/platform/forge/cli-reference/deploy/)와 [설치](https://developer.atlassian.com/platform/forge/cli-reference/install/)를 진행한다. 권한 요청을 검토하고 예상 밖 쓰기 권한이 있으면 중단한다.

Forge 번들러가 NodeNext의 명시적 `.js` 경로를 찾도록 빌드된 서버와 UI를 임시 디렉터리에 모아 배포한다. 아래 PowerShell 예시는 최초 설치용이다. 기존 설치는 배포 후 `forge install list -e development`에서 업그레이드 필요 여부를 확인한다.

```powershell
npm.cmd run check
if ($LASTEXITCODE) { throw 'Build or checks failed' }
$forge = (Resolve-Path 'node_modules/.bin/forge.cmd').Path
$bundle = node scripts/forge-package.mjs
if ($LASTEXITCODE -or !$bundle) { throw 'Packaging failed' }
Push-Location -LiteralPath $bundle -ErrorAction Stop
try {
    & $forge deploy -e development --non-interactive
    if ($LASTEXITCODE) { throw 'Deployment failed' }
    & $forge install -e development -p Jira -s example.atlassian.net
} finally {
    Pop-Location
}
```

## 선택적 Confluence 페이지 연결

기본 패키지와 `npm run forge:stage`는 Jira 전용이다. P10에서 Confluence 페이지를 참조하는 빌드는 `npm run build` 후 `node scripts/forge-package.mjs --confluence`로 준비한다. 출력된 폴더에만 [Jira 필수·Confluence 선택 설정](https://developer.atlassian.com/platform/forge/app-compatibility/)과 [페이지 읽기 권한](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-id-get) `read:page:confluence`가 추가된다. Confluence 백그라운드 대리 조회와 쓰기 권한은 추가하지 않는다. 기존 설치에 반영하기 전 호환성 변경과 관리자 동의가 필요한지 확인한다.

실사이트 검증에서는 같은 사이트에 Confluence를 연결하고 Knowledge에서 숫자 페이지 ID를 입력한다. 게시된 현재 버전의 제목과 섹션을 확인하고 Live와 Pinned에서 원문을 변경한 뒤 인용 상태를 비교한다. 사용자 권한이나 앱 연결을 회수하면 목록·검색·인용과 파생 건수에서 해당 페이지가 빠져야 한다. 다른 사이트의 ID나 페이지 본문을 직접 입력해 연결할 수 없다.

## 스토리지와 실행 점검

- 현재 매니페스트에는 `read:jira-work`와 `storage:app`이 있다. 백그라운드 사용자 조회를 위해 [Forge 권한 명세](https://developer.atlassian.com/platform/forge/manifest-reference/permissions/)에 따라 read:jira-work에만 allowImpersonation을 설정했다. Jira 쓰기 권한은 요청하지 않는다. 시간별 `migration-hourly` 실행 전에 읽기에서 `SQL_EXECUTION_ERROR`가 발생하면 `CREATE TABLE IF NOT EXISTS`를 실행하고 한 번만 다시 읽는다. 재실행 시 기존 데이터가 유지되어야 한다.
- 프로젝트의 Private release team에서 개인 팀을 만든다. 재접속 및 다른 사용자로 조회했을 때 소유자만 대화를 볼 수 있어야 한다. 전역 Studio에서 개인 정의를 저장·게시한 뒤 다른 사용자 및 프로젝트 목록과 분리되는지 확인한다.
- `docket-runs`에 같은 호출을 두 번 전달해 중복 실행이 없는지 확인한다. 현재 소비자는 오프라인 권한을 제공받지 못하면 `waiting-input`으로 보류한다. 재개 시에는 권한·승인·입력 버전·정지 세대와 예산을 다시 확인한다.

- [5분 예약 트리거](https://developer.atlassian.com/platform/forge/manifest-reference/modules/scheduled-trigger/) `scheduled-messages`에서 발신자 재접속 없이 예약 전달을 확인한다. 중복 트리거, 수신 권한 회수, 배치 철회, 정지 후 재개에서 오래된 메시지가 전달되지 않아야 한다. 오프라인 사용자 조회가 거절되면 앱 권한으로 대체하지 않는다.

## 모델 호출 전 점검

- 기본 패키지는 백엔드에서 Anthropic만 허용한다. Sol 사용 시 아래의 전용 패키징 절차로 개발 환경에 배포한다. Forge LLM 모듈은 사용하지 않는다. [OpenAI GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)의 모델 ID와 표준 가격을 확인한다. 입력 토큰당 2, 출력 토큰당 10 마이크로달러로 계산한다. 단가 불일치, 권한 부재, 중지, 한도 초과는 차단한다.
- 일반 업무에서의 전송은 별도 승인이 필요하다. `DOCKET_SOL_GRANTS=enabled`와 서버 측 범위 정책이 함께 있어야 한다. 대화와 릴리스 검토의 계정·팀·대상·만료·예산은 각각 `DOCKET_MODEL_GRANT`, `DOCKET_REVIEW_GRANT`를 사용한다. [정책 형식](handoff/round-3-a-results.md)을 참고한다. 대기열 작업은 해당 실행의 저장된 권한과 원본 버전도 검사한다.
- 프로젝트는 `DOCKET_SOL_PROJECT_GRANT`에 설치·프로젝트·읽기 승인 계정·설정 세대·만료·일일 한도를 지정한다. 필드는 `src/forge/sol-project.ts`의 grant를 따른다. 만료는 Unix 밀리초, 금액은 마이크로달러다. 관리자 설정에서 분석과 백그라운드 읽기를 허용한다. 프로젝트 접근, 원문과 정책을 다시 검사하고 일일 한도에서 최대 비용을 먼저 차감한다. 호출 실패도 한도에 포함한다.
- 개발 검증은 위 일반 업무 권한과 분리한다. 대상 설치와 합성 입력이 정해진 경우에만 `DOCKET_SOL_UNTIL`에 시험 종료 시각을 Unix 밀리초로 설정한다. 관리자가 자동 분석과 백그라운드 읽기를 허용하면 최초 동기화를 실행한다. Check all roles는 합성 연습 문제로 역할별 응답과 근거를 검사한다. 20회 한도는 설치별로 영속 저장하며 화면 새로고침이나 재배포로 초기화하지 않는다. 검증 후 접근 철회, 분석 설정 복구, 임시 역할 제거, 종료 시각 변수 해제 후 재배포한다.

## 실사이트 확인표

빌드 커밋, 개발 환경, 계정 역할, 합성 입력, 예상·실제 결과와 미실시 사유를 남긴다. 식별자는 테스트 별칭으로 기록한다.

| 확인 대상 | 기대 결과 | 최초 상태 |
|---|---|---|
| 전역 Apps | 프로젝트를 지정하기 전 다른 계정·설치·프로젝트의 자료가 없다 | 미실시 |
| 프로젝트 페이지 | 현재 프로젝트의 허용된 이슈만 찾고 다른 프로젝트 키는 거절한다 | 미실시 |
| 프로젝트 설정 | 관리자 진입과 프로젝트 내 설정 동작이 같은 화면을 열며 일반 사용자에게 설정을 허용하지 않는다 | 미실시 |
| 이슈 패널 | 현재 이슈 문맥만 표시하고 패널 버튼이 없는 읽기 전용 계정은 프로젝트 상세에서 접근권을 재검사한다 | 미실시 |
| 권한 회수·미설정 | 새로 조회하면 이전 이슈·분석·집계가 남지 않는다 | 미실시 |
| 모델 사전 점검 | 구성 여부와 한도 근거를 남기고 추론 호출은 0건이다 | 미실시 |

## 2026-12-19 개발 사이트 검증 기록

개발 전용 사이트 한 곳에서 `9ccf865`에 해당하는 Forge development 2.3.0을 확인했다. 위 표는 최초 기준이며 아래는 이번 시험 범위다.

- 일반 계정으로 전역 Overview와 My Tasks, Studio, Skills, Knowledge, Coach, Approval Inbox, Messenger, Waiting On을 확인했다. Skills에서 release 검색은 57개 중 2개였다. Compact view 저장 후 재진입 시 유지됐고 원래 보기로 복원했다.
- DEMO의 임시 Administrators 역할로 두 경로에서 Agent Settings를 확인했다. 역할 제거 후 사용자·그룹 목록이 다시 비었고 새로고침 시 설정 접근이 차단됐다.
- 프로젝트에서 합성 이슈 DEMO-1 조회 시 Jira 상태는 미해결, Docket은 No current assessment였다. Analyze now는 Project analysis is off. 안내를 표시했다. Jira 이슈 자체의 앱 메뉴에는 설치 링크만 보여 직접 패널은 미검증이다.
- 유료 추론, 실제 Jira 쓰기 기능, 다른 계정 간 격리 검증은 수행하지 않았다. 로컬 `npm run test:integration`의 가짜 서비스 시험과 실사이트 결과를 구분한다.

## 이슈 사이드바 및 OpenAI 개발 검증

- development 2.4.0에서 이슈 상단 버튼이 없는 경우에도 오른쪽 Docket을 펼쳐 Completion Check를 확인했다. `jira:issueContext`와 `jira:issuePanel` 모두 서버의 `resolve-issue`를 사용한다. 일반 프로젝트의 Analyze now는 기존 설정과 실행 통제를 유지한다.
- 기본 패키지는 백엔드에서 Anthropic만 허용한다. 별도 승인된 개발 시험만 `node scripts/forge-package.mjs --openai-trial`로 패키징한다. 이 패키지의 백엔드 외부 주소는 `https://api.openai.com` 한 곳이다. 설치 시 주요 버전 업그레이드가 필요하며 [Runs on Atlassian](https://developer.atlassian.com/platform/forge/runs-on-atlassian/) 자격을 기본 빌드와 구분한다.
- Forge development 환경에서만 암호화한 `OPENAI_API_KEY`와 대상 설치 UUID `OPENAI_QA_INSTALLATION`을 사용한다. 키는 표준 입력으로 전달하고 셸 인수·소스·로그에 기록하지 않는다. 변경 후 재배포한다.
- 합성 DEMO-1의 작성자가 이슈 패널에서 Check with OpenAI를 누른 경우에만 접근권·프로젝트·고정 제목과 상태를 다시 확인한다. 제목·상태 이외의 Jira 필드는 보내지 않는다. 설치 전체에서 최대 3회까지 SQL로 선점하고 실패해도 반환하지 않는다. 사용자가 다시 실행하기 전 자동 재시도하지 않는다.
- GPT-6.2 Sol의 구조화 결과에서 허용된 분류만 화면에 표시한다. 공용 판정·댓글·상태 변경에 사용하지 않는다. Responses API의 store는 false다. [데이터 보관 정책](https://developers.openai.com/api/docs/guides/your-data/)에 따라 남용 모니터링 로그는 별도 적용된다.

2026-12-19 development 3.1.0에서 이슈 사이드바로 GPT-6.2 Sol을 한 번 호출했다. 입력 128토큰·출력 23토큰으로 이행 근거 부족과 완료·승인 미확인을 표시했다. [표준 단가](https://developers.openai.com/api/docs/models/gpt-6.2-sol) 기준 추정액은 US$0.000486이다. Jira에 게시하거나 공용 분석을 켜지 않았다. 이 결과는 승인된 합성 입력 한 건의 연동 검증이며 일반 업무의 분석 품질 평가를 대신하지 않는다.

### 2026-12-19 Sol 통합 시험

- development 3.3.0에서 기본 11종과 Custom 1종의 합성 입력을 실사용자 Jira 화면에서 실행했다. 12종 모두 응답 형식과 근거 참조를 검증했다. 검증 화면은 실행 단위로 초기화된다. 사용자의 기존 개인 자료나 댓글은 보내지 않았다.
- 초기 두 시도에는 사용량 응답이 없었고, 이후 한 번은 모델 응답이 도착했으나 프로젝트 결과가 failed였다. JSON 응답 지시와 제목만 있는 업무의 처리 기준을 수정했다. development 3.4.0에서 DEMO-1 자동 초기 수집 후 current, 미해결, No explicit requests를 확인했다. 재동기화 후에도 총 시도 16건, 프로젝트 사용량 응답 2건, 전체 입력 2,005토큰·출력 998토큰으로 변하지 않았다. 사용량이 확인된 요청만 표준가로 약 US$0.01399다.
- 백그라운드 허용 철회, 자동 모드에서 분석 Off, 임시 프로젝트 관리자 역할 제거를 확인했다. 유료 서비스 청구서, 시간별 스케줄의 실제 발화, 새 댓글 이벤트, 사용자별 실데이터와 개별 배포 팀의 전 과정은 이 시험 범위에 포함되지 않았다.

## 개발 환경 권한 활성화

DVD와 DVQ의 `DOCKET_ACTIVATION` 항목은 철회할 때까지 유효하다. 기존 설정의 `expires`가 지났어도 분석·Guardian·쓰기 권한에 시간 제한을 적용하지 않는다. 새 설정에서는 `expires`와 `persistentReviews`를 생략할 수 있다. 배포 전에 다시 활성화하면 안 되는 항목은 제거한다. 설치·프로젝트·키, `guardian` 설정과 개별 쓰기 승인은 유지한다. `writes`가 0이면 쓰기를 차단하고, 1~20이면 시간당 횟수 제한 없이 승인된 쓰기를 허용한다. `DOCKET_READ_ONLY_REVIEW=true`이면 Guardian과 쓰기는 계속 차단된다. 운영 심사 기한은 그대로 적용한다.

DVD와 DVQ에서는 저장된 프로젝트 일일 분석 횟수를 적용하지 않는다. 개발 환경에서 새로 승인한 프로젝트 분석, 개인 릴리스 검토와 Guardian 검토에는 기본 호출 횟수 제한을 적용하지 않는다. 일일 4달러, Guardian 누적 0.50달러, 업무별 비용 상한과 기존 정산 내역은 유지한다. 기존 업무에 확정된 최초 한도는 소급 변경하지 않는다.

관리자는 프로젝트 설정의 Development review에서 같은 프로젝트의 이슈 키를 입력하고 Authorize public snapshot을 선택한다. 개발 이슈 번호와 라벨에 따른 제한은 없다. 59~66번 일괄 승인도 지원한다. 제외 라벨, 원문 접근권, 변경 후 재승인은 계속 적용한다.

설정 전환 후 개발 환경에 배포하고 승인 범위의 최신 원문을 다시 확인해 스냅샷을 승인한다. 기존 승인과 대기 작업을 일괄 재생하지 않는다. 실행 중인 업무의 기한은 연장하지 않는다. 만료 후 새로 승인된 변경분은 새 업무로 최대 24시간 동안 실행하며 기존 이슈 누적 한도와 정산 내역을 유지한다. 개인 검토 동의도 24시간으로 제한한다. 프로젝트 분석을 중지하려면 프로젝트 설정에서 분석을 끈다. 설치별 활성화를 철회하려면 해당 항목을 제거하고 재배포한다.

## 심사용 운영 패키지

- 심사용 모델은 `gpt-6.2-sol`과 `claude-opus-5-5`로 고정한다. 두 모델 모두 추론 수준은 `medium`이다. 이전 추론 수준의 결과는 재분석 시 캐시에서 재사용하지 않는다.

- Jira 이슈의 Completion Check에서 모델을 선택하면 해당 이슈에 한해 외부 전송에 동의한다. 신규 프로젝트는 수동 분석으로 시작한다. 기존 프로젝트의 비활성화, 일시 정지, 제외 라벨, 일일 제한과 접근권은 유지한다. 백그라운드 권한이나 게시 권한은 부여하지 않는다.
- 운영자는 Forge production에 OPENAI_API_KEY, ANTHROPIC_API_KEY, DOCKET_JUDGE_SECRET(무작위 32바이트 이상), DOCKET_JUDGE_URL을 암호화해 저장한다. 키와 전체 트리거 주소는 명령행 인수, 로그, Git에 남기지 않는다. DOCKET_JUDGE_HUB는 예산 관리용 QA 운영 설치 UUID다. DOCKET_JUDGE_START는 최초 활성화 시각(Unix ms)이며 60일 후 자동 차단된다. 중단하려면 START를 해제하고 재배포한다. 재배포 시 시작 시각을 변경하지 않는다.
- 최초 1회 npm run check 후 node scripts/forge-package.mjs --judging으로 준비 패키지를 생성하고 출력된 디렉터리에서 운영 배포 및 QA 설치를 실행한다. 해당 설치의 judge-reserve 웹 트리거(v1)를 생성한다. 이후 모든 배포는 로컬 DOCKET_JUDGE_ORIGIN에 이 트리거의 HTTPS origin만 지정해 동일한 패키지 명령으로 빌드한다. 생성된 디렉터리에서 운영 배포하고 필요한 설치 업그레이드를 진행한다. 기본 패키지와 개발 시험 패키지는 심사 배포에 사용하지 않는다.
- QA 운영 설치의 Forge SQL 행 judge-budget-v1에서 모든 사이트의 요청을 직렬화한다. 관리 설치를 제거하거나 교체하면 원장이 유실될 수 있다. 복구 전에는 유료 호출을 중단하고 기존 예약을 대조한다. 서명된 요청에는 사이트 해시, 공급자, 시각, 일회용 식별자만 포함한다. 원문과 사용자 식별자는 보내지 않는다.
- OpenAI GPT-6.2 Sol과 Anthropic Claude Opus 5.5에 각각 누적 US$80, 사이트당 두 공급자 합산 US$3를 적용한다. 표준 가격으로 입력 8,192토큰과 최대 출력량을 선예약한다. OpenAI는 캐시 쓰기까지 고려해 회당 US$0.04864, Claude는 US$0.073728을 차감한다. 실패·시간 초과도 환급하지 않는다. 실제 청구액보다 먼저 중단될 수 있다. 가격 변경 시 재검토한다. 동일 키를 쓰는 다른 앱, 개발 환경, 세금은 이 한도 밖이다.
- 심사 패키지는 외부 전송을 사용하며 Runs on Atlassian 대상에서 제외된다. 관리자 설치 동의와 사용자의 모델 선택이 필요하다. 심사 링크 배포 전 별도 사이트에서 실제 설치 및 모델 응답을 검증한다.

## 사용자 확인 후 Jira 변경

- 기본 빌드와 단독 `--judging` 빌드는 읽기 전용이다. 개발용은 `npm run build` 후 `node scripts/forge-package.mjs --confirmed-writes`로 준비한다. 설치 시 사용자 컨텍스트의 `write:jira-work`와 중복 대조용 `docket.dispatch` 속성 색인을 확인한다.
- 개발 환경의 `DOCKET_ACTIVATION`은 설치별 객체 배열이다. 각 객체에 `installationId`, 숫자 문자열 `projectId`, 프로젝트 키 `key`, `writes`(0~20), `guardian`을 설정한다. DVD와 DVQ에는 위의 철회 기준을 적용한다. 시연 프로젝트 PAY는 guardian이 false이고 만료 시각 `expires`(Unix 밀리초)이 남아 있을 때만 허용하며 writes를 시간당 상한으로 사용한다. 개발 환경에서만 유효하며 별도 시연 환경을 사용한다.
- 심사용 쓰기 빌드는 기존 예산 허브의 `DOCKET_JUDGE_ORIGIN`을 지정하고 `node scripts/forge-package.mjs --judging --confirmed-writes`로 생성한다. 초기 허브 준비 단계에는 쓰기를 허용하지 않는다. 새 심사 설치는 `DOCKET_JUDGING`을 설정하지 않고 운영 환경에 `DOCKET_JUDGE_WRITES=6`을 지정한다. 기존 `DOCKET_JUDGE_START`부터 60일 동안 프로젝트별 시간당 최대 6건을 허용한다. Jira 조회 및 프로젝트 관리 권한과 작업별 권한, 사용자 확인이 모두 필요하다. 전용 한도를 해제하고 재배포하면 신규 설치 쓰기가 중지된다. 기존 설치는 새 권한에 대한 관리자 승인이 필요하다. 단일 프로젝트로 제한하려면 운영 환경의 `DOCKET_JUDGING` 단일 객체에 `installationId`, `projectId`, `key`, `submittedAt`, `expires`와 선택적인 시간당 상한 `writes`를 지정한다. 상한 기본값은 0이다. 기존 분석 및 Guardian 설정도 적용되므로 심사 대상 설치에서만 사용한다.
- 설정 적용 후 해당 환경을 다시 배포한다. `DOCKET_READ_ONLY_REVIEW=true`는 쓰기를 막는다. Jira 권한과 정책 승인, 최신 초안 확인을 거쳐 실행하고 결과가 불분명하면 재전송 없이 기존 결과를 대조한다.
