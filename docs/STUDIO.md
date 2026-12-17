# AI Studio & Library · P01–P04, P09

[공식 명세](SPEC.md) · [실행](AGENT_ENGINE.md) · [권한](PERMISSIONS.md)

## 생성과 재사용

1. New agent 또는 New team에서 템플릿, 자연어 설명, 빈 구성, 기존 정의 복제 중 선택한다. AI 생성 결과는 저장 전 초안으로 보여준다.
2. Quick에서 에이전트는 직무·이름·목표·기본 스킬을, 팀은 목적·리더·구성원·연결 프로젝트를 확인한다. 템플릿 기준 목표 시간은 각각 30초와 1분이다. 개인 팀은 프로젝트 없이도 저장한다.
3. Advanced에서 업무 지침, 모델, 스킬·지식·기억, 자율성, 보고 대상·형식·빈도, 접근 범위와 행동별 승인을 편집한다. 직무에 맞는 입력과 판단 기준으로 개성을 구분한다. 별도 성격 설정은 두지 않는다.
4. Playground에서 예시 입력으로 예상 담당자, 근거, 출력, 권한 부족, 승인 단계, 비용을 확인하고 이전 버전과 비교한다. 운영 위임·쓰기·알림·기억 저장은 모의 처리한다. 실제 모델 시험은 동일한 예산에서 차감한다.
5. Save draft → Publish version → Deploy 순으로 진행한다. 대상과 유효 권한 차이를 확인한 뒤 활성화한다. 원본 수정은 새 버전이며 기존 배치는 유지한다. 복원도 새 버전을 만든다.

이름 기본값은 직무명이다. 앞뒤 공백 제거, 연속 공백 축약, 대소문자 정규화 후 개인별 라이브러리 또는 프로젝트 공용 영역 안에서 고유해야 한다. 동일 직무는 허용한다. 복제·가져오기·이름 변경·동시 저장 시에도 중복을 막고 새 이름을 요청한다. 같은 정의는 여러 팀에 배치하되 같은 팀에 중복 배치하지 않는다.

배치별로 프로젝트, 이슈 유형, 컴포넌트, 라벨, 우선순위, 담당자, 스프린트, 버전, JQL로 대상을 좁힌다. 지침·스킬·일정·보고 경로를 덮어쓸 수 있다. 대화·업무·실행 이력은 배치별로 격리한다. 배치 해제 시 예약과 진행 작업을 중지하고 과거 기록도 현재 권한에 따라 조회한다.

## 팀 구성

개인 팀은 여러 개, 프로젝트 공용 팀은 프로젝트당 하나다. AI 리더를 포함해 **팀당 AI 최대 15명**이다. 사람은 제외한다. 그룹은 한 단계로만 구성하고 하위 리더를 두지 않는다. 여러 그룹에 속해도 한 번 센다. 일반 구성원 외에 Advisor는 의견, Reviewer는 근거 검토를 맡는다. 리더와 대체 담당자를 지정해도 승인권은 생기지 않는다.

| ID | 팀 템플릿 | 리더 | 나머지 구성원 |
|---|---|---|---|
| TEAM-01 | Personal Productivity | 사용자 | Personal Assistant, Schedule Manager, Work Coach(동의 후) |
| TEAM-02 | Project Management | PM | Schedule Manager, Risk Analyst, Follow-up Manager, Reporter |
| TEAM-03 | Software Development | Tech Lead | PM, QA Engineer, Risk Analyst, Scrum Master |
| TEAM-04 | Startup | 사용자 | PM, Tech Lead, Risk Analyst, Personal Assistant |
| TEAM-05 | Product Management | PM | Tech Lead, QA Engineer, Reporter |
| TEAM-06 | Customer Success | PM | Follow-up Manager, Tech Lead, Reporter |
| TEAM-07 | Release Management | Release Manager | PM, QA Engineer, Tech Lead, Risk Analyst |
| TEAM-08 | Quality Assurance | QA Engineer | Tech Lead, Risk Analyst, Follow-up Manager |
| TEAM-09 | Agile & Scrum | Scrum Master | PM, Schedule Manager, Reporter |

첫 통합 전용 Release Review Team은 PM 리더와 QA Engineer 두 명이다. Product Management에는 Feature Prioritization, Feedback Summary, Product Backlog Review 절차를 추가한다. 팀 생성 시 구성원을 추가·제거·교체하고 기존 에이전트를 선택할 수 있다.

## 직무별 초기 장착

