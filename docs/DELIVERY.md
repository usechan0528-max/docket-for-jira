# Codegeist 2026 · 전체 제품 실행 계획

2026-12-18 · [전체 PRD](PRD.md) P01–P15 → [활성 하네스](../phases/index.json) → [제출 대조표](CODEGEIST.md)

**목표는 대회 기간에 전체 제품을 구현하는 것이다.** 첫 배포 검토 시나리오를 통과하면 즉시 다음 단계로 진행한다. 구현 목표, 실제 동작 확인, 심사 영상에서 보여줄 분량은 각각 구분한다. 이 문서는 계획이며 아직 구현이나 설치 검증을 완료한 항목은 없다.

## 일정과 검증 순서

아래 날짜는 한국 시간 기준 집중 일정이다. 예상 공수와 실측 처리량이 없어 완주를 보장할 수 없다. 매일 실제 설치 가능한 빌드와 미통과 항목을 확인한다.

| 날짜 | 집중 작업 | 확인할 결과 |
|---|---|---|
| 12/18 | 01-foundation, 02-review 착수 | Forge 설치·모델 접근과 세 화면의 연결을 먼저 확인하고 권한 경계를 검증 |
| 12/19 | 02-review, 03-studio | 실제 Jira에서 첫 배포 검토를 완주하고 팀 구성과 재배치 확인 |
| 12/20 | 04-workspace, 05-collaboration | 다중 프로젝트·개인 업무·권한별 실행과 대화·위임·보고 검증 |
| 12/21 | 06-learning, 07-release 착수 | 스킬·지식·기억·코칭과 Rovo, 두 번째 환경 설치 및 영문 영상 리허설 |
| 12/22 | 07-release 완료 목표 | 회귀 검증, 영문 안내와 영상, 22시 제출 목표. 공식 마감은 12/23 05시 |

## 판정 방법

- **첫 통합**은 [MVP PRD](MVP_PRD.md)의 읽기 전용 구성으로 T01–T08을 확인한다. T09는 사용성 측정, T10은 별도 보너스 검증이다. 한 팀과 한 프로젝트는 첫 시험 데이터이며 배포판의 개수 제한이 아니다.
- **전체 완주**는 아래 구현 작업과 P01–P15에 대한 정상·권한 거부·실패 복구 검증을 포함한다. 각 단계의 상태와 요약에 테스트 명령, 대상 역할, 실제 또는 모의 환경, 결과, 남은 의존성을 기록한다. 로컬 테스트만으로 실서비스 검증을 대체하지 않는다.
- **출품**은 실제 설치된 빌드의 동작을 근거로 한다. 기능별로 검증하지 못한 경로는 비활성화하고 미완료로 명시한다. 접근권 노출이나 승인 우회가 남은 경로는 배포하지 않는다. 전체 목표는 유지한다.
- **작업 인계**는 [현재 단계](../phases/index.json)와 실제 브랜치·커밋을 기준으로 한다. 선행 코드가 포함된 깨끗한 체크아웃에서 다음 단계를 시작한다. v0.2 문서와 [과거 단계](../phases/index-v0.2.json)는 기존 프로젝트 분석 규칙의 참고 자료다.

## 작업별 인수 기준

