# Docket 3인 개발 분담표

[공식 명세](SPEC.md) · [작업별 인수 기준](DELIVERY.md) · [활성 단계](../phases/index.json)

## 이번 라운드 · 병합 후 제품 완성 판정

목표는 이번 라운드에서 P01–P19 구현과 결함 수정을 끝내고, 병합한 후보가 종합 시험에 합격하면 추가 제품 개발 없이 제출 준비로 넘기는 것이다. 아래 과거 라운드의 시작 커밋과 지시문은 이 라운드에 적용하지 않는다.

기준은 codex/access-integration의 603b842 이후 이 계획을 포함한 동일 커밋이다. 세 트랙은 시작 SHA를 기록하고 자기 단계만 수정한다. [최신 실측](handoff/live-access-codex.md)과 [기능별 미결 사항](handoff/site-integration.md)을 각 단계의 인수 기준과 대조한다. 기존 통과 항목은 재사용하고 연결이 빠진 경우 실패 테스트부터 작성한다.

| 담당 | 병합 전에 끝낼 제품 작업 | 인계 시 입증할 결과 |
|---|---|---|
| A · 01, 05 | P06–P08 대화·위임·회의·개인 보고함·프로젝트 방을 실제 업무와 연결한다. P16·P17·P19의 공통 실행, 중지, 예약·정산, 큐 복구와 권한별 재사용을 모든 경로에 적용한다. | 최초 한도 유지, 보고 수신권 회수와 재시도, 중지 후 늦은 응답 차단, 병렬 예약 1건 성공, 이중 정산 0건. 동일 권한 5역할·규칙 이슈 1,000건에서 모델 호출 0회, 변경 1건만 재처리 |
| B · 02, 04 | P05·P12–P14 승인·개인 업무·전환·공용 분석과 P18 Guardian을 연결한다. 공개 댓글이 제한으로 바뀔 때 참여자와 판본 조건을 분리해 확인한다. | 열린 탭·과거 링크·승인 목록·활동·건수에서 철회 반영, AI 차단 자료 제거, 게시 직전 재검사, 응답 유실 후 중복 쓰기 0건. Off/Observe 비교에서 정상·명백한 위반 호출 0회, 모호한 사건 버전당 최대 1회 |
| C · 03, 06 | P01–P04 팀·Studio·리더 변경, P09–P11 스킬·원격 지식·기억, P15 분석·코칭과 Overview를 연결한다. P03의 기존 편집·복원·재배치 흐름을 활용한다. | 프로젝트 재배치 시 이전 자료 격리, 리더 변경 후 자동 실행 0건, 구독·출처·기억·동의 철회 반영, 13종 명령과 상세 링크 일치 |

A가 공통 셸·계약·배포·병합을 담당한다. B가 승인·근거·실행자 재검사 계약을, C가 팀·리더 변경과 철회 이벤트를 제공한다. A는 실제 수신·위임 경로에서 두 계약을 확인한다. 각 트랙은 npm run check 통과 후 커밋과 시험 결과, 미실측 항목을 인계한다. 같은 단계에 두 작업자가 동시에 진입하지 않는다.

### 병합 후 종합 시험과 종료 조건

