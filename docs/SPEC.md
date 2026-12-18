# Docket for Jira 공식 제품 명세 v0.3

2026-12-18 · Codegeist · Apps for Software Teams · 설계 확정 기준

[전체 PRD](PRD.md)가 제품 범위를 정하고 이 문서와 아래 세부 명세가 동작을 정의한다. [MVP PRD](MVP_PRD.md)는 첫 통합 시험의 인수 조건을 정한다. [실행 계획](DELIVERY.md)은 검증할 작업과 증빙을 관리한다. 명세의 존재는 구현 완료를 뜻하지 않는다.

- 첫 통합에서는 한 사이트·한 프로젝트의 Release Review Team으로 PM → QA → PM을 실행한다. M01–M10과 T01–T08을 읽기 전용으로 검증한다. 후속 댓글은 복사까지만 허용한다.
- 출품 목표는 P01–P15 전 기능이다. 기존 P16–P19는 이 기능들에 처음부터 적용하는 공통 요구사항이다. 이번 출품에서는 T09를 미실시로 기록하고 전체 회귀를 통과해야 한다. B01/T10 Rovo는 본선 기능 검증 뒤 선택한다. 자체 엔진은 Rovo 없이 동작한다.
- 한 Forge 설치 안에서 완성한다. 독립 서비스, 범용 외부 API·MCP 연동은 제외한다. [대회 점검표](CODEGEIST.md)는 제출 절차에 적용한다.
- 아래 기준에서 금지·격리·인원 상한은 고정이다. 기본값·목표 시간·초기 실행 한도는 시험 결과에 따라 조정하며 변경 이유를 [설계 결정](ADR.md)에 남긴다.

## 논의 영역별 문서 안내

| 확정한 영역 | 세부 기준 |
|---|---|
| 01 시스템 아키텍처 | [기술 구성](ARCHITECTURE.md), [데이터](DATA_MODEL.md), [API](API_SPEC.md) |
| 02 자체 실행 엔진 | [상태 전이·협업·실행 한도](AGENT_ENGINE.md) |
| 03 에이전트 생성 | [직무별 초기 장착과 배치](STUDIO.md) |
| 04 AI 팀 생성 | [9개 템플릿과 운영 모드](STUDIO.md) |
| 05 메신저와 위임 | [대화·회의·보고](AGENT_ENGINE.md) |
| 06 스킬 제작 | [57개 기본 스킬과 Builder](STUDIO.md) |
| 07 지식과 기억 | [출처·검색·학습 동의](KNOWLEDGE_MEMORY.md) |
| 08 권한과 승인 | [행동 정책·예외·실행 확인](PERMISSIONS.md) |
| 09 개인 업무 | [My Tasks·위임·Jira 전환](WORKSPACE.md) |
| 10 프로젝트 자동 분석 | [공용 팀 운영](TEAM_AGENT.md), [판정 규칙](FUNCTIONAL_SPEC.md) |
| 11 개인 업무 코칭 | [Work Insights·Work Coach](WORKSPACE.md) |
| 12 UI/UX | [디자인 시스템](DESIGN_SYSTEM.md), [화면별 동선](WIREFRAMES.md), [검수](UI_GUIDE.md) |

## 제품 요구사항과 인수 경계

| ID | 계약 | 대표 검증 |
|---|---|---|
| P01 | [개인 팀](STUDIO.md) | 두 팀에 같은 프로젝트를 연결해도 다른 팀의 대화가 검색되지 않는다 |
| P02 | [공용 팀](TEAM_AGENT.md) | 동시 생성 시 프로젝트당 한 팀만 남는다 |
| P03 | [에이전트와 배치](STUDIO.md) | 동명이인과 16번째 AI를 거부하고 복원 버전을 구별한다 |
| P04 | [리더십](AGENT_ENGINE.md) | 세 운영 모드에서 직접 지시와 보고 수신자를 확인한다 |
| P05 | [정책과 승인](PERMISSIONS.md) | 승인 후 원문 변경·권한 회수·중복 클릭 시 부작용이 없다 |
| P06 | [Messenger](AGENT_ENGINE.md) | 회의 중 개입하고 비공개 DM이 회의록에 섞이지 않는다 |
| P07 | [위임](AGENT_ENGINE.md) | 대화와 업무에서 같은 하위 실행을 중단·재개한다 |
| P08 | [능동 보고](AGENT_ENGINE.md) | 중복 사건과 부재 중인 리더를 처리하고 수신권을 재검사한다 |
| P09 | [스킬](STUDIO.md) | 구독 철회·버전 고정·재귀 호출·장착 한도를 시험한다 |
| P10 | [지식](KNOWLEDGE_MEMORY.md) | 출처 접근 회수 후 검색·인용·캐시에서 제외한다 |
| P11 | [기억](KNOWLEDGE_MEMORY.md) | 같은 역할을 다른 프로젝트에 배치해 기억 누출을 검사한다 |
| P12 | [My Tasks](WORKSPACE.md) | 네 보기에서 동일 이슈의 여러 관계를 한 번만 센다 |
| P13 | [개인 업무](WORKSPACE.md) | 접근 철회가 진행 중인 분석과 집계에 반영되고 전환은 한 번만 일어난다 |
| P14 | [요청과 판정](FUNCTIONAL_SPEC.md) | [A01–A37](ACCEPTANCE.md)과 철회·정정·재판정을 재현한다 |
| P15 | [Insights와 Coach](WORKSPACE.md) | 동의 전·철회 후 분석을 차단하고 비교 기간과 표본을 재현한다 |
| P16 | [실행 제한](AGENT_ENGINE.md) | 하위 작업까지 중지하고 재개 시 일괄 재발송을 막는다 |
| P17 | [비용](DATA_MODEL.md) | 병렬 예약으로 잔액을 넘지 않고 미확정 비용을 보류한다 |
| P18 | [Guardian](AGENT_ENGINE.md) | 명백한 거부와 정상 처리의 Guardian 호출은 0건이다 |
| P19 | [공통 분석](ARCHITECTURE.md) | 결정 규칙으로 처리할 이슈 1,000건·5개 역할에서 모델 호출 0건을 확인한다 |

## 공통 계약

[아키텍처](ARCHITECTURE.md) → [데이터 모델](DATA_MODEL.md) → [Resolver와 이벤트](API_SPEC.md) 순서로 구현 경계를 확인한다. 모든 화면은 [디자인 시스템](DESIGN_SYSTEM.md), [화면 흐름](WIREFRAMES.md), [검수 기준](UI_GUIDE.md)을 함께 적용한다. 과거 R 번호와 v0.2 HTML은 P14 회귀 자료로 유지한다.

## 통합 예시

담당자가 My Tasks에서 PAY-42를 선택해 개인 PM에게 릴리스 검토를 맡긴다. PM은 해당 팀 QA에게만 테스트 근거를 요청한다. QA가 실패 결과를 제출하면 결과 제출은 이행, 품질 판정은 실패, 배포 승인은 미확인으로 남는다. PM은 근거와 다음 담당자를 스레드에 보고한다. 이 대화는 공용 판정에 쓰지 않는다. 이후 Jira에 공개된 승인 댓글을 공용 팀이 별도로 확인하면 Completion Check, Waiting On, Agent Activity가 같은 판정 버전을 표시한다. 사용자가 접근권을 잃으면 개인 보고와 공용 화면 양쪽에서 관련 인용과 집계를 제거한다.
