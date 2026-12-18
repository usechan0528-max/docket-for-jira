# 3차 Track A · 실행 및 검증 인계

`codex/round-3-a`는 `6991858658f9d5ac1c12466f5e82bbe618b04ed7`에서 시작했다. `cc593bd`는 실행·정산·채널 연결, `10d2942`는 앱 등록과 빌드·SQL 초기화 변경이다. `1e25dbc`는 실패 응답에 data가 없어도 서버의 차단 사유를 표시하도록 공통 화면을 수정했다. B·C 병합과 원격 푸시는 하지 않았다.

## 로컬 검증

- `npm ci` 후 `npm run test:integration`을 실행한다. `npm run check`에서 Node 307개, Vitest 400개, Python 70개가 통과했다. anyio의 pytest 10 관련 경고가 한 건 있다. Chrome 네 진입점, Messenger, Track C 화면 2종도 통과했다. 가짜 Bridge·Jira·모델과 SQLite를 사용했다.
- `npm run forge:preflight`는 프로젝트 CLI 로그인, 실제 등록 ID 형태, 읽기 전용 권한 목록, 리졸버 네 개와 매니페스트를 검사한다. 사이트 설치 여부·역할·과금 동의는 검증하지 않는다.
- 배포 준비는 저장소 루트에서 `npm run forge:stage`를 실행한다. 마지막에 출력되는 `.forge/build-*` 경로에 컴파일한 서버 파일, UI, manifest, 패키지 정보만 모인다. TypeScript 원본 경로에서 Forge webpack을 직접 실행하면 상대 .js 의존성을 찾지 못한다. 루트에서 프로젝트의 `node_modules/.bin/forge.cmd` 절대 경로를 확보하고 출력된 디렉터리에서 해당 CLI로 명시적인 development 배포만 진행한다. 기존 앱을 다시 등록하지 않는다.

## B와 공유하는 실행 계약

- 루트 리졸버는 `project.call`, `workspace.call`, 조회 전용 `approval.call`, `release.review`를 연결한다. Jira 쓰기 권한과 Guardian 실행 경로는 열지 않았다. 프로젝트 자동 처리는 명시적인 관리자 허용 후 작동하며, 공용 분석은 규칙 우선으로 제한한다.
- 릴리스 검토는 `docket-reviews`에 원본을 제외한 키와 버전만 전달한다. 개인 업무 소유자 권한으로 원본·레이블·정책 세대를 재검증한다. 입력 변경이나 검증 실패 시 결과를 게시하지 않는다. 승인된 가격이 없으면 대기한다.
- B의 독립 브랜치에서 확인한 증거 피드·쓰기 한도·검토 단계 임대 만료 복구는 병합 전이다. 합류 시 `releaseReviewWorker`의 복구 계약, `workspaceDeps`의 요청 피드, 승인함의 연결 근거 공개 범위를 함께 검증한다.
- 두 사이트의 동일 빌드에서 M01–M10 및 T01–T08을 검증한다. 계정별 가시성, 제한 댓글, 분석 중 권한 철회, 재시도와 이중 게시 방지를 구분해 기록한다. 로컬 성공만으로 이 단계를 완료 처리하지 않는다.

## C와 공유하는 배치 계약

- 배치·철회는 `studio.call` 경유가 기본이다. `studioChannelStore`는 호출마다 새로 만들고 배치 원본과 채널 목록의 저장 버전을 상호 검증한다. 중간 실패 후에는 전체 상태를 다시 조회하고 동일한 권한 아래 전체 작업을 재시도한다. 일부만 저장된 채널은 공개하지 않는다.
- 공용 채널 이슈 참조는 필터 없는 활성 배치에서 현재 추적 중인 최대 20개 이슈를 대상으로 한다. 모든 참여자의 권한 교집합, 이슈 보안과 제외 레이블, 에이전트 동의를 확인한다. 개인·첨부·업무 참조 또는 확인 불가 항목은 보류한다.
- 예약은 발신자 재접속 시 색인을 복구한다. `Check status`와 `/status`는 유효한 미발송 티켓만 다시 전송한다. 완료된 위임·회의·보고 제안은 정산과 현재 권한을 확인한 소유자에게 초안으로만 표시한다. 자동 게시·외부 알림은 없다.

## 모델·청구 설정

배포 환경에 별도 승인된 운영자 설정이 없으면 모델을 실행하지 않는다. 실제 값이나 비밀은 저장소에 넣지 않는다.