1. A가 세 트랙을 통합한다. 후보 SHA·Forge 버전·권한·설정을 기록하고 npm run check와 npm run test:integration을 실행한다. 공통 업무 하나를 Studio 구성 → 배치 → 분석 → 위임 → 승인 → 보고 → 접근 회수까지 추적한다.
2. B가 두 독립 시험 설치에서 M01–M10·T01–T08을 읽기 전용으로 확인한다. 기존 보류 11건을 포함해 [180건 QA](qa/README.md)의 결과를 갱신한다. 관리자·일반 사용자·권한 회수 계정을 구분한다. 읽기 전용 통과 후 별도 승인 범위에서 쓰기·Guardian·실제 비용을 확인하고 시험 변경을 복원한다.
3. 07-release는 C가 Jira 네 화면과 역할별 UI 검수를 끝낸 후 A가 P01–P19·A01–A37 전체 회귀를 수행한다. [PRD 5절](PRD.md)의 합격 기준과 정상·거부·실패 복구를 확인한다. T09는 이번 출품에서 미실시로 기록한다.
4. A는 [출시 점검표](submission/RELEASE_CHECKLIST.md)와 함께 후보별 QA 결과를 docs/qa/results/ 아래에 남긴다. 항목마다 환경·역할·예상값·실제값·증빙·복원 결과를 기록한다. 필수 실패·차단·미실측, 무단 노출·실행·중복 쓰기·근거 없는 승인이 모두 0건이어야 합격이다.
5. 결함은 담당 트랙이 이번 라운드에서 수정한다. 다시 병합하고 변경된 최종 후보에서 종합 시험을 반복한다. 이전 빌드의 통과 기록으로 대체하지 않는다. 합격 시 제품을 고정한다. 영상, 심사자 링크, 제출 문서 마감과 외부 제출은 후속 단계다.

## 4차 분담 · 실환경 검증과 앱 기본 모델

3차 원격 기준은 `codex/round-3-integration`의 `62cd5fba6ab0d6345d76badceedc311174d7575a`이다. 이 커밋 위에 앱 모델 정책과 지시문을 한 번 반영한 공통 커밋에서 세 트랙을 시작한다. [통합 기록](handoff/round-3-integration.md)과 [74개 항목별 검증 범위](handoff/round-3-coverage.md)를 이전 개별 트랙 인계보다 우선한다. 세션별로 아래 지시문의 영어 블록을 사용한다.

| 트랙 | 담당 | 합류 전 인계 |
|---|---|---|
| [A 지시문](handoff/round-4-a.md) | 01·05, Forge, 서버 모델 연결, 실행·예산, 공통 계약·셸·리졸버·배포·통합 | B와 C가 확인할 동일 빌드, 권한·정산·채널 계약 |
| [B 지시문](handoff/round-4-b.md) | 02·04, Jira 분석·승인·쓰기 전 검증, Guardian | 두 사이트별 읽기 전용 시험표와 피드·권한 변경 결과 |
| [C 지시문](handoff/round-4-c.md) | 03·06, Studio·학습·개인 화면, 07 UI 검수·제출 자료 | 권한 회수·복구·인용 검증과 화면별 증거, 영문 초안 |

### Docket 모델 정책

