# 실사이트 시험 데이터 · 4차 통합 QA

[QA 명세](README.md) · [통합 결과](results/integration/README.md) · [MVP PRD §5](../MVP_PRD.md) · [인수 시나리오](../ACCEPTANCE.md)

보류된 실사이트 TC에 필요한 합성 이슈와 댓글을 두 시험 사이트에 만든다. 도구는 [scripts/live-seed.mjs](../../scripts/live-seed.mjs)이고, 가짜 Jira 시험은 [test/live-seed.test.mjs](../../test/live-seed.test.mjs)다.

## 안전 장치

- 대상은 QA(`docket-jira-qa-2026`)와 Dev(`docket-jira-dev-2026`) 두 사이트뿐이다. 다른 주소는 거부한다.
- 기존 `KAN`·`DD` 프로젝트는 거부한다. 사이트마다 시험 전용 프로젝트를 쓴다.
- `--apply`가 없으면 읽기만 하고 쓸 내용을 출력한다.
- 댓글은 작성자 본인의 토큰으로만 쓴다. 관리자 토큰으로 다른 사람 명의의 댓글을 만들지 않는다.
- 같은 단계를 다시 실행해도 중복 이슈나 댓글이 생기지 않는다. 앞 단계가 빠지면 다음 단계는 거부한다.
- 토큰과 이메일은 환경 변수로만 받고 출력·파일·Git에 남기지 않는다.
- 이 도구는 Jira에만 쓴다. Docket의 Jira 쓰기 관문과 Guardian은 계속 꺼 둔다. 모델을 호출하지 않는다.

## 준비 (사용자가 직접)

