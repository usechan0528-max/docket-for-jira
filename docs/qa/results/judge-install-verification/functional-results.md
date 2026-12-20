# 진입점·기능 검증

모든 항목은 실제 Jira Production 사이트에서 관리자 계정으로 확인했다. Jira 언어는 한국어, 테마는 Light, 창 폭은 약 1570px이다. DJV는 분석한 이슈가 15개 이상인 프로젝트, KAN은 4개인 프로젝트다.

## Issue Panel (Completion Check)

| # | 항목 | 결과 | 관찰 |
| --- | --- | --- | --- |
| F1 | 첫 로드 (KAN) | PASS | 4초 안에 "No current assessment"와 모델 버튼 표시 |
| F2 | 첫 로드 (DJV, 분석 이슈 15개 이상) | FAIL | 약 10초 뒤 "Docket is unavailable. Check your access and try again." 새로고침과 Try again을 반복해도 대부분 실패(D-02) |
| F3 | 오류 후 복구 | FAIL | 분석 실패 뒤에는 "Analyze now" 버튼만 남고 눌러도 진행되지 않는다. 페이지를 새로 열어야 한다(D-05) |
| F4 | 동의 문구 | PASS | 모델 버튼 위에 외부 전송 안내 표시 |
| F5 | 새로고침 후 유지 | PASS | DJV-1, DJV-15, KAN-2 결과 유지 |

패널은 이슈마다 제목 옆 앱 버튼 → "Completion Check"를 눌러야 열린다. 한 번 연 이슈에서는 계속 보인다.

## Project Page ("Docket" 탭)

| # | 항목 | 결과 | 관찰 |
| --- | --- | --- | --- |
| F6 | 프로젝트 홈 | PASS | Overview, Waiting On, Risks, Approval Inbox, Open Messenger, Studio, Agent Activity, Private release team, Safety Center, Agent Settings |
| F7 | Overview (DJV) | PASS | 10–14초 뒤 Analysis Coverage, Waiting On, Risks, Reports, Agent Activity 카드 표시. 이슈가 키가 아닌 내부 숫자 ID로 나온다(D-08) |
| F8 | Waiting On (KAN) | PASS | "Team requests"에 KAN-4가 waiting · promised로 표시. "Waiting on others"와 "Needs my reply"는 빈 상태 안내 |
| F9 | Waiting On (DJV) | FAIL | "No current result is available. Check configuration and access." Refresh requests 후에도 동일(D-02) |
| F10 | 요청 상세 | PASS | Jira status / Reply("Reply linked · not a fulfilment") / Docket assessment를 따로 보여 준다. Evidence, History, "Hide for me", "Report a wrong result" 있음 |
| F11 | Risks | NOT TESTED | 탭을 열지 못했다. Overview 카드에 Risks 2건이 보이는 것만 확인 |
| F12 | Agent Activity | PASS | 판정 변경 이력 표시. 항목이 `10021/comment:10044#0` 같은 내부 ID이고 모델 결과에도 "Rule policy-1"로 표시된다(D-08) |
| F13 | Studio | PASS | "AI Studio & Library" 로드, Agents (12) / Teams (10), Playground "Sandbox only". 저장·배포는 실행하지 않음 |
| F14 | Safety Center | PASS | 로드됨, "Guardian · off". 심사 모델 호출이 사용량에 반영되지 않는다(D-08) |
| F15 | 프로젝트의 Approval Inbox·Messenger | NOT TESTED | 시간 제약 |
| F16 | Agent Settings | PASS | 분석 상태표(Up to date 3, Failed 1), Enabled · manual, 제외 라벨·일일 한도·리뷰어 입력, Background access. 설정은 변경하지 않음 |
| F17 | Jira "프로젝트 설정" 메뉴에서 진입 | NOT TESTED | Project Page의 Agent Settings 버튼으로만 확인 |

## Global Page ("앱 → Docket")

| # | 항목 | 결과 | 관찰 |
| --- | --- | --- | --- |
| F18 | 홈 (My Workspace · Personal) | PASS | Site execution Enabled, Emergency stop, Safety Center, 9개 메뉴 |
| F19 | Overview | FAIL | 두 번 시도 모두 25초 넘게 로딩 골격만 표시되고 내용도 오류도 나오지 않았다(D-07) |
| F20 | My Tasks | PASS | 10–20초 뒤 로드. 요청에서 뽑은 제안 작업(KAN-4, DJV-1 등)과 Accept/Ignore 표시 |
| F21 | Approval Inbox | PASS | "No approvals to show" 빈 상태 |
| F22 | Report inbox | NOT TESTED | 시간 제약 |
| F23 | Messenger | PASS | "No conversations available" 빈 상태와 Refresh |
| F24 | Skills, Knowledge | NOT TESTED | 시간 제약 |
| F25 | Coach | PASS | "Consent required" 안내와 "Opt in to Work Insights". 동의는 하지 않음 |

## 공통

| # | 항목 | 결과 | 관찰 |
| --- | --- | --- | --- |
| F26 | 화면 이동과 뒤로 가기 | PASS | "Back to project", "Back to workspace", "Back to Waiting On" 동작 |
| F27 | 좁은 화면 | NOT TESTED | 자동화 브라우저의 창 크기가 바뀌지 않았다 |
| F28 | 다크 모드 | NOT TESTED | Jira 계정 테마를 바꾸지 않았다 |
| F29 | Light 테마, 영어 UI 일관성 | PASS | 앱 문구는 모두 영어이고 Jira 화면과 어울린다 |
| F30 | 개발용 문구·내부 식별자 노출 | FAIL | 계정 ID, 내부 이슈·프로젝트 숫자 ID, "Rule policy-1", "Authorization generation 0", "ledger micro-units · Currency unknown"(D-08) |
| F31 | 테스트용 버튼 | PASS | 테스트 컨트롤이 보이지 않았다 |
| F32 | Jira 쓰기 기능(후속 댓글 게시 등) | INTENTIONALLY DISABLED | 심사 패키지는 읽기 전용이고 설치 권한에 쓰기 범위가 없다 |
| F33 | 개인 팀·프로젝트 팀, Private release team | NOT TESTED | 시간 제약. 두 번째 계정도 없었다 |
