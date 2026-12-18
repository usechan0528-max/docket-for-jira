# Track A · Forge 개발 사이트 검증

[01-foundation / forge-surfaces](../phases/01-foundation/step0.md)용 절차다. 이 문서는 설치나 실사이트 시험의 결과를 대신하지 않는다. 실제 고객 정보가 없는 개발용 Jira와 합성 이슈를 사용한다.

## 등록 및 설치

1. 저장소 루트에서 `npm ci`, `npm run check`를 실행하고 `ui/dist/index.html` 생성을 확인한다. Windows PowerShell에서 필요하면 `npm.cmd`를 쓴다.
2. `npm run forge -- whoami`로 배포 계정을 확인한다. 로그인은 [Forge CLI login](https://developer.atlassian.com/platform/forge/cli-reference/login/)의 대화형 절차를 사용한다. 토큰과 계정 출력은 기록하지 않는다.
3. `manifest.yml`의 `app.id`가 자리표시자이고 팀 앱이 없을 때만 등록 담당자가 [register](https://developer.atlassian.com/platform/forge/cli-reference/register/)를 한 번 실행한다. `npm run forge -- register "Docket for Jira"` 이후 발급된 ID를 대조한다. 기존 앱이면 팀의 등록 ID와 기여자 권한을 확인하고 재등록하지 않는다.
4. 승인된 개발 사이트 호스트로 예시를 바꾸고 아래 순서로 [배포](https://developer.atlassian.com/platform/forge/cli-reference/deploy/)와 [설치](https://developer.atlassian.com/platform/forge/cli-reference/install/)를 진행한다. 권한 요청을 검토하고 예상 밖 쓰기 권한이 있으면 중단한다.

```sh
npm run forge -- lint
npm run forge -- deploy -e development
npm run forge -- install -e development -p Jira -s example.atlassian.net
```

## 스토리지와 실행 점검

- 현재 매니페스트에는 `read:jira-work`와 `storage:app`이 있다. 백그라운드 사용자 조회를 위해 [Forge 권한 명세](https://developer.atlassian.com/platform/forge/manifest-reference/permissions/)에 따라 read:jira-work에만 allowImpersonation을 설정했다. Jira 쓰기 권한은 요청하지 않는다. 시간별 `migration-hourly`가 `docket_state` 테이블을 생성한 뒤 저장을 확인한다. 재실행 시 기존 데이터가 유지되어야 한다.
- 프로젝트의 Private release team에서 개인 팀을 만든다. 재접속 및 다른 사용자로 조회했을 때 소유자만 대화를 볼 수 있어야 한다. 전역 Studio에서 개인 정의를 저장·게시한 뒤 다른 사용자 및 프로젝트 목록과 분리되는지 확인한다.
- `docket-runs`에 같은 호출을 두 번 전달해 중복 실행이 없는지 확인한다. 현재 소비자는 오프라인 권한을 제공받지 못하면 `waiting-input`으로 보류한다. 재개 시에는 권한·승인·입력 버전·정지 세대와 예산을 다시 확인한다.

- [5분 예약 트리거](https://developer.atlassian.com/platform/forge/manifest-reference/modules/scheduled-trigger/) `scheduled-messages`에서 발신자 재접속 없이 예약 전달을 확인한다. 중복 트리거, 수신 권한 회수, 배치 철회, 정지 후 재개에서 오래된 메시지가 전달되지 않아야 한다. 오프라인 사용자 조회가 거절되면 앱 권한으로 대체하지 않는다.

## 모델 호출 전 점검

- [LLM 모듈](https://developer.atlassian.com/platform/forge/manifest-reference/modules/llm/)의 허용 모델군과 설치 버전을 비교한다. 모듈이 없으면 미구성으로 기록한다. 모듈 추가는 주요 버전 변경이므로 등록·설치 점검과 구분한다.
- [가격표](https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-pricing/)에서 대상 앱의 단가와 환경 간 공유 한도를 확인한다. 토큰 사용은 과금되므로 이 단계에서 추론 요청을 보내지 않는다. 제한액을 무료 크레딧으로 간주하지 않는다.
- 추후 실행 통제·예산·공통 분석을 연결하고 모듈을 설치한 뒤에만 서버에서 [SDK의 list()](https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-reference/)로 모델 목록과 단가를 대조한다. 목록 조회와 실제 추론 성공은 별도 항목이다. 권한 오류·빈 목록·429는 보류 사유로 기록한다. 유료 추론 가능 여부는 별도 시험 전까지 미검증으로 둔다.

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
