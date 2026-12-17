# Docket 디자인 시스템 · Jira 안의 AI 업무 공간

[공식 명세](SPEC.md) · [화면 흐름](WIREFRAMES.md) · [검수](UI_GUIDE.md)

## 정보 구조

Jira의 탐색·테마·페이지 제목을 유지한다. 자주 하는 업무를 먼저 배치하고 AI 설정은 Studio에 모은다. 개인·공용 범위와 현재 프로젝트를 제목 옆에 계속 표시한다. 한 Global Page 안에서 내부 경로로 이동한다.

| Forge 진입점 | 첫 화면 | 하위 화면 |
|---|---|---|
| jira:globalPage · Apps | My Workspace / Overview | My AI Teams, Messenger, My Tasks, Waiting On, Approval Inbox, Work Insights, AI Studio & Library, Safety Center, Usage & Budget |
| jira:projectPage | Project AI Team | Overview, Messenger, Waiting On, Risks, Reports, Agent Activity, 이슈별 판정 |
| jira:projectSettingsPage | Agent Settings | 팀·지침·범위·검토자·실행 정책·예산·Guardian |
| jira:issuePanel | Completion Check | 요청·근거·정정·후속 조치·위임 |

읽기 전용 계정에서 패널 열기 버튼이 보이지 않는 경우 프로젝트 페이지의 이슈 상세에서 같은 판정을 제공한다. 접근 제약은 실제 계정으로 검증한다.

## 시각 언어와 상호작용

- [Atlassian Design System](https://atlassian.design/)의 토큰·아이콘·컴포넌트를 우선한다. Deep Teal은 Docket 로고에 한정한다. 작업 강조·상태·배경·테두리는 Jira의 의미별 토큰과 라이트·다크 테마를 따른다. AI는 직무 아이콘·이니셜·사용자 지정 이미지에 AI 배지를 붙여 사람과 구분한다.
- 제목, 요약, 다음 행동, 근거 순으로 읽히게 한다. 상태는 텍스트와 아이콘을 겸한다. Jira 상태, Docket 이행, AI 실행, 사용자 승인 상태를 별도 라벨로 표시한다. 원문과 입력은 원래 언어를 유지하며 기본 UI와 생성 문안은 영어다.
- 표는 필터·정렬·열 선택·행 상세를 제공한다. 짧은 편집은 인라인, 원문 대조는 측면 패널, 권한 변경과 게시 확인은 대화상자를 사용한다. 화면마다 주 행동 하나를 강조한다. Compact와 Comfortable 밀도, 보기·정렬·위젯 순서는 개인별로 저장한다.
- 초기 로딩은 구조를 유지하고 빈 목록은 다음 행동을 제공한다. 분석 중·부분 처리·최신성 미확인·권한 없음·예산 보류·오류를 구분한다. 접근할 수 없는 자료의 존재나 건수를 암시하지 않는다. 재시도해도 입력 초안을 유지한다.
- 키보드 순서, 포커스 표시·복귀, 스크린 리더용 라벨과 상태 알림, 색상 대비, 모션 감소를 검수한다. 차트에 같은 수치의 표를 제공한다. 드래그 작업에는 버튼 대안을 둔다.

## 반응형 기준

브라우저 전체가 아닌 앱 컨테이너 너비로 판단한다. 1200px 이상은 목록·본문·상세 3열, 960–1199px은 상세 접기, 768–959px은 보조 탐색 접기, 480–767px은 한 화면에 한 작업, 480px 미만은 필수 필드와 주 행동을 우선하고 나머지는 펼친다. 좁은 이슈 패널에서는 대시보드 레이아웃을 사용하지 않는다.
