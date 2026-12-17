# Docket for Jira

개인과 프로젝트가 독립된 AI 팀을 운영하는 Jira용 Forge 앱을 개발한다. 네 진입점의 접근 검사, 개인 Studio와 릴리스 팀 대화, 메신저가 공통 셸에 연결되어 있다. [Track A 인계 문서](docs/handoff/track-a.md)에서 실제 연결 범위와 미검증 항목을 확인한다.

| 문서 | 용도 |
|---|---|
| [공식 제품 명세](docs/SPEC.md) | P01–P19별 동작·인수 기준과 기술·디자인 계약의 출발점 |
| [전체 제품 PRD](docs/PRD.md) | Codegeist 전체 개발 목표와 사용자 여정, 기능 P01–P19, 데이터와 권한 경계 |
| [Codegeist MVP PRD](docs/MVP_PRD.md) | 첫 통합 검증 M01–M10과 보너스 B01 |
| [3인 트랙 분담표](docs/TRACKS.md) | 담당자별 작업 링크, 동시 착수와 인계 조건, 07 단계의 순차 실행 |
| [전체 실행 계획](docs/DELIVERY.md) | 7개 단계·41개 작업의 인수 기준과 제출 전 검증 |
| [기존 v0.2 기획안](PRODUCT_PLAN.md) | 기존 자산 및 프로젝트 분석 기능의 상세 참고 자료 |

[v0.2 클릭형 와이어프레임](wireframes/index.html) · [화면별 UX와 체험 순서](docs/WIREFRAMES.md) · [대회 제출 체크리스트](docs/CODEGEIST.md)

## 개발 환경

Node 버전은 .nvmrc, Python은 3.10 이상을 사용한다. Windows PowerShell에서 npm 실행 정책이 적용되면 npm.cmd를 쓴다.

~~~sh
python -m pip install -r requirements-dev.txt
npm ci
npm run setup:skills
npm run check
npm run forge -- --version
~~~

setup:skills는 저장소의 디자인·보안 스킬을 Codex 프로젝트 경로에 복사한다. Claude는 .claude/skills를 직접 사용한다. ai-memory의 여섯 스킬과 지침이 양쪽 경로에 있다. 각 PC의 MCP와 생명주기 훅은 사용자 설정이며 인증 정보는 저장소에 포함하지 않는다. 프로젝트 좌표는 default/usechan0528-max-docket-for-jira다.

## Codex, Claude Code, Antigravity 협업

Antigravity 앱에서 이 저장소 루트를 프로젝트로 연다. 앱은 AGENTS.md와 .agents/skills를 Codex와 공유한다. 새 환경에서는 위의 npm run setup:skills로 디자인·보안 스킬을 준비한다. 앱의 프로젝트 설정에서 Customizations를 열어 docket-phase를 확인한다. ai-memory MCP와 훅은 앱별로 따로 설정한다.

Antigravity에 작업을 맡길 때는 단계와 역할을 지정한다. 예를 들어 “docket-phase로 01-foundation의 step0을 읽기 전용으로 검토해 줘”라고 요청한다. 구현을 맡기면 앱이 직접 편집하므로 아래 실행기를 동시에 시작하지 않는다.

1. [공통 규칙](AGENTS.md), [전체 실행 계획](docs/DELIVERY.md)과 [활성 단계](phases/index.json)를 확인한다. [트랙별 선행 조건](docs/TRACKS.md)에 따라 필요한 변경을 병합한다. 07-release는 담당자가 바뀌므로 일괄 실행하지 않는다.
2. Codex 또는 Claude Code로 자동 실행할 때는 아래 명령 중 하나만 실행한다. 실행기는 해당 단계 묶음의 남은 작업을 순서대로 수행하고 codex/브랜치에 커밋한다. 기본으로 원격에 푸시하지 않는다.
3. 상대 도구는 [리뷰 기준](.claude/commands/review.md)으로 변경을 검토한다. 교대할 때 브랜치, 커밋, 마지막 통과 명령, 미해결 사항을 남긴다. 판단이 다르면 테스트와 기획안의 인수 조건을 기준으로 조정한다.

~~~sh
python scripts/execute.py 01-foundation --agent codex
# 또는
python scripts/execute.py 01-foundation --agent claude
~~~

실행기는 깨끗한 작업 폴더에서만 시작한다. .harness.lock은 같은 폴더의 두 실행기를 차단한다. 직접 편집이나 별도 클론에는 적용되지 않는다. 비정상 종료 시 기록된 PID가 종료됐는지 먼저 확인한다. Claude CLI는 PATH를 우선 사용하고 Windows에서는 VS Code 공식 확장의 실행 파일도 찾는다.

## 검증 범위

[Forge 개발 사이트 검증](docs/FORGE_SETUP.md)에서 앱 등록과 설치 절차를 확인한다. 매니페스트의 앱 ID는 등록 전 자리표시자다. 통합 검사에는 로컬 Chrome과 `npm run test:track-a`를 사용한다. 로컬 Chrome이 있으면 `npm run test:surfaces`로 모의 Bridge와 가짜 Jira를 사용해 네 화면과 접근권 변경을 확인할 수 있다.

npm run check는 Forge 도구 버전 고정 확인, TypeScript 타입 검사와 빌드, 프로젝트 설정과 명세·개발 계획 정합성 테스트, 하네스 회귀 테스트를 실행한다. Forge CLI 16.2.0의 자체 shrinkwrap이 두 패키지의 구버전을 다시 설치하므로 postinstall에서 lockfile로 검증된 최상위 패치 버전을 해당 CLI 내부에 반영한다. npm audit에는 이전 버전이 계속 표시될 수 있다. CLI 업데이트 시 고정 필요성을 재검토한다.

현재 실제 Jira 사이트 연결, Forge 앱 등록·배포 및 유료 모델 호출은 포함하지 않는다. 첫 통합은 실제 Forge 사이트의 전역·프로젝트·이슈 3개 진입점에서 Jira 읽기와 팀 위임을 검증한다. 전체 회귀에는 프로젝트 설정 전용 진입점과 승인된 Jira 변경도 포함한다.
