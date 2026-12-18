# 4차 Track A 결과

기준은 `ab6bdfdb6bf5a1fe6f1be302d36d6fbf1edbe865`이며 3차 통합 `62cd5fb`의 후속 커밋이다. `codex/round-4-a`의 구현 커밋은 `d8d81ad0d35ad0dadeccff962cd9a83bc482a987`이다. 01 단계 8과 05 단계 0–3의 로컬 근거만 갱신했다. 05의 실환경 차단 상태는 유지한다.

## 호출과 설치 조건

- [모델 조회](https://platform.claude.com/docs/en/api/models/retrieve)에서 요청 ID와 일치하는 접근 가능한 모델만 사용한다. [Messages](https://platform.claude.com/docs/en/api/messages/create)로 시스템 지시문과 허용된 입력만 보낸다. 리디렉션과 자동 재시도는 금지하고 20초에 요청을 중단한다. 사용량이 불명확하면 예약을 보존한다. Forge LLM 의존성과 모듈을 제거했다.
- 개발 환경에서 배포와 외부 전송, 비용 승인이 모두 확보된 뒤에만 운영자가 Forge 암호화 변수 `ANTHROPIC_API_KEY`와 별도 스위치 `DOCKET_ANTHROPIC_ENABLED=true`를 설정할 수 있다. 이번 작업에서는 설정하지 않았다. 기본값은 꺼짐이다. 설치별로 승인된 `DOCKET_MODEL_GRANT` 또는 `DOCKET_REVIEW_GRANT`가 필요하다. 각 변수는 한 범위만 허용한다. 두 사이트에 자동으로 공유하지 않는다.
- 두 허가 모두 `externalTransfer` 값이 `anthropic`이어야 한다. 설치·사용자·팀·만료 시각, 정확한 모델, 양수인 입력·출력 토큰별 정수 단가와 최대 토큰, 일일·최초 업무별 비용 및 횟수를 지정한다. Messenger는 영역·방·대상·초안 허가와 공용일 때 프로젝트, Review는 프로젝트·이슈·설정 세대를 확인한다. 기존 허가는 재사용할 수 없다.
- 백엔드에서만 `https://api.anthropic.com`을 허용한다. Jira 근거와 대화가 외부로 전송될 수 있어 이 구성은 [Runs on Atlassian 자격](https://developer.atlassian.com/platform/forge/runs-on-atlassian/)을 충족하지 않는다. [Forge 버전 정책](https://developer.atlassian.com/platform/forge/versions/)에 따라 새 메이저 배포와 설치별 관리자 동의가 필요하다. 승인 전에는 기존 설치를 유지한다. 중단 시 스위치와 허가를 해제해 재배포하고 미확정 청구를 대조한다. 외부 통신 허용 자체를 철회할 때는 해당 선언을 제거한 빌드를 별도 검증한다.

## 검수 기록

아래 로컬 결과는 모두 `d8d81ad` 기준이다. 가짜 Jira·Bridge·모델·HTTP, SQLite와 로컬 브라우저를 사용했다. 각 시험은 독립 상태에서 실행하며 실제 게시·과금·권한 변경은 없다.

| 역할과 범위 | 기대 결과 | 관찰 결과와 근거 |
|---|---|---|
| 운영자 및 계정 소유자 | 미승인, 요율 누락, 다른 설치, 비활성 모델은 차단 | anthropic, approved-runtime, review-grant에서 차단 확인. 429·타임아웃·응답 모델 불일치 시 재호출 없음 |
| 검토 담당자 | 근거 변경과 정지 이후 결과 차단, 중복 과금 방지 | review-runtime에서 210초 감시 예약, 갱신된 임대, 작업자 유실, 권한 회수와 중복 전달 확인. budget, billing-evidence, runs에서 잔액·재개·서명 중복 확인 |
| 공유방 참여자 | 위임·회의·예약·보고 시 수신권 검증 | workflow-runner에서 모델 조회 중 권한 회수 후 호출 1회가 재현됐고 수정 후 0회. channel-capacity와 messenger-workflow에서 예약 전송과 초안 보류 확인 |
| Studio 관리자와 개인 사용자 | 부분 저장 및 불완전 목록의 정보 감춤 | round3-channel-commit과 studio-host에서 복구, 누락·중복·50개 초과 목록의 unavailable 표시 확인. 실제 50개 초과 전수 집계는 미지원 |

`npm run test:integration`에 포함된 `npm run check`에서 Node 308개, Vitest 446개, Python 70개 통과. anyio의 pytest 10 관련 경고 1건. 브라우저 5종 통과. UI 빌드에 키 변수명·활성화 스위치·외부 주소 없음. `npm run forge:preflight` 통과. `forge lint`는 오류 0, 경고 0, MAJOR_VERSION_RULE 승인 1건으로 실패했다.

## 실환경과 합류 요청

- Forge CLI 읽기 전용 조회에서 QA KAN과 Dev DD 모두 development 메이저 2 최신 설치이며, 버전 2의 외부 통신 목록은 비어 있고 범위는 read:jira-work와 storage:app이다. 마지막 성공 배포는 2026-12-18 18:00:48 UTC다. 2.3.0은 3차 기록이며 이번 CLI 출력으로 세부 버전이나 Git SHA까지 확인되지 않았다. 새 코드의 실사이트 검증은 없다.
- B는 SQL 동시 예약·업그레이드·큐 재전달과 프로젝트 열거의 실환경 근거를 같은 빌드에서 확인해야 한다. 50개 초과 또는 불완전 목록은 집계 불가로 유지한다. 추가 리졸버와 정책 포트는 합류 시 대조한다.
- C는 studio.channels.status와 studio.channels.reconcile의 기존 버전 정보와 선택 필드 recommendedAction, pendingRevocationDetected를 사용한다. 생산자가 제공할 때만 전달하며 배치 ID는 제외한다. evidenceSnapshot은 전체가 확인된 경우에만 반환하며 null은 조회 불가다. C 변경과의 통합은 미실시다.
- 병합·배포·추가 계정·유료 호출·Guardian·쓰기·제출은 진행하지 않았다. 별도 승인 후 두 사이트의 동일 빌드 확인 및 M01–M10, T01–T08을 먼저 진행한다. 이후 권한이 확보될 때만 쓰기·Guardian, UI와 P01–P19·A01–A37 회귀를 수행한다. T09는 제외하고 Rovo 채택 시 B01·T10·A38과 영향 사례를 추가한다.
