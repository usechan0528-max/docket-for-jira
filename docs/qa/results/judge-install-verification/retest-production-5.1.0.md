# Production 5.1.0 재검증

- 일시: 2026-12-20 06:49Z 배포, 06:50Z–07:10Z 재검증
- 대상: Forge Production 5.1.0, 소스 `main` `313322e` (PR #6, PR #7 포함)
- 패키지: `node scripts/forge-package.mjs --judging --confirmed-writes`. 직전 Production(5.0.0, 다른 작업자가 06:10Z 배포)과 같은 구성이다. 주 버전은 5 그대로이고 테스트 사이트 설치는 추가 승인 없이 갱신됐다.
- 배포 전 확인: `main`에서 `lint`, `build`, `test`, `harness:test` 통과. `forge-pins --check`는 실행하지 않았다.
- 바꾸지 않은 것: 운영 환경변수, 예산 한도, 심사 시작 시각, 예산 원장, 기존 설치.
- 환경: 테스트 사이트 `docket-judge-test-2026`, 관리자 계정 하나. 모든 항목은 실제 Jira 화면에서 실행했다.

## 결과

| ID | 항목 | 실제 | 결과 |
| --- | --- | --- | --- |
| D-01 | "No QA results are provided." 새 이슈(KAN-5) | OpenAI: `0/1 fulfilled · 1 waiting`, 사유 "Reply acknowledges the request but does not complete it". Claude: 같은 결과 | PASS |
| D-01 | 같은 문장, 이전에 실패 상태였던 이슈(DJV-6) | OpenAI: waiting(답변 미연결). Claude: waiting(acknowledged) | PASS |
| D-01 | 대조: "QA results are attached." 새 이슈(KAN-6) | OpenAI: `1/1 fulfilled` | PASS |
| D-01 | 수정 전에 분석해 둔 이슈(KAN-3) | 다시 실행해도 `1/1 fulfilled`가 그대로 나온다 | **FAIL (D-11)** |
| D-02 | 이슈 18개 프로젝트(DJV)의 패널 | DJV-2, DJV-4, DJV-6, DJV-17, DJV-18 모두 10초 안에 열림 | PASS |
| D-02 | DJV Waiting On | 세 탭 모두 열림. Team requests에 요청 목록 표시 | PASS |
| D-03 | 모델 실패 | 이번 6회 실행(OpenAI 4, Claude 2)에서 실패 없음. 사유 코드 로그는 확인할 기회가 없었다 | NOT TESTED |
| D-04 | 실패가 이전 결과를 지우지 않음 | 실패가 발생하지 않아 실환경에서 확인하지 못했다 | NOT TESTED |
| D-05 | 분석 중 화면 | 분석 중에도 이전 상태와 두 모델 버튼이 남는다(비활성). 실패 뒤 화면은 확인하지 못했다 | PASS (실패 경로 NOT TESTED) |
| D-06 | 사유 문구(DJV-4) | "Reply does not confirm the requested version" | PASS |
| D-07 | Global Overview | 10초 시점에는 골격, 28초 시점에는 화면 표시. 무한 로딩 없음 | PASS (느림) |
| D-08 | 이름 표시 | Responders, 근거 작성자, "Waiting on Alex Rivera" 모두 표시 이름 | PASS |
| D-08 | 이슈 키 표시 | Project Overview의 Waiting On, Risks, Agent Activity 위젯이 `DJV-9 · Share the migration checklist` 형식 | PASS |
| D-08 | Agent Activity 전체 화면(DJV) | "Docket took too long to respond. Try again." | **FAIL (D-12)** |
| D-09 | 근거 링크 | "Open comment in Jira"가 `…/browse/DJV-4?focusedCommentId=…`를 새 탭으로 연다 | PASS |
| D-09 | 모델 표시 | "Analyzed with OpenAI GPT-6.2 Sol" / "Claude Opus 5.5 (Anthropic)" | PASS |

두 번째 계정이 필요한 권한 항목은 이번에도 실행하지 못했다(BLOCKED 유지).

## 새로 확인한 문제

### D-11 (P1) 수정 전에 저장된 해석이 그대로 재사용된다

- 재현: 5.0.0 이전 빌드에서 분석해 `fulfilled`가 된 KAN-3에서 5.1.0으로 OpenAI를 다시 실행한다.
- 실제: `1/1 fulfilled`가 다시 나온다. 같은 문장의 새 이슈(KAN-5)는 `waiting`이다.
- 원인: 이슈별 해석 캐시(`project-interpretations-v1`)가 원문·규칙·모델이 같으면 저장된 해석을 재사용한다. 캐시 키에 추출 규칙의 버전이 없어서, 코드가 바뀌어도 옛 해석이 유효한 것으로 취급된다.
- 영향: 수정 배포 전에 같은 이슈를 분석해 둔 설치에서만 생긴다. 새로 설치한 심사 사이트에는 해당하지 않는다. 원문 댓글이 바뀌면 다시 분석된다.
- 수정안: 캐시 키와 판정 지문에 추출 규칙 버전을 넣어 배포 시 옛 해석을 무효화한다.

### D-12 (P2) Agent Activity 전체 화면이 시간 초과된다

- 재현: 이슈 18개인 DJV에서 Docket → Agent Activity.
- 실제: 10초 뒤 "Docket took too long to respond. Try again."
- 원인(추정): `activity()`가 이슈별 권한 확인을 순서대로 한다. D-02에서 병렬화한 `visibleAssessments`와 달리 이 경로는 그대로다. Overview의 Agent Activity 위젯은 같은 호출을 25초 제한으로 읽어 표시된다.

## 5.2.0 후속 재검증 (2026-12-20 07:04Z 배포)

- 소스: `codex/fix-judge-stale-cache` `2ac5c03` (`main` `313322e` + D-11, D-12 수정). 배포 시점에 `main`에는 병합되지 않았다.
- 패키지 구성과 주 버전(5)은 5.1.0과 같다. 환경변수·예산·심사 설정은 바꾸지 않았다.
- 배포 전 `lint`, `build`, `test`, `harness:test` 통과. `forge-pins --check`는 실행하지 않았다.

| ID | 수정 | 실제 | 결과 |
| --- | --- | --- | --- |
| D-11 | 판정 모델 식별자에 추출 규칙 버전(`r2`)을 넣어 옛 해석을 재사용하지 않는다 | KAN-3: 실행 전 `1/1 fulfilled`(저장된 옛 결과) → OpenAI 재실행 뒤 `0/1 fulfilled · 1 waiting`, 사유 "Reply acknowledges the request but does not complete it" | PASS |
| D-12 | Agent Activity의 권한 확인을 이슈당 한 번, 5개씩 동시에 한다 | DJV Agent Activity가 12초 안에 목록 표시(`requested · DJV-18 · Approve the deployment`, `Rules v1 · Result v1`) | PASS |

수정 전에 저장된 결과는 다시 분석하기 전까지 화면에 그대로 남는다. 자동으로 다시 분석하지는 않는다.

### 권한 검증 (BLOCKED 유지)

테스트 사이트의 사람 계정은 관리자 하나뿐이고, 연결된 브라우저도 그 계정으로만 로그인돼 있다. 두 번째 계정을 사이트에 초대하고 그 계정으로 로그인하는 일은 계정 소유자만 할 수 있어 실행하지 못했다.

## 예산

이번 재검증의 예약액은 OpenAI 3–4회, Claude 2회로 약 US$0.29–0.34다(KAN-3 재실행이 캐시를 써서 예약됐는지는 화면으로 알 수 없다). 사이트 누적은 약 US$2.7–2.8 / US$3으로 추정한다. 실제 청구액은 확인할 수 없다.

## 판정

D-01의 원래 재현은 새 이슈에서 두 모델 모두 사라졌다. D-02, D-06, D-08, D-09는 실환경에서 확인됐다. D-03, D-04와 D-05의 실패 경로는 실패가 발생하지 않아 확인하지 못했다. D-11과 D-12가 남아 있다.
