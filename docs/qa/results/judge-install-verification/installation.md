# 설치 검증

모든 항목은 실제 Atlassian 화면에서 실행했다.

## 환경

- 사이트: 새로 만든 무료 Jira Cloud 사이트 `docket-judge-test-2026`. Docket 설치 이력이 없다. 결제 수단은 등록하지 않았다(가입 화면은 Standard 체험판으로 시작됐고 결제 정보 입력은 없었다).
- 계정: 앱 개발자 계정이 아닌 테스트 계정(사이트 관리자). 이하 "관리자 계정".
- 기존 Dev/QA/Demo 사이트는 쓰지 않았다. 기존 설치는 제거하지 않았다.

## 점검 항목

| # | 항목 | 기대 | 실제 | 결과 |
| --- | --- | --- | --- | --- |
| I1 | 설치 링크가 열린다 | 설치 화면 표시 | "Docket Review Desk" 설치 화면 표시 (04:53Z) | PASS |
| I2 | Get app이 동작한다 | 사이트 선택으로 진행 | 정상 진행 | PASS |
| I3 | 설치할 사이트를 고를 수 있다 | 새 사이트가 목록에 있음 | 브라우저에 다른 Atlassian 계정으로 로그인돼 있을 때는 새 사이트가 목록에 없었다. 계정을 바꾼 뒤 목록에 나타났다 | PASS (주의 1) |
| I4 | 권한과 외부 전송 안내가 보인다 | `read:jira-work`, `storage:app`, 승인된 외부 전송 | "View Jira issue data"(읽기), "App Storage scope", "Share data with 3 domains outside of Atlassian"(`api.openai.com`, `api.anthropic.com`, 예산 허브 웹트리거 도메인) | PASS |
| I5 | 설치가 끝난다 | 성공 메시지 | Install 클릭 후 약 40초 안에 "Success, this app was installed" | PASS |
| I6 | Production 최신 버전이다 | Production 4.2.0 | 설치 목록에 `production`, version `4`, `Up-to-date`. 4.2.0까지는 확인 불가 | PASS (주의 2) |
| I7 | 설치 후 앱을 쉽게 찾는다 | 메뉴에서 바로 보임 | Jira 사이드바 "앱 → 내 앱"에 "Docket"으로 표시. 프로젝트 탭에도 "Docket" 탭이 자동으로 생겼다 | PASS (주의 3) |
| I8 | CLI와 API 키 없이 쓸 수 있다 | 추가 설정 없음 | 키 입력, CLI, "Allow access" 승인 없이 바로 사용 가능 | PASS |

예상하지 않은 권한(이슈 수정·삭제, 댓글 게시)은 요구되지 않았다.

## 주의

1. 여러 Atlassian 계정에 로그인한 심사위원은 사이트가 목록에 없다고 느낄 수 있다. Atlassian 쪽 동작이지만 설치 안내에 "사이트가 안 보이면 계정을 확인"이라는 한 줄이 있으면 좋다.
2. 설치 화면과 CLI 모두 major 버전만 보여 준다. "4.2.0"이라는 표기는 외부에서 검증할 방법이 없다.
3. 설치 화면의 이름은 "Docket Review Desk", Jira 안의 이름은 "Docket"이다. 설치 직후 앱으로 가는 링크나 안내도 없다(D-10).

## 설치 안내 문서와의 차이

`docs/submission/REVIEWER_INSTALL.md`는 검증 시점에 다음이 실제와 달랐다.

- 빌드 번호와 설치 링크가 `[PENDING]`이다.
- "Allow access" 승인 단계와 Project settings에서 "Enable analysis"를 켜는 단계가 적혀 있으나 실제로는 둘 다 필요 없었다.
- 모델 분석은 이슈 화면의 앱 버튼에서 "Completion Check" 패널을 열어야 실행할 수 있는데 이 경로가 적혀 있지 않다.
