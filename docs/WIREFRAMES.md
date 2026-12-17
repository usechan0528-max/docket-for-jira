# Docket v0.3 화면 설계

[디자인 시스템](DESIGN_SYSTEM.md) · [검수 기준](UI_GUIDE.md) · [공식 명세](SPEC.md)

## 화면별 구성과 이동

| 진입점 | 첫 화면에서 보이는 정보 | 주 행동과 다음 화면 |
|---|---|---|
| Overview | 개인 범위, 오늘 계획, AI 팀 상태, 대기·승인, 주요 위험 | 위젯에서 필터된 원본 목록 열기. 위젯 표시·순서 변경 |
| My AI Teams | 팀·리더·프로젝트·진행 업무·중지 상태 | 팀 선택 → 구성원·그룹·배치 상세 → 대화 또는 위임 |
| Studio & Library | Agents, Teams, Skills, Knowledge, Memory와 버전 | New → Quick → Advanced → Playground → 변경 비교 → Deploy |
| Messenger | 방 목록, 왼쪽 정렬 대화·진행 카드, 접을 수 있는 스레드·업무 상세 | 멘션 → 업무 전환 → 담당자·기한 확인 → 카드에서 개입 |
| Meeting | 안건·참여자·라운드·소모량, 의견과 근거 | 일시 정지·반론 요청 → 회의록 → 실행 항목 확인 |
| My Tasks | My Day와 Today, 저장 필터, 네 보기, Quick add | 행 선택 → 세부 정보·AI 접근 → 위임 또는 Jira 공개 초안 비교 |
| Approval Inbox | 기한·위험·프로젝트별 요청과 승인 순서 | 전후 차이·수신자 확인 → 승인·반려·수정 요청 → 실행 결과 |
| Work Insights | 동의·기간·표본, 추이·병목·근거 | 사례 열기 → Coach 제안 검토 → 목표와 확인일 저장 |
| Project AI Team | 공용 범위·분석 진행률·미확인·위험·대기 | 요청 선택 → 근거 펼치기 → 신고·정정 → Agent Activity |
| Agent Settings | 운영 모드·분석 범위·지침·정책·검토자 | 미리보기 → 영향 확인 → 배포 또는 새 버전 복원 |
| Safety Center | 중지 범위·사건·Guardian·사용량·예약액 | 사건 확인 → 정지·격리·재개 검토. Emergency Stop은 항상 접근 가능 |
| Completion Check | Jira 상태 옆 독립된 이행 요약·누락 승인·응답자 | 근거 확장 → 후속 초안 검토 → 허용된 행동 선택 |

## v0.2 클릭형 예시의 적용 범위

아래 HTML은 P14의 네 화면을 설명하는 기존 자산이다. 전체판의 탐색·스타일·범위는 위 표와 디자인 시스템을 따른다.

[클릭형 와이어프레임](../wireframes/index.html) · [기능 명세](FUNCTIONAL_SPEC.md) · [인수 기준](ACCEPTANCE.md)

HTML 파일을 내려받아 브라우저에서 연다. 외부 서버나 토큰 없이 동작한다. Payments는 카드 결제 기능을 개발하는 가상 Jira 프로젝트명이고 PAY는 이슈 키 접두사다. Release approval은 그 기능을 배포해도 된다는 승인이다. 제품이 전자결재 시스템을 대신하지 않는다. 합성 이슈 두 건으로 상호작용을 설명한다. 128건의 처리 범위와 호출 수는 예시다. 화면을 다시 불러오면 초기 상태로 돌아간다.

## Jira에서 Docket 열기