| 직무 | 기본 스킬 | 입력에서 산출할 결과 |
|---|---|---|
| PM | Project Overview, Task Breakdown, Task Delegation, Progress Tracking, Priority Assessment | 목표·진행 현황에서 책임자와 실행 계획 |
| Scrum Master | Sprint Planning, Sprint Overview, Standup Summary, Carryover Analysis, Retrospective | 스프린트 변경에서 이월 원인과 개선안 |
| Schedule Manager | Deadline Tracking, Overdue Detection, Schedule Conflict Detection, Dependency Analysis, Delay Impact Analysis, Milestone Tracking | 기한·선후 관계에서 충돌과 지연 영향 |
| Risk Analyst | Risk Detection, Risk Assessment, Risk Mitigation, Stale Issue Detection, Risk Report | 정체와 차단 근거에서 위험과 완화책 |
| QA Engineer | Test Result Review, Evidence Verification, Acceptance Criteria Check, Defect Analysis | 테스트 원문에서 통과·실패·미확인과 누락 근거 |
| Tech Lead | Technical Review, Requirement Analysis, Requirement Clarification, Impact Analysis, Implementation Planning, Technical Debt Review | 요구사항과 의존성에서 영향 범위와 기술 계획 |
| Release Manager | Release Readiness, Approval Tracking, Approval Withdrawal Detection, Release Notes | 품질·승인 이력에서 배포 조건과 미해결 항목 |
| Follow-up Manager | Request Extraction, Response Matching, Fulfillment Check, Follow-up Draft | 대화에서 미이행 요청과 후속 초안 |
| Reporter | Daily Report, Weekly Report, Sprint Report, Change Summary, Report Formatting, Evidence Citation | 기간별 변경에서 출처가 있는 보고서 |
| Personal Assistant | Daily Briefing, Personal Task Management, Commitment Detection, Cross-project Overview, Priority Planning | 허용된 개인 업무에서 오늘 계획 |
| Work Coach | Work Pattern Analysis, Improvement Suggestions | 동의한 기간의 기록에서 개선 실험 |
| Custom | 직접 선택 | 사용자가 입력·기준·출력 지정 |

## 기본 스킬 57종

| 분류 | 영역 | 항목 |
|---|---|---|
| S01 | 프로젝트 | Project Overview, Task Breakdown, Task Delegation, Progress Tracking, Priority Assessment, Blocker Detection, Action Planning |
| S02 | 일정 | Deadline Tracking, Overdue Detection, Schedule Conflict Detection, Dependency Analysis, Delay Impact Analysis, Milestone Tracking |
| S03 | 개발 | Technical Review, Requirement Analysis, Requirement Clarification, Impact Analysis, Implementation Planning, Technical Debt Review |
| S04 | 품질·배포 | Test Result Review, Evidence Verification, Acceptance Criteria Check, Defect Analysis, Release Readiness, Approval Tracking, Approval Withdrawal Detection, Release Notes |
| S05 | 위험 | Risk Detection, Risk Assessment, Risk Mitigation, Stale Issue Detection, Risk Report |
| S06 | 커뮤니케이션 | Request Extraction, Response Matching, Fulfillment Check, Follow-up Draft, Customer Response Draft, Meeting Summary, Executive Summary |
| S07 | 보고 | Daily Report, Weekly Report, Sprint Report, Change Summary, Report Formatting, Evidence Citation |
| S08 | 애자일 | Sprint Planning, Sprint Overview, Standup Summary, Carryover Analysis, Retrospective |
| S09 | 개인 | Daily Briefing, Personal Task Management, Commitment Detection, Cross-project Overview, Priority Planning, Work Pattern Analysis, Improvement Suggestions |

## Skill Builder와 배포

- Instruction은 판단 지침과 출력 형식, Action은 허용 목록의 도구 하나와 입출력, Workflow는 여러 단계와 분기를 정의한다. 이름·설명·사용 조건·입력 스키마·절차·요구 권한·예시·출력 스키마·소유자·버전을 저장한다.
- 템플릿, 직접 작성, 자연어, 완료 업무의 Save as skill에서 시작한다. 반복 절차가 30일에 3회 이상이면 제작 또는 개선을 제안한다. 실제 이름·프로젝트·기간·우선순위·출력값은 변수화하고 소유자가 검토한다.
- Simple에서는 목표와 입출력을, Advanced에서는 단계 블록을 편집한다. 텍스트·숫자·날짜·프로젝트·이슈·사용자·파일·JQL·에이전트 입력은 실행 시 값, 기본값, 현재 문맥, 이전 출력, 동적 선택에서 가져온다. 필수값 누락 시 질문한다.
- 블록은 Input, Retrieve, Analyze, Filter, Calculate, Condition, Parallel, Run Skill, Delegate, Review, Approval, Action, Generate, Notify, Output이다. 최대 20단계, 중첩 깊이 3이다. 저장과 실행 시 순환·임의 코드·스키마 불일치를 차단한다.
- 단독·에이전트·팀 실행을 지원한다. 배치 추가분 포함 에이전트당 20개까지 장착한다. 명시 지정 → 워크플로 지정 → 팀 규칙 → 에이전트 선택 순이다. 자동 선택만으로 작업을 시작하지 않는다. 각 단계마다 실행 권한을 재검사한다.
- 정의 공유 범위는 비공개, 지정 사용자, 프로젝트다. 사용·복제·편집 권한을 구분한다. 구독자는 변경 비교 후 적용하며 구독 회수 시 실행을 중지한다. 독립 복제는 새 소유자와 별도 이력을 가진다. 기존 실행은 버전을 고정하되 철회된 권한을 유지할 수 없다.
- 에이전트·팀·스킬 정의를 JSON으로 교환하고 스킬은 SKILL.md도 지원한다. 비밀·인증·권한 부여·프로젝트 실데이터·이력·기억을 제거한다. 가져온 문서는 비활성 초안으로 파싱하고 도구와 참조를 다시 연결해 시험한다.