- `DOCKET_MODEL_GRANT`는 설치·계정·팀·개인 또는 프로젝트 영역·방·대상 에이전트에 한정한 단일 JSON 정책이다. 필드와 검증 기준은 `src/forge/workflow-runtime.ts`를 따른다. `DOCKET_REVIEW_GRANT`는 별도 설치·계정·팀·프로젝트·이슈·정책 세대에 묶이며 `src/forge/review-grant.ts`를 따른다. 만료는 Unix 밀리초, 입력·출력 단가는 토큰당 정수 마이크로 단위다. 일일 및 최초 업무의 호출·비용 한도를 모두 지정한다.
- 실제 사용량은 모델의 토큰 계량으로 산정한다. 알 수 없는 비용은 예약액을 보존한다. `DOCKET_BILLING_PUBLIC_KEY`는 Ed25519 공개 키의 DER SPKI Base64, `DOCKET_CURRENCY`는 통화 코드, `DOCKET_SIGNED_BILLS`는 최대 25개의 서명된 청구 항목 배열이다. 각 항목의 body는 설치·호출·영수증 ID, 통화, 금액, 모델이 들어 있는 UTF-8 JSON 문자열이고 signature는 그 원문에 대한 Base64 서명이다. 시간별 재조정에서 중복·변조·다른 설치의 청구를 거부한다. 외부 청구 발행자와의 실제 대조는 미검증이다.


## 실제 개발 환경

- 기존 OAuth 앱 두 개는 유지했다. Docket for Jira 개발자 공간에 Docket Review Desk를 등록했다. Forge ID는 `60fb820c-42f0-4d80-81e2-486a7f08744f`이다. 무료 한도 초과 시 개발자 공간에 요금이 부과될 수 있다는 조건에 동의 후 등록했다. production 배포, 유료 모델 호출, Jira 쓰기 권한, Guardian은 사용하지 않았다.
- CLI 계정, `forge:preflight`, Forge lint, development 배포와 두 설치를 확인했다. 두 사이트 모두 같은 계정으로 전역 My Tasks, 프로젝트 Docket, 프로젝트 설정 Agent Settings, 이슈 Completion Check를 열었다. Jira 기본 UI에서 합성 이슈를 한 건씩 만들었다. [QA KAN-1](https://docket-jira-qa-2026.atlassian.net/browse/KAN-1)은 칸반, [Dev DD-1](https://docket-jira-dev-2026.atlassian.net/browse/DD-1)은 서비스 프로젝트이고 고객 요청 유형은 지정하지 않았다.
- 2.1.0에서 QA 개인 업무 `Docket QA · SQL persistence check`를 AI 접근 없이 저장한 뒤 새로고침해 1건을 확인했다. Dev에는 0건이었다. 두 패널에서 각각 현재 키가 표시됐다. 분석 이력이 없는 초기 조회는 접근 불가와 동일한 일반 안내를 보여준다. Analyze now에서도 차단 사유가 사라지는 문제를 Chrome에서 재현한 뒤 회귀 검사를 추가했다.
- 2.2.0 (`1e25dbc`)으로 업데이트한 뒤 두 사이트에서 네 진입점을 다시 열었다. 두 이슈의 Analyze now가 모두 `Project analysis is off.`로 차단됐다. QA 업무 1건과 Dev 0건은 그대로였다. 이는 소규모 버전 업데이트 후 데이터 유지 증거다. 분석 성공이나 다른 사용자 간 격리를 입증하지 않는다.

## 합류 전 남은 조건

- B `4a6f6a6`의 요청은 서버의 접근 가능 프로젝트 열거와 personalEvidenceFeed 연결, Release Review 실행 임대 만료 후 재전달, JiraActionsHost 정책과 RevisionWriteVolume 한도의 일치다. 현재 큐는 이미 선점된 작업을 자동 복구하지 않는다. B의 작업 버전과 임대 검사를 함께 적용하고 중복 정산을 시험한 뒤 열어야 한다.
- C `fcd3e26`의 요청은 studio.participants, studio.channels.status, studio.channels.reconcile 및 선택적인 knowledge.verifyCitations 연결이다. 합류 후 채널 디렉터리 버전 충돌·부분 실패 복구와 인용 철회를 검증한다. 위 개발 빌드는 A 단독이다.
- 다른 권한의 두 번째 테스트 계정이 필요하다. M01–M10, T01–T08의 제한 댓글·권한 철회·다중 사용자 결과는 실사이트 미검증이다. 대규모 버전 변경 시 SQL 마이그레이션, 동시 쓰기 경쟁과 큐 재전달·예약 실행도 실환경 증거가 필요하다. 실제 모델 단가·범위별 승인과 서명된 청구 자료가 없어 모델·비용 대조는 모의 시험에 한정한다.
- 별도 병합 승인 후 B와 C를 통합하고 C가 동일 빌드의 화면을 검수한 다음 P01–P19 및 A01–A37을 항목별로 기록한다. Rovo 채택 시 영향 항목을 반복한다. 05는 계속 blocked다.
