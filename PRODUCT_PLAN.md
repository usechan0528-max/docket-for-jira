# Docket for Jira · 제품 및 개발 기획안 v0.2

> v0.2 참고 자료다. 현재 범위와 순서는 [전체 제품 PRD](docs/PRD.md)와 [해커톤 MVP PRD](docs/MVP_PRD.md)를 따른다.

**The ticket is done. The approval is still missing.**

## 1. 제품

팀이 한 프로젝트에서 공유하는 에이전트다. 관리자가 연결하면 전체 이슈를 자동 분석하고 프로젝트 지침에 따라 요청별 근거를 추적한다. 사용자별 열람 범위는 Jira 권한을 따른다.

[v0.2 PRD](docs/PRD_v0.2.md)는 범위와 성공 기준, [운영 명세](docs/TEAM_AGENT.md)는 설정·권한·자동 처리, [기능 명세](docs/FUNCTIONAL_SPEC.md)는 화면과 판정 규칙, [인수 시나리오](docs/ACCEPTANCE.md)는 검증 기준을 정의한다.

## 2. 팀이 사용하는 화면

| 화면 | 질문 | 결과 |
|---|---|---|
| Completion Check | 닫힌 티켓에 남은 조건이 있는가 | 이행 수, 대기·검토, 근거 |
| Waiting On | 누구에게 무엇을 받아야 하는가 | 하나의 요청을 역할별로 조회 |
| Agent Settings | 우리 팀에서 무엇을 완료로 보는가 | 자동 분석 제어와 지침 버전 관리 |
| Agent Activity | 아까 보이던 요청이 왜 사라졌는가 | 변경 당시와 현재 상태, 근거, 정정 경로 |

## 3. 기존 Docket에서 가져올 것

기준은 로컬 AGENT 저장소 a13c8ec와 12월 17일 확인한 docket-backend/staging이다. 아래 링크는 같은 PC에서 원본을 확인하기 위한 상대 경로다. **직접 이식**은 함수나 검증 코드 단위, **수정 이식**은 기존 동작을 테스트로 고정한 뒤 Jira용으로 변경, **설계 참고**는 기존 실행 환경을 가져오지 않는다는 뜻이다.

| 기존 자산과 근거 | 분류 | 가져올 내용 | Jira에서 달라질 부분 |
|---|---|---|---|
| [요청 도메인](../AGENT/packages/shared/src/modules/requests/domain.ts) | 직접 이식 | isReminderTarget의 미확정 기한 제외 규칙 | 기존 Request 형태로 변환한 뒤 호출. 화면 정렬에만 사용 |
| [검토 스키마](../AGENT/packages/shared/src/modules/requests/schemas.ts) | 수정 이식 | 중복 없는 선택 ID, 버전, pending/applied/dismissed, 엄격한 입력 검사 | 공용 앱 의존성 분리. 미지정 응답자와 이행 판단 후보 추가 |
| [분석 엔진](../AGENT/server/staging-analysis.mjs) · [테스트](../AGENT/server/staging-analysis.test.mjs) | 수정 이식 | 원문 ID 검증, 애매한 답변의 후보화, 중복 처리 방지와 기한 충돌 사례 | 메일함 소유자 추론과 D1 쿼리 제거. link가 done을 쓰는 동작을 분리 |
| [요청·회신 명세](../AGENT/docs/request-reply-spec.md) · [검토 화면](../AGENT/apps/desktop/src/renderer/modules/requests/Review.tsx) | 설계 참고 | 하나의 회신에 여러 요청 선택, 수동 판단 보존 | 답변 연결과 이행 확인을 별도 조작으로 제공 |
| [Jira 수집](../docket-backend/staging/jira-sync.mjs) · [테스트](../docket-backend/staging/jira-sync.test.mjs) | 수정 이식 | richText의 본문 변환, 페이지 순회, 수정·삭제 검증 사례 | 멘션 accountId와 근거 위치 보존. 백그라운드 공유 입력 선별과 조회자별 열람권 검사 분리 |
| [요청 조회](../docket-backend/staging/message-requests.mjs) | 설계 참고 | 방향·프로젝트·상태 필터와 원문 연결 | 개인 inbox 방향을 고정 저장하지 않고 조회자 기준으로 계산 |
| [Jira 발송](../docket-backend/staging/jira-drafts.mjs) · [테스트](../docket-backend/staging/jira-drafts.test.mjs) | 수정 이식 | 승인한 본문 고정, 동시 클릭 방지, 결과 불명 시 재조회 시나리오 | Forge 권한과 저장소에 맞춰 게시 및 잠금 재구현 |

기존 분석 테스트 14건, Jira 수집·발송 및 요청 관리 테스트 18건이 로컬에서 통과했다. 기존 동작을 확인한 결과이며 아래 신규 기능의 검증은 남아 있다. 특히 기존 명세의 “확인했습니다” 처리와 기존 코드의 회신 연결 시 완료 처리를 그대로 채택하면 승인 요청을 놓칠 수 있다.