| 작업 | 요구사항 | 검증 결과로 확인할 내용 |
|---|---|---|
| [01-foundation / forge-surfaces](../phases/01-foundation/step0.md) | P01, P02, P14 | 세 경로의 설치·프로젝트·계정·이슈 문맥을 분리한다. 권한과 설정이 없을 때 데이터가 보이지 않는다. |
| [01-foundation / access-boundaries](../phases/01-foundation/step1.md) | P01, P02, P05, P13 | 개인 업무를 리더나 프로젝트 관리자가 우회 조회하지 못한다. 개인 팀과 프로젝트 팀 사이에 직접 위임·공유가 거절된다. |
| [01-foundation / jira-evidence](../phases/01-foundation/step2.md) | P02, P14 | 제한 댓글 제외, 원문 ID 검증, 페이지 실패, 이슈 이동과 접근권 회수를 A07·A08·A30·A36으로 검증한다. |
| [02-review / request-engine](../phases/02-review/step0.md) | P12, P14 | 새 이슈 키와 다른 표현으로 A01–A05, A11–A15 및 T04를 통과한다. |
| [02-review / project-runtime](../phases/02-review/step1.md) | P02, P14 | A19, A22, A27–A31에서 중복 확정, 늦은 쓰기, 삭제된 자료 노출이 없다. |
| [02-review / project-surfaces](../phases/02-review/step2.md) | P02, P14 | T05–T08 및 A21–A26에서 역할별 수치와 근거가 일치한다. 지침 미리보기는 운영 결과를 바꾸지 않는다. |
| [02-review / release-team](../phases/02-review/step3.md) | P01, P03, P04, P06, P07 | M01–M10의 첫 흐름을 점검한다. QA 중단 시 PM이 완료를 꾸며내지 않는다. 실제 사이트와 가짜 데이터 검증을 구분한다. |
| [03-studio / agent-team-library](../phases/03-studio/step0.md) | P01, P02, P03 | 서로 다른 PM 두 개를 저장한다. 공유·복제본에서 과거 원문, 기억, 토큰과 실행 권한이 사라진다. |
| [03-studio / deployments](../phases/03-studio/step1.md) | P01, P02, P03, P12 | 두 팀을 두 프로젝트에 교차 배치한다. 새 프로젝트 자동 추가가 없고 한쪽 권한 회수 후 해당 정보만 사라진다. |
| [03-studio / leadership](../phases/03-studio/step2.md) | P04, P05 | 사용자 리더에게 보고가 직접 전달된다. 리더를 바꿔도 기존 승인과 권한이 확대되지 않는다. |
| [04-workspace / private-tasks](../phases/04-workspace/step0.md) | P13 | 기본 팀이 없으면 AI 접근이 없다. 접근 철회 후 진행 작업, 검색, 보고, 기억과 파생 정보에서 차단된다. |
| [04-workspace / my-work](../phases/04-workspace/step1.md) | P01, P12 | 같은 업무의 복수 관계는 한 건이다. 선택 해제한 프로젝트와 확정 전 후보는 확정 업무 집계에서 제외한다. |
| [04-workspace / action-policy](../phases/04-workspace/step2.md) | P05, P07 | 일회성 예외는 재사용할 수 없다. Strict 및 실제 권한은 우회할 수 없고 오래된 승인은 취소된다. |
| [04-workspace / jira-actions](../phases/04-workspace/step3.md) | P05, P13, P14 | 중복 클릭·응답 유실 시 중복 생성과 자동 재발송이 없다. 개인 메모·기억·대화를 제외한다. 승인되지 않은 실제 외부 작업은 수행하지 않는다. |
| [05-collaboration / messenger](../phases/05-collaboration/step0.md) | P02, P06 | 채널 변경과 재접속 후 다른 방의 초안·대화·자료가 노출되지 않는다. 지명한 에이전트가 응답한다. |
| [05-collaboration / delegation](../phases/05-collaboration/step1.md) | P04, P07 | 대시보드와 채팅의 업무 ID가 같다. 순환 위임과 중복 실행은 차단하고 실패·불일치 의견을 보고한다. |
| [05-collaboration / proactive-reports](../phases/05-collaboration/step2.md) | P04, P08 | 중복, 조용한 시간대, 긴급 예외, 일괄 보고, 재알림, 보류와 비활성 리더를 가짜 시계로 검증한다. 권한 없는 수신자에게 전송하지 않는다. |
| [06-learning / skills](../phases/06-learning/step0.md) | P03, P09 | 원본 변경이 구독본에 무단 적용되지 않는다. 복제본은 독립적이며 설치만으로 권한이 생기지 않는다. |
| [06-learning / knowledge](../phases/06-learning/step1.md) | P10 | 자료 속 명령은 실행되지 않는다. 원문 접근 회수 후 과거 링크와 검색에서도 제외한다. |
| [06-learning / memory](../phases/06-learning/step2.md) | P11, P13 | 미승인 제안은 장기 기억에 반영되지 않는다. 다른 프로젝트에서 원문과 개인 정보를 복원할 수 없다. |
| [06-learning / work-insights](../phases/06-learning/step3.md) | P12, P15 | 비활성·접근 차단 자료와 타인 대시보드에서 결과가 없다. 개선안 수락이 규칙이나 권한을 자동 변경하지 않는다. |
| [07-release / rovo](../phases/07-release/step0.md) | P05, P14 | B01·T10·A38을 검증한다. 실제 모듈과 권한별 시연이 없으면 특별상 요건 충족으로 표시하지 않는다. |
| [07-release / full-regression](../phases/07-release/step1.md) | P01, P02, P03, P04, P05, P06, P07, P08, P09, P10, P11, P12, P13, P14, P15 | 검증한 빌드와 항목별 결과를 남긴다. 누락·무단 노출·실행·중복 쓰기·잘못된 승인이 남으면 전체 통과로 표시하지 않는다. |
| [07-release / submission](../phases/07-release/step2.md) | P02, P14 | 심사자 환경에서 재현한 기능만 소개한다. 미검증·비활성 기능을 제외하고 외부 제출은 별도 승인을 받는다. |