- 4차 연결 대상은 운영자 소유 키를 쓰는 [Anthropic Claude API](https://platform.claude.com/docs/en/api/overview)다. 개발 환경의 앱 단위 키는 Forge의 [암호화 변수](https://developer.atlassian.com/platform/forge/cli-reference/variables-set/) `ANTHROPIC_API_KEY`로만 공급한다. 키를 코드·채팅·UI·로그·Git에 넣지 않는다. 한 환경의 여러 설치가 같은 키를 쓸 수 있으므로 설치별 허가와 비용 한도를 반드시 분리한다.
- 현재 배포된 2.3.0은 Forge 제공 Claude 경로다. 키 저장만으로 직접 연결되지는 않는다. A가 백엔드 어댑터와 외부 통신 허용 대상을 검증하고 [Runs on Atlassian 자격](https://developer.atlassian.com/platform/forge/runs-on-atlassian/) 변경을 기록한다. 직접 연결 실패 시 Forge 과금 모델로 자동 전환하지 않는다. Messenger와 Release Review에 모델 ID, 가격, 만료, 사용자·프로젝트·설치, 예산을 명시한다. 승인 전에는 합성 자료와 모의 제공자로 검증한다.

### 합류 순서

1. 각 트랙은 별도 워크트리에서 독립 검증 후 로컬 커밋과 인계를 남긴다. A가 별도 병합 승인 후 통합한다. 3차 시험 사이트는 QA KAN과 Dev DD이며 두 사이트 모두 같은 Forge development 환경이다. 추가 계정 검증은 사용자 요청으로 보류한다.
2. 동일한 읽기 전용 빌드에서 B와 A가 M01–M10·T01–T08을 검증한다. 실제 계정이나 승인된 모델이 필요한 항목은 미검증으로 남긴다. 다른 작업은 계속한다.
3. 읽기 전용 관문 통과 및 별도 승인 후 Guardian·쓰기 검증, C의 UI 검수, A의 P01–P19·A01–A37 회귀, C의 제출 준비 순서로 진행한다. T09는 제외한다. 원격 푸시와 외부 제출은 별도 지시를 기다린다.

## 3차 분담 · 2차 통합과 UI 검증 이후

세 트랙은 `codex/round-2-integration`의 동일한 검증 커밋에서 분기한다. 각 작업 지시문의 영어 블록을 해당 워크트리 세션에 전달한다. [2차 통합 인계](handoff/round-2-integration.md)는 UI 개편 전 검증 기록이다.

| 트랙 | 소유 범위 | 우선 인계 |
|---|---|---|
| [A 지시문](handoff/round-3-a.md) | 01·05, 공통 계약, Forge, 모델 실행, 최종 회귀 | B에 실행·정산·권한 포트와 설치 정보, C에 배치·채널·도구 실행 계약 |
| [B 지시문](handoff/round-3-b.md) | 02·04, Jira 분석, 승인·쓰기, Guardian | A에 읽기 전용 시험 증거와 라우팅 요청, C에 권한이 확인된 업무·근거 피드 |
| [C 지시문](handoff/round-3-c.md) | 03·06, Studio·학습, UI 검수, 출품 준비 | A에 배치·철회 버전과 화면 계약, B에 PM·QA 프리셋 검증 결과 |

A만 공용 셸과 진입점, manifest, 패키지, 최상위 단계 상태를 변경한다. B·C는 공통 변경 요청을 인계에 기록한다. 병합과 푸시는 별도 지시에 따른다. 다른 트랙의 선행 작업을 기다릴 때는 모의 시험과 독립 작업을 계속한다.

합류 순서는 두 환경에서 B의 읽기 전용 M01–M10·T01–T08 → 통과 후 승인된 범위의 Guardian·쓰기 검증 → C의 통합 UI 검수 → A의 동일 빌드 P01–P19·A01–A37 회귀 → C의 제출 준비다. T09는 이번 출품에서 제외한다.

## 2차 분담 · 통합본 114eb10 이후

세 브랜치는 이 분담표가 반영된 같은 커밋에서 시작한다. 현재 실행 계획은 40개 세부 작업으로 구성한다. 완료 기록에도 모의 검증이 포함되고 대기 항목에도 구현된 모듈이 있다. 기존 테스트와 아래 인계 기록을 먼저 대조하고 미연결 부분부터 진행한다. 담당 단계는 각 index.json의 track을 유지한다.

| 담당과 브랜치 | 바로 시작할 작업 | 선행 결과를 받은 뒤 |
|---|---|---|
| [A · Codex](handoff/track-a.md) · `codex/round-2-a` · 01, 05 | Forge 설치·네 진입점, SQL 동시성과 저장 한도, 백그라운드 권한 회수, 실행 예산·중지·정산을 검증한다. B에 모델·실행 포트와 관리 제어를, C에 채널 등록 계약을 넘긴다. | B의 업무·승인과 C의 배치·동의를 받아 Messenger 명령, 예약 전달, 위임, 회의, 능동 보고를 연결한다. 권한 회수·중복 전달·늦은 응답을 재시험한다. |
| [B · Jira와 개인 업무](handoff/track-b-integration.md) · `codex/round-2-b` · 02, 04 | 프로젝트 설정·이벤트 분석과 Release Review Team의 이슈 지정 검토를 연결한다. 가짜 Jira로 PM → QA → PM과 권한 철회를 검증하고 A에 화면·리졸버를 넘긴다. | A와 읽기 전용 첫 통합을 통과한 뒤 Guardian·Safety Center, My Tasks·승인함, Jira 쓰기·전환 순으로 연결한다. 제안자·한도·정지 범위와 최신 권한·초안·사용자 확인·중복 방지를 검증하고 C에 개인 업무 피드를 넘긴다. |
| [C · Studio와 학습](handoff/track-c-handoff.md) · `codex/round-2-c` · 03, 06 | 기존 Studio 화면을 재사용해 배치·리더십·동의·철회를 영속화하고 Playground와 PM·QA 호환을 확인한다. A에 검증된 전체 채널 목록과 버전을 넘긴다. | A의 실행·대화·보고와 B의 업무 피드를 받아 스킬 실행, Knowledge·Memory, 분석·Coach, Overview 순으로 미리보기를 실제 데이터에 연결한다. 개인·공용 격리와 접근 회수 후 파생 건수 삭제를 검증한다. |

### 합류 조건

1. A만 공통 계약·manifest·패키지·루트 리졸버·공용 셸과 최상위 단계 상태를 통합한다. B와 C는 기능 모듈과 테스트를 각각 인계한다. 같은 단계는 한 사람만 실행한다. 각 인계에 커밋, `npm run check`, 모의·실환경 구분, 남은 차단 사유를 기록한다.
2. A가 P16·P17·P19를 연결하기 전에는 가짜 모델로 시험한다. B가 Guardian을 끈 읽기 전용 빌드로 두 환경에서 M01–M10과 T01–T08을 확인한다. 실사이트가 없으면 02/4를 blocked로 유지한다. 독립 테스트는 계속하고 Guardian 비교와 실제 쓰기 활성화는 보류한다.
3. 01–05 통합 후 C가 06 Overview를 확인한다. 07은 한 통합 브랜치에서 C 화면 검수(T09 생략) → A 전체 회귀(P01–P19, A01–A37) → C 영문 문서·영상·제출 준비 순으로 넘긴다. 외부 제출은 별도 승인 대상이다.

## 1차 분담과 전체 작업 참조

아래 개수는 최초 배정량이다. 이번 착수 순서는 위 2차 분담을 따른다.

| 시점 | A · 플랫폼과 협업 | B · Jira와 개인 업무 | C · Studio와 학습 |
|---|---|---|---|
| 동시 착수 | 01 Forge 진입점과 공통 계약 | 02 합성 댓글로 요청 판정 테스트 | 03 직무·팀·스킬 카탈로그와 이름 검증 |
| 첫 통합 준비 | 저장·접근·실행 엔진을 B와 C에 인계 | PM·QA와 프로젝트 판정 연결, T01–T08 주관 | 배치·리더십·Playground, PM·QA 프리셋 호환 확인 |
| 기능 확장 | 05 메신저·위임·회의·보고 | 02 Guardian 검증 후 04 업무·승인·Jira 실행 | 06 스킬·지식·기억·코칭 |
| 합류 | 실행 경로·예산 검증 | 업무 데이터·승인·권한 회수 확인 | Overview 실제 연결 후 UI 검수 |

## Track A · Codex · 14개

01과 05를 맡고 07의 전체 회귀와 공통 브랜치 통합을 담당한다. 첫 인계에서 src/contracts.ts의 공통 ID·권한·실행·오류 계약, 가짜 Jira와 모델 인터페이스를 먼저 공유한다. 전체 엔진 완료까지 다른 두 트랙이 기다리지 않도록 계약 변경을 작은 커밋으로 전달한다.

| Phase / Step | 작업 | 담당 범위 |
|---|---|---|
| 01 / 0 | [forge-surfaces](../phases/01-foundation/step0.md) | manifest.yml과 React·Vite Custom UI에서 Global Page, Project Page, Project Settings Page, Issue Panel의 네 진입점을 연결한다 |
| 01 / 1 | [design-foundation](../phases/01-foundation/step1.md) | ADS 토큰·아이콘·Jira 테마·AI 배지와 공통 목록, 상태, 상세 패널, 확인창, 오류·빈 상태를 구성한다 |
| 01 / 2 | [storage-contracts](../phases/01-foundation/step2.md) | Forge SQL의 설치·소유자·프로젝트 키, 버전 조건부 변경과 멱등 키, KVS 표시 설정, 파일 참조를 정의한다 |
| 01 / 3 | [access-boundaries](../phases/01-foundation/step3.md) | Bridge Resolver의 입력·출력 스키마와 오류 계약을 적용한다 |
| 01 / 4 | [jira-evidence](../phases/01-foundation/step4.md) | Jira REST v3에서 설명·댓글·변경분의 작성자·시각·공개 범위·버전·원문 위치를 수집한다 |
| 01 / 5 | [safety-engine](../phases/01-foundation/step5.md) | 큐 등록·실행·확정 전에 권한·기한·승인·중지 세대와 최초 업무 경로를 검사한다 |
| 01 / 6 | [usage-budget](../phases/01-foundation/step6.md) | 설치부터 최초 업무 및 Guardian까지 호출 횟수와 금액을 함께 예약한다 |
| 01 / 7 | [shared-analysis](../phases/01-foundation/step7.md) | 영역·유효 권한·원문 버전별 공통 사실과 직무·지침·규칙·모델별 추론 캐시를 분리한다 |
| 01 / 8 | [run-engine](../phases/01-foundation/step8.md) | TypeScript 상태 기계와 Async Events 소비자를 연결한다 |
| 05 / 0 | [messenger](../phases/05-collaboration/step0.md) | 배치 DM·팀 상설방·주제 스레드·프로젝트 공용방에 그룹·리더·전체 멘션, 첨부·인용·답글·고정·검색·선택 전달·예약, 명령 13종의 라우팅을 연결한다 |
| 05 / 1 | [delegation](../phases/05-collaboration/step1.md) | 대화·My Tasks에서 지원·부분·전체·모니터링 요청을 생성한다 |
| 05 / 2 | [meetings](../phases/05-collaboration/step2.md) | 9개 안건 유형과 독립·구조화·진행자 주도 방식을 제공한다 |
| 05 / 3 | [proactive-reports](../phases/05-collaboration/step3.md) | Critical·High·Normal·Low·Info별 즉시·리더·묶음·일별·기록 경로와 조건별 관심 이슈, 보류·상위 보고·재알림·백업을 구현한다. |
| 07 / 1 | [full-regression](../phases/07-release/step1.md) | P01–P19별 정상·거절·실패 복구와 A01–A37을 시험한다 |

## Track B · 작업자 2 · 13개

02와 04를 맡는다. 첫 작업은 A01–A05의 공개 댓글과 철회를 이용한 순수 판정 테스트다. A의 접근·공통 사실·실행 엔진을 병합한 뒤 실제 분석에 연결한다. C에 전달할 PM·QA 프리셋은 첫 통합용으로 독립 유지한다.

| Phase / Step | 작업 | 담당 범위 |
|---|---|---|
| 02 / 0 | [request-engine](../phases/02-review/step0.md) | 승인·전달·답변·조치·약속·검토와 Single/Any/All/Role/Unknown을 대조한다 |
| 02 / 1 | [project-runtime](../phases/02-review/step1.md) | 전수 탐색과 이벤트·예약 대조를 같은 처리 경로에 연결한다 |
| 02 / 2 | [project-surfaces](../phases/02-review/step2.md) | Waiting On, Completion Check, Agent Activity, Agent Settings를 연결한다 |
| 02 / 3 | [release-team](../phases/02-review/step3.md) | 기존 실행 엔진 위에 개인 Release Review Team, 팀방, 이름·보고 방식 저장, PM → QA → PM 검토와 원문 이동을 연결한다 |
| 02 / 4 | [first-integration](../phases/02-review/step4.md) | M01–M10 읽기 전용 빌드를 고정한다 |
| 02 / 5 | [guardian](../phases/02-review/step5.md) | 첫 통합 입력에 Off, Observe, Alert, Intervene, Protect를 비교한다 |
| 02 / 6 | [safety-center](../phases/02-review/step6.md) | 사건 경로, 업무·에이전트·팀·관리 영역 정지와 재개, 기존·신규 팀 정책, 일·주·월별 호출·토큰·시간·동시성·단가·예약·추정·청구·예측을 표시한다. |
| 04 / 0 | [private-tasks](../phases/04-workspace/step0.md) | 개인 업무 CRUD와 반복 회차·수동 기록·타이머·알림을 구현한다 |
| 04 / 1 | [my-work](../phases/04-workspace/step1.md) | Quick add, List·Board·Calendar·Timeline, Smart List와 마지막 보기를 제공한다 |
| 04 / 2 | [action-policy](../phases/04-workspace/step2.md) | 직무별 5종 프리셋과 WHEN/WHO/WHERE/IF/THEN 규칙, 자동화 미리보기, 지침 충돌 4모드와 예외 범위·만료를 구현한다. |
| 04 / 3 | [approval-inbox](../phases/04-workspace/step3.md) | Approval Inbox·업무·대화가 공유할 요청과 전후 차이, 단일·전원·누구나 한 명·순차 승인, 반려·수정·취소·만료를 구현한다. |
| 04 / 4 | [jira-actions](../phases/04-workspace/step4.md) | 댓글·생성·담당자·우선순위·기한·상태 변경 어댑터에 asUser, 최신 원문·권한·승인·확인·초안 해시, 중지·변경량 한도, 단일 선점을 적용한다. |
| 04 / 5 | [jira-conversion](../phases/04-workspace/step5.md) | 사용자 직접 시작 → 프로젝트·유형 → 필수 필드 매핑 → 공개 범위·원본 차이 → 확인 → 기존 생성 어댑터 → 양쪽 연결을 구현한다. |

## Track C · 작업자 3 · 13개

03과 06을 맡고 07의 UI 검수 및 제출 준비를 담당한다. 첫 작업은 템플릿 9종과 스킬 57종, 중복 이름·정원 경계 테스트다. A의 저장·권한 계층이 준비되면 실제 배치에 연결한다. B의 첫 통합은 Studio 완성에 의존하지 않는다.

| Phase / Step | 작업 | 담당 범위 |
|---|---|---|
| 03 / 0 | [agent-team-library](../phases/03-studio/step0.md) | 기본 직무 11종과 Custom, 팀 템플릿 9종, 기본 스킬 57종의 정의와 직무별 장착을 등록한다 |
| 03 / 1 | [deployments](../phases/03-studio/step1.md) | 개인 팀은 연결 프로젝트 0개부터 허용한다 |
| 03 / 2 | [leadership](../phases/03-studio/step2.md) | 사용자·AI·무리더, Manager 기본과 리더 5종 프리셋, Advisor·Reviewer, A–D 자율성 및 수명주기와 실행 상태를 구현한다 |
| 03 / 3 | [playground](../phases/03-studio/step3.md) | Agent / Team Builder에서 템플릿·자연어·빈 양식·복제를 Quick과 Advanced로 연결한다 |
| 06 / 0 | [skills](../phases/06-learning/step0.md) | Instruction·Action·Workflow를 Simple·Advanced에서 제작한다 |
| 06 / 1 | [skill-runtime](../phases/06-learning/step1.md) | 단독·팀·에이전트 실행과 명시 지정 → 워크플로 → 팀 규칙 → 에이전트 선택을 적용한다 |
| 06 / 2 | [knowledge](../phases/06-learning/step2.md) | 지침과 Library에서 Jira·Confluence·PDF·DOCX·Markdown·TXT·Excel·CSV·직접 작성·승인 결정을 연결한다 |
| 06 / 3 | [memory](../phases/06-learning/step3.md) | Working·Conversation·Long-term을 분리한다 |
| 06 / 4 | [work-insights](../phases/06-learning/step4.md) | 동의한 업무만 최근 30일과 직전 기간으로 비교한다 |
| 06 / 5 | [work-coach](../phases/06-learning/step5.md) | 기본 또는 선택 에이전트와 5개 모드, 목표·기준값·확인일·거절·보류, 일간·주간·월간 개인 Messenger 보고와 PDF·Markdown·CSV 선택 내보내기를 구현한다. |
| 06 / 6 | [workspace-overview](../phases/06-learning/step6.md) | 개인 Overview의 My Day·팀 상태·대기·승인·위험 위젯과 공용 팀의 분석 범위·Risks·Reports·Activity를 분리한다 |
| 07 / 0 | [ui-verification](../phases/07-release/step0.md) | 실사이트와 Playwright에서 네 진입점 및 읽기 전용 대체 경로, 테마·밀도·영문 UI·원문 보존, 키보드·스크린 리더·모션 감소·차트 표·로딩·오류·결과 불명을 점검한다. |
| 07 / 2 | [submission](../phases/07-release/step2.md) | 검증 빌드와 설치 링크·App ID·권한별 영문 안내·실제 예제·오류 복구·프로젝트 문서 영문화·AI 도구와 기존 자산 공개·새 기여·영상·제출 폼을 대조한다. |

## 병합과 인계 순서

1. 세 작업자는 이 분담표가 포함된 동일 커밋에서 별도 체크아웃과 codex/ 브랜치로 시작한다. 공통 원본인 manifest.yml, package.json, 잠금 파일, src/contracts.ts, 공용 UI와 루트 라우팅은 A가 통합한다. B와 C는 기능별 모듈·테스트를 소유하고 필요한 공통 변경을 A에게 전달한다. 각자 맡은 phase의 상태만 갱신한다. phases/index.json을 병합할 때 다른 트랙의 완료 기록을 보존한다.
2. 준비 단계에서는 모의 입력으로 독립 구현한다. 연결 전 선행 작업의 브랜치·커밋·실제 파일·검증 결과를 확인한다. 모의 테스트만 통과한 작업은 실연동 완료로 표시하지 않는다. A가 접근·실행·예산 검증을 마치기 전 모델 호출을 시작하지 않는다.
3. B가 02의 release-team과 C가 03의 deployments를 인계하면 A가 05 메신저를 연결한다. B의 approval-inbox와 my-work, C의 leadership을 받아 승인·위임까지 검증한다. B의 04는 A의 접근 계약과 B의 첫 통합 결과를 사용하고, C의 팀 선택은 배치 계약이 준비되면 연결한다.
4. C는 03 완료 후 06의 제작기를 먼저 개발한다. A의 messenger로 Save as skill을, B의 private-tasks와 my-work로 기억·분석을, A의 proactive-reports로 코칭을 연결한다. 01–05의 검증된 변경을 병합한 뒤 06 마지막 Overview를 확인한다.
5. 07은 같은 통합 브랜치에서 한 번에 한 사람만 진행한다. C의 UI 검수 → A의 전체 회귀 → C의 제출 준비 순으로 커밋을 넘긴다. 외부 제출은 별도 승인 대상이다.

## 실행기 사용 주의

scripts/execute.py는 track을 읽어 담당자를 선택하지 않는다. 지정 phase의 남은 모든 작업을 실행한다. 01–06은 한 담당자가 해당 phase의 의존성을 확보한 경우에만 일괄 실행한다. 모의 구현을 먼저 하거나 07을 인계할 때는 해당 step만 직접 진행한다. 같은 phase 또는 같은 체크아웃에서 두 작업자가 동시에 구현하지 않는다.

인계 시 담당자와 phase/step, 브랜치와 커밋, 변경된 계약, npm run check 결과, 실사이트 확인 여부, 남은 의존성을 남긴다. 통합 후 A가 변경된 경로를 다시 검사한다.