## 4. 개발 순서

[단계 인덱스](phases/index.json)를 순서대로 진행한다. 모두 계획 상태이며 각 단계는 이전 결과가 포함된 브랜치에서 시작한다.

1. **01-domain** — 공통 요청·판정, 역할별 조회와 지침 적용 규칙.
2. **02-forge** — 앱 구성, 권한, 공유 저장·활동 기록, 자동 수집, 분석과 지침 배포.
3. **03-experience** — 설정, 이슈 패널, 팀 대시보드, 후속 초안과 조건부 게시.
4. **04-activity** — 활동 조회와 변경 상세·신고·정정 화면.
5. **05-release** — 통합 회귀, 실제 설치·다중 계정 검증, 영문 제출물.

Rovo 조회는 선택 확장이다. 시간이 부족하면 선택 확장과 직접 게시를 먼저 줄인다. 제한 댓글 분리와 전체 탐색, 팀 지침, 공동 판정, 활동 내역은 유지한다.

### 단계별 검증 지도

첫째 열은 하네스 작업이다. 각 링크에서 해당 작업의 선행 조건과 검증 방법을 확인한다.

| 작업 | 담당 인수 사례 |
|---|---|
| [01-domain / fulfillment](phases/01-domain/step0.md) | A01, A02, A03, A05, A11, A13, A14 |
| [01-domain / waiting-on](phases/01-domain/step1.md) | A04, A05, A15, A18, A26 |
| [01-domain / policy-rules](phases/01-domain/step2.md) | A12, A32, A34, A35, A37 |
| [02-forge / app-shell](phases/02-forge/step0.md) | A07, A12 |
| [02-forge / jira-reader](phases/02-forge/step1.md) | A07, A08, A16, A30, A36 |
| [02-forge / shared-store](phases/02-forge/step2.md) | A06, A18, A19, A21, A22, A23, A26 |
| [02-forge / analysis](phases/02-forge/step3.md) | A01, A03, A08, A12, A19, A32, A36 |
| [02-forge / project-automation](phases/02-forge/step4.md) | A27, A28, A29, A30, A31, A36, A37 |
| [02-forge / policy-lifecycle](phases/02-forge/step5.md) | A31, A32, A33, A34, A35, A37 |
| [03-experience / completion-check](phases/03-experience/step0.md) | A01, A03, A06, A07, A08, A11, A23, A35 |
| [03-experience / project-page](phases/03-experience/step1.md) | A04, A05, A07, A15, A18, A19, A26, A27, A29, A36 |
| [03-experience / agent-settings](phases/03-experience/step2.md) | A29, A31, A32, A33, A34, A35, A37 |
| [03-experience / delivery](phases/03-experience/step3.md) | A09, A10, A12, A16, A17, A20 |
| [04-activity / activity-history](phases/04-activity/step0.md) | A21, A22, A24, A25, A30, A33 |
| [04-activity / activity-view](phases/04-activity/step1.md) | A21, A22, A23, A24, A25, A26 |
| [05-release / team-regression](phases/05-release/step0.md) | A01–A38 |
| [05-release / site-validation](phases/05-release/step1.md) | A07, A24, A26, A27, A28, A29, A30, A31, A33, A36, A37 |
| [05-release / submission-kit](phases/05-release/step2.md) | A01, A04, A21, A26, A33 |

## 5. 출시 검증

합성 시나리오를 먼저 검증하고 별도 테스트 사이트에서 관리자·검토자·일반 사용자 간 결과와 가시성을 대조한다. 25건 이상으로 초기 처리 중 새 댓글, 권한 회수, 중단과 재개를 시험한다. [아키텍처](docs/ARCHITECTURE.md)의 미검증 가정을 확인하고 자동 처리 지연과 모델 호출 수를 기록한다.

## 6. 심사 데모와 제출물

| 구간 | 시연 |
|---|---|
| 0:00–0:40 | 프로젝트 활성화, 자동 분석 범위와 팀 지침 미리보기·배포 |
| 0:40–1:30 | Done인 PAY-142에서 세 요청 중 하나가 대기인 이유 확인 |
| 1:30–2:20 | Mina의 Waiting on others와 Jin의 Waiting on me에서 같은 요청 확인 |
| 2:20–3:20 | Jin의 공개 승인 댓글 이후 수동 점검 없이 3/3과 대기 수 감소 확인 |
| 3:20–4:20 | Agent Activity에서 승인과 철회, 적용된 지침 및 검토자 정정 흐름 시연 |

제출 직전에 프로젝트 Markdown을 영문화하고 영문 설치 가이드, 합성 예제, 설치 링크, 5분 미만 공개 YouTube 영상과 기술 설명을 준비한다. 2026년 12월 22일 22시 KST 제출 목표, 마감은 12월 23일 05시 KST다. 외부 게시와 제출은 별도 승인 후 진행한다.

[대회 안내](https://codegeist2026.devpost.com/) · [제출 규정](https://codegeist2026.devpost.com/rules)
