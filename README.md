# Docket for Jira

개인과 프로젝트가 독립된 AI 팀을 운영하는 Jira용 Forge 앱을 기획한다. 현재 저장소에는 개발 환경, 요구사항과 샘플 와이어프레임이 있다.

| 문서 | 용도 |
|---|---|
| [전체 제품 PRD](docs/PRD.md) | Codegeist 전체 개발 목표와 사용자 여정, 기능 P01–P19, 데이터와 권한 경계 |
| [Codegeist MVP PRD](docs/MVP_PRD.md) | 첫 통합 검증 M01–M10과 보너스 B01 |
| [전체 실행 계획](docs/DELIVERY.md) | 단계별 인수 기준과 제출 전 검증 |
| [기존 v0.2 기획안](PRODUCT_PLAN.md) | 기존 자산 및 프로젝트 분석 기능의 상세 참고 자료 |

[클릭형 와이어프레임](wireframes/index.html) · [화면별 UX와 체험 순서](docs/WIREFRAMES.md) · [대회 제출 체크리스트](docs/CODEGEIST.md)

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

## Codex, Claude Code, Gemini CLI 협업

Gemini CLI는 [GEMINI.md](GEMINI.md)에서 공통 규칙을 불러온다. Windows에서는 다음과 같이 프로젝트 의존성과 분리해 설치하고 처음 한 번 실행해 인증한다. 이미 PATH에 gemini가 있으면 해당 실행 파일을 우선 사용한다.

~~~powershell
npm.cmd install --prefix "$env:LOCALAPPDATA\Docket\gemini-cli" @google/gemini-cli@0.74.0
& "$env:LOCALAPPDATA\Docket\gemini-cli\node_modules\.bin\gemini.cmd"
~~~

첫 실행 시 프로젝트 파일을 확인하고 이 저장소를 신뢰할지 선택한다. 신뢰하지 않은 폴더에서는 프로젝트 에이전트와 훅이 비활성화된다. 인증 후 대화형 세션에서 검토를 요청하거나 종료 후 아래 실행기를 사용한다. Gemini 실행기는 파일 편집을 자동 승인한다. 셸 명령에 별도 승인이 필요하면 대화형 세션에서 검증한다. 인증 정보와 개인 설정은 저장소 밖에 둔다.

1. [공통 규칙](AGENTS.md), [전체 실행 계획](docs/DELIVERY.md)과 [활성 단계](phases/index.json)를 확인한다. 이전 단계의 변경을 포함하는 브랜치에서 다음 단계를 시작한다.
2. 구현자는 한 번에 아래 명령 중 하나만 실행한다. 실행기는 해당 단계 묶음의 남은 작업을 순서대로 수행하고 codex/브랜치에 커밋한다. 기본으로 원격에 푸시하지 않는다.
3. 상대 도구는 [리뷰 기준](.claude/commands/review.md)으로 변경을 검토한다. 교대할 때 브랜치, 커밋, 마지막 통과 명령, 미해결 사항을 남긴다. 판단이 다르면 테스트와 기획안의 인수 조건을 기준으로 조정한다.

~~~sh
python scripts/execute.py 01-foundation --agent codex
# 또는
python scripts/execute.py 01-foundation --agent claude
# 또는
python scripts/execute.py 01-foundation --agent gemini
~~~

실행기는 깨끗한 작업 폴더에서만 시작한다. .harness.lock은 같은 폴더의 두 실행기를 차단한다. 직접 편집이나 별도 클론에는 적용되지 않는다. 비정상 종료 시 기록된 PID가 종료됐는지 먼저 확인한다. Claude CLI는 PATH를 우선 사용하고 Windows에서는 VS Code 공식 확장의 실행 파일도 찾는다.

## 검증 범위

npm run check는 Forge 도구 버전 고정 확인, TypeScript 타입 검사와 빌드, 프로젝트 설정 테스트, 하네스 회귀 테스트를 실행한다. Forge CLI 16.2.0의 자체 shrinkwrap이 두 패키지의 구버전을 다시 설치하므로 postinstall에서 lockfile로 검증된 최상위 패치 버전을 해당 CLI 내부에 반영한다. npm audit에는 이전 버전이 계속 표시될 수 있다. CLI 업데이트 시 고정 필요성을 재검토한다.

현재 실제 Jira 사이트 연결, Forge 앱 등록·배포 및 유료 모델 호출은 포함하지 않는다. 전체 제품의 첫 검증은 실제 Forge 사이트에서 세 화면의 진입점과 Jira 이슈 읽기, 모델 접근을 확인하는 것이다.