- **프로젝트** — Payments의 Board, List 옆에 [Docket 탭](../wireframes/index.html)이 있다. 이 [프로젝트 페이지](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-project-page/) 안에서 Waiting On, Agent Activity, Agent Settings를 전환한다.
- **이슈** — [Board](../wireframes/index.html#board)에서 Payment release를 열고 제목 옆 **Docket**를 누른다. Description과 Activity 사이에 [이슈 패널](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-issue-panel/)이 펼쳐진다. 실제 Jira에서는 이슈 편집 권한이 있어야 패널 추가 버튼이 보인다.
- **바로 비교** — [PAY-142 상세](../wireframes/index.html#issue)에서 Jira 상태는 Done이지만 세 요청 중 두 건만 이행됐다. Release approval의 근거를 아래 Comments와 대조할 수 있다.

![Payments 프로젝트 보드와 Docket 탭](../wireframes/board.png)

![PAY-142에서 패널을 열기 전](../wireframes/issue.png)

오른쪽 위 프로필을 열면 역할을 바꾸거나 First run, Simulate event, Reset demo를 실행할 수 있다. 넓은 화면에서는 왼쪽 위 버튼으로 사이드바를 접고 펼친다. 보드에서 이슈 키·제목 검색과 담당자 필터를 함께 사용할 수 있다.

### Atlassian 공개 캡처와 비교

| 기준 화면 | 기존 와이어프레임 | 반영한 배치 |
|---|---|---|
| [Jira 탐색 안내](https://support.atlassian.com/jira-software-cloud/docs/what-is-the-new-navigation-in-jira/) · [프로젝트 캡처](https://images.ctfassets.net/zsv3d0ugroxu/6hjTEkGdu6NOmXMM3o4QhN/1ddc5cd5277ac5c3a789cfe53a7ba341/Jira_feature_-_Horizontal_project_nav.png) | Payments와 최근 이슈 위주로 구성한 사이드바, Board·List·Docket 세 탭 | 공통 메뉴 아래 Spaces와 보드를 배치하고 가로 탭에 Docket을 추가했다. 보드 위에 검색, 아바타와 필터를 모았다. |
| [새 이슈 상세 안내](https://community.atlassian.com/forums/discussion/3287672/general-availability-the-new-jira-work-item-view) · [이슈 캡처](https://us.v-cdn.net/6038660/uploads/J8AR4LPCFW75/image.png) | 고정 사이드바, 제목 아래 앱 버튼, 두 열의 속성 표 | 사이드바를 기본으로 접고 제목 옆에 앱 버튼을 놓았다. 오른쪽 상단에 상태를 표시하고 Details의 필드명 아래에 값을 배치했다. Activity 위에 Completion Check가 열린다. |

Jira 탐색과 이슈 필드는 모의 화면이다. 실제 앱이 그리는 범위는 Docket 탭의 본문과 이슈 패널 내부다. 공개 캡처의 프로젝트와 필드는 예시이며 이 데모는 Payments의 합성 이슈 두 건을 사용한다. Create, Ask Rovo, 추가 프로젝트 탭, 첨부와 댓글 입력 등 주변 Jira 기능은 배치만 표시한다. 브라우저 설정에 따라 테마가 바뀐다.

## 1. Agent Settings

![Agent Settings](../wireframes/settings.png)

| 위치 | 사용자의 결정 | 동작과 피드백 |
|---|---|---|
| 제목과 상태 | 지금 자동으로 분석하는가 | Automatic / Manual은 기본 실행 방식이다. Pause는 일시 정지이며 재개 시 기존 모드를 유지한다. |
| Project instructions | 어떤 근거가 있어야 완료인가 | 편집 시 Draft로 바뀐다. 미리보기에서 현재와 새 규칙의 판단 사유를 비교한다. Publish 전에는 팀의 결과가 유지된다. |
| Analysis scope | 어떤 요청을 추적하는가 | Edit scope에서 요청 유형을 고른다. 실제 제품의 이슈 유형과 제외 라벨은 운영 명세를 따른다. |
| Project coverage | 얼마만큼 확인됐는가 | 현재 사용자가 볼 수 있는 이슈의 최신·대기 수와 비율을 병기한다. 일일 한도는 별도 막대로 표시한다. |
| Reviewers | 누가 팀 판정을 바꿀 수 있는가 | 관리자는 검토자를 지정한다. 일반 사용자에게 팀 쓰기 버튼을 제공하지 않는다. |

**체험 경로** — First run에서 처음 연결하는 화면을 본다. 기본 화면은 이미 연결된 상태다. Try a QA rule → Preview changes를 누르면 QA 결과에 보고서 링크를 요구하는 예시가 추가된다. Publish v4 후 PAY-142 이행 수는 2/3에서 1/3으로 내려간다. History → v3 Restore as draft → Preview changes → Publish v5로 복원한다.

![Instruction preview](../wireframes/preview.png)

**구현 시 오류 상태** — 오래된 지침을 배포하려 하면 “Instructions changed. Preview again.”을 보여주고 초안을 보존한다. 예산 소진 시 재개 시각, 권한 변경 시 읽기 전용 사유를 표시한다. 실제 정책 해석, 동시 저장과 지침 검증은 백엔드 단계에서 구현한다.

## 2. Waiting On

![Waiting On](../wireframes/waiting.png)

Mina가 받아야 할 두 요청 중 오늘 기한인 PAY-151을 먼저 놓는다. Jin으로 변경하면 Waiting on me에 같은 두 건이 보인다. Alex는 Team waiting에서 확인한다. Hide for me는 자신의 목록에만 적용한다. 이슈 키 또는 **Open**을 누르면 해당 이슈의 Completion Check로 이동한다.

실제 제품은 목록 위에 점검 상태와 재처리 필요 건수를 표시한다. 결과 0건과 아직 분석 중인 상태를 구분한다. 복귀 시 탭·필터·스크롤을 복원한다.

## 3. Completion Check

![Completion Check](../wireframes/check.png)

Waiting On에서 이슈를 열면 패널이 펼쳐진 상태로 시작한다. 보드나 목록에서 열면 직접 펼친다. PAY-142 → Release approval → View evidence에서 Mina의 요청과 Jin의 답을 대조한다. Mina는 Draft follow-up으로 편집하고 복사한다. Jira에 게시하지 않는다.

**역할별 동작** — 오른쪽 위 프로필에서 Alex로 전환하고 PAY-142의 승인 근거를 연다. Correct result에서 제외 사유를 입력하면 팀 목록과 활동에 반영된다. 복원도 사유를 남긴다. 일반 열람자의 Report issue는 검토함으로 보내며 현재 판정을 유지한다.

## 4. Agent Activity

![Agent Activity](../wireframes/activity.png)

Reset demo 후 Simulate event → Approve로 승인하고 다시 Withdraw로 철회한다. 활동에서 Approval confirmed를 선택하면 당시 Fulfilled와 현재 Needs review를 비교할 수 있다. 원문과 적용된 지침 버전을 확인하고 현재 이슈로 이동한다. 필터는 이슈, 변경 종류, 행위자의 교집합이다.

Manual 또는 Paused에서 같은 이벤트를 재현하면 현재 통계에서 오래된 결과가 분리된다. Manual에서는 Analyze now를 누르고, 일시 중지 중이면 Resume agent로 재개한다.

## 5. 반응형과 구현 경계

- 넓은 화면은 프로젝트 탐색, 편집 영역, 운영 상태를 분리한다. 좁은 화면에서는 탐색을 상단으로 옮기고 본문을 한 열로 쌓는다. 모바일의 요청 설명은 상태와 동작 위에 두고 지침 비교는 현재 → 초안 순으로 읽는다.
- 프로토타입의 역할 전환과 이벤트 시뮬레이션은 설계 검토용이다. 실제 Forge에서는 이슈 패널과 프로젝트 페이지를 구분하고 실사용자에게 역할 전환이나 이벤트 모의 실행을 제공하지 않는다.
- QA 링크 예시만 규칙으로 처리한다. 임의 자연어, 실제 권한·할당량·이벤트·영구 저장·재시도, 전체 검토자 편집과 25건 이상 페이지 처리는 모의 시연 범위 밖이다. 역할 전환은 접근 통제 구현의 증거가 아니다.
- Jira 아이콘은 디자인 스킬에 포함된 [Gil Barbara의 logos](https://github.com/gilbarbara/logos) 자료를 사용했다. 아이콘 자료의 CC0와 상표 사용 권한은 구분하며 출품 영상에는 실제 설치 환경의 허용된 자산만 사용한다.