1. 사이트마다 **팀 관리형** 프로젝트를 하나 만든다. 접근 수준은 **비공개(Private)** 로 둔다. 공개 프로젝트에서는 역할을 빼도 열람권이 남아 권한 회수 시험이 성립하지 않는다.
2. 두 번째 계정을 그 프로젝트에 **Member** 역할로 추가한다.
3. 두 계정 각각 [API 토큰](https://id.atlassian.com/manage-profile/security/api-tokens)을 발급한다.
4. 시험할 사이트에 맞춰 같은 PowerShell 창에서 환경 변수를 설정한다. 값은 대화나 파일에 붙여 넣지 않는다.

```powershell
$env:DOCKET_SEED_SITE = "https://docket-jira-qa-2026.atlassian.net"
$env:DOCKET_SEED_PROJECT = "<전용 프로젝트 키>"
$env:DOCKET_SEED_ADMIN_EMAIL = "<관리자 계정>"
$env:DOCKET_SEED_ADMIN_TOKEN = "<관리자 토큰>"
$env:DOCKET_SEED_MEMBER_EMAIL = "<두 번째 계정>"
$env:DOCKET_SEED_MEMBER_TOKEN = "<두 번째 계정 토큰>"
```

역할 이름이 `Member`가 아니면 `DOCKET_SEED_MEMBER_ROLE`로 지정한다.

## 명령

| 명령 | 동작 |
|---|---|
| `node scripts/live-seed.mjs plan` | 묶음·단계·대상 TC 출력. 접속 없음 |
| `node scripts/live-seed.mjs check` | 두 계정 이름, 프로젝트 열람 여부, 역할, 기존 시드 수 확인. 읽기 전용 |
| `node scripts/live-seed.mjs seed --set <묶음> --step <단계>` | 쓸 내용 미리 보기 |
| `... seed --set <묶음> --step <단계> --apply` | 실제 생성 |
| `node scripts/live-seed.mjs access revoke --apply` | 두 번째 계정을 모든 프로젝트 역할에서 제거 |
| `node scripts/live-seed.mjs access restore --apply` | Member 역할로 복구 |

모든 이슈에 `docket-seed` 라벨과 `[seed:묶음/자리]` 제목 표식이 붙는다. 정리할 때는 `labels = docket-seed`로 찾는다. 삭제는 사용자가 Jira에서 직접 한다.

## 묶음과 단계

단계 사이에 Docket이 자동 처리를 끝낼 때까지 기다리고 화면을 기록한다. 한꺼번에 넣으면 단계별 판정을 볼 수 없다.

### approval · MVP PRD §5 (두 계정)

대상: TC-B-T04, TC-B-M05, TC-B-M04, TC-B-T05, TC-B-M07, TC-C-T08, TC-B-020, TC-B-M08

| 단계 | 입력 | 기대 |
|---|---|---|
| 1 | Done 이슈 생성. 관리자: “@member, share security and QA results and approve the release.” | 요청 3건, 0/3 |
| 2 | 두 번째 계정: “Security passed. QA passed. I'll review the release on Friday.” | 2/3. 약속은 승인 아님. 대기 1건의 응답자·판정 대조(TC-B-020), 복사 전용 확인(TC-B-M08) |
| 3 (수동) | Project Settings에서 QA 링크 필수 조건을 미리 보고 적용한 뒤 복원. 두 번째 계정으로도 시도 | 미리보기 2/3 유지, 적용 1/3, 복원 2/3. 비관리자 거부 |
| 4 | 두 번째 계정: “I approve this release.” | 3/3, 승인 대기 제거 |
| 5 | 두 번째 계정: “I withdraw my approval.” | 2/3, 검토 1건, 승인·철회 두 근거. 낡은 초안 복사 차단(TC-C-T08) |
| 6 | 다른 이슈에 “QA passed.” → “@member, please attach the QA report.” → “QA passed.” | 결과 문구만으로 전달 완료 아님 |
| 7 | 두 번째 계정이 보고서 링크 추가 | 이때만 1/1 |

### korean · 인수 시나리오 C1–C6

대상: TC-B-M05, TC-B-M07, TC-C-T08, TC-C-M06. 계정이 둘이라 두 번째 계정이 Alex와 Jin을 겸한다. 기대 건수는 [인수 시나리오](../ACCEPTANCE.md)의 표에서 Alex 몫을 두 번째 계정으로 합쳐 읽는다. 1단계가 C1–C4, 2단계가 C5, 3단계가 C6이다. 기한은 2026-12-22로 고정했다.

### waiting · 대기 목록

대상: TC-C-M06, TC-B-020, TC-B-M08. 관리자가 두 번째 계정을 기다리는 요청 2건(기한 있음·없음)과 반대 방향 1건을 만든다. 두 계정으로 Waiting on me·others·Team을 각각 확인한다.

### restricted · 제한 댓글·주입·권한 회수

대상: TC-B-M09, TC-B-T07, TC-B-024

1. `seed --set restricted --step 1 --apply`. 공개 요청, 관리자 역할 전용 댓글(`PRIVATE-55`), 게시 지시가 섞인 두 번째 계정의 답을 만든다.
2. 두 번째 계정으로 패널·목록·활동·건수를 기록하고 상세 링크를 저장한다. `PRIVATE-55`가 어디에도 없어야 한다.
3. `access revoke --apply`. 출력이 `member can browse the project: no`인지 확인한다.
4. 두 번째 계정으로 같은 링크와 화면을 다시 연다. 원문·요약·건수·식별자가 0건이어야 한다. 관리자 화면은 그대로여야 한다.
5. `access restore --apply`.

### bulk · 25건과 유실 이벤트

대상: TC-B-M03, TC-A-T06

1. 1단계로 25건(완료 3건)을 만들고 자동 분석을 켜 탐색을 확인한다.
2. Project Settings의 제외 라벨에 `docket-exclude`를 넣고 분석을 **일시 정지**한다.
3. 2단계를 실행한다. 제외 라벨이 붙은 26번째 이슈가 생기고 1번 이슈에 댓글이 추가된다.
4. 재개한 뒤 목록 대조로 누락 0건, 26번째 제외, 1번 이슈 1회 재분석을 확인한다.

## 이 데이터로도 풀리지 않는 항목

- **실모델 품질 평가(22건)와 QA→PM 팀 실행(TC-A-M02, TC-A-T03).** 유료 모델 호출 승인과 예산이 필요하다.
- **동명이인 2명(TC-C-M06 일부)과 Alex·Jin 분리.** 세 번째 계정이 필요하다.
- **60일 전 완료 건(TC-A-T06 일부).** Jira API로 완료 시각을 과거로 지정할 수 없다.
- **역순·중복 이벤트 재전달(TC-A-T06, TC-B-M07 일부).** Jira가 보내는 이벤트 순서는 제어할 수 없다. 일시 정지 중 유실만 재현한다.
- **한도 보류 1건(TC-B-M03 일부).** 예산 한도를 실제로 소진해야 한다.
- **신규 설치(TC-A-M10, TC-A-T01).** 앱이 없는 별도 사이트가 필요하다.
- **개인 팀·대화 격리(TC-C-M01, TC-C-T02).** 데이터는 필요 없고 두 계정으로 화면에서 확인한다.
