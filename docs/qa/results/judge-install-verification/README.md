# 심사위원 설치 검증 결과 (Production, 새 사이트)

- 검증일: 2026-12-20 (KST 13:50–15:00, UTC 04:50–06:00)
- 방식: 공유용 심사 설치 링크로 새 Jira Cloud 사이트에 설치한 뒤 실제 브라우저에서 사용. Forge CLI는 설치에 쓰지 않았고, 설치 목록 조회(`forge install list`)와 로그 조회(`forge logs`)에만 썼다.
- 판정: **NO-GO** (현재 Production 빌드 기준). 사유는 [defects.md](defects.md)의 D-01(P0)과 D-02(P1).

## 기준 정보 대조

| 항목 | 기대 | 실제 | 결과 |
| --- | --- | --- | --- |
| 태그 `v0.1.0-rc.1` | `0b0e5a8` | `0b0e5a897585c47a6e04406d67f65dd7a5474cdf` | 일치 |
| 원격 `main` | `0b0e5a8` | 검증 시작 시 `0b0e5a8`, 검증 중 `d05820f`로 이동 (제출 문서만 변경된 커밋 1개) | 차이 있음 |
| Forge Production 버전 | 4.2.0 | 설치 목록에 major `4`, `Up-to-date`로 표시. minor/patch(4.2.0)는 CLI와 설치 화면 어디에서도 확인할 수 없었다 | major만 확인 |
| 앱 이름 | Docket Review Desk | 설치 화면은 "Docket Review Desk", Jira 안에서는 "Docket" | 불일치 (D-10) |
| Production 마지막 배포 | — | 2026-12-20T04:38:08Z (검증 시작 전). 검증 중 재배포 없음 | — |

검증 대상 Production 버전, 심사 설정, 환경변수, 예산 원장은 변경하지 않았다. `main` 병합과 재배포도 하지 않았다.

## 요약

| 영역 | 전체 | PASS | FAIL | BLOCKED | NOT TESTED | INTENTIONALLY DISABLED |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 설치 ([installation.md](installation.md)) | 8 | 8 | 0 | 0 | 0 | 0 |
| 모델 실행 ([ai-model-results.md](ai-model-results.md)) | 44 | 29 | 10 | 4 | 1 | 0 |
| 모델 기능 점검표 ([ai-model-results.md](ai-model-results.md)) | 15 | 10 | 4 | 0 | 1 | 0 |
| 진입점·기능 ([functional-results.md](functional-results.md)) | 33 | 19 | 5 | 0 | 8 | 1 |
| 권한·데이터 보호 ([permissions.md](permissions.md)) | 9 | 4 | 0 | 4 | 1 | 0 |
| **합계** | **109** | **70** | **19** | **8** | **11** | **1** |

모든 항목은 실제 Jira Production 사이트에서 실행한 결과다. 로컬에서 실행한 것은 회귀 테스트 1건뿐이며 [defects.md](defects.md)에 따로 표시했다.

## 핵심 결과

1. 설치 링크는 정상이고, 새 사이트에 CLI와 API 키 없이 약 40초 만에 설치됐다. 요구 권한은 Jira 읽기, 앱 저장소, 외부 전송 3개 도메인뿐이었다.
2. OpenAI와 Anthropic 모두 실제 응답이 돌아왔다. 설치 완료부터 첫 AI 결과까지 약 4분이 걸렸다(테스트 데이터 준비 포함).
3. **P0**: "Please share the QA results." / "No QA results are provided." 조합을 두 모델 모두 `fulfilled`로 표시했다(KAN-3). 같은 문장이 DJV-6에서는 OpenAI가 `waiting`으로 판정해 결과가 실행마다 달라진다.
4. **P1**: 한 프로젝트에서 분석한 이슈가 약 15개를 넘으면 이슈 패널과 Waiting On 화면이 "Docket is unavailable"/"No current result is available"로 열리지 않는다.
5. **P1**: 모델 분석이 간헐적으로 실패한다(Claude 19회 중 3회, OpenAI 21회 중 2회). 실패하면 직전의 정상 결과가 지워지고 화면이 막다른 상태가 된다.

## 미검증 범위

- 두 번째 계정 추가가 실행 환경의 권한 정책에 막혀 관리자/일반 사용자 비교, 접근권 회수, M01/T02 메신저 권한 검증은 BLOCKED다.
- 좁은 화면과 다크 모드는 브라우저 자동화 창 크기와 테마를 바꾸지 못해 NOT TESTED다.
- 실제 과금액은 앱 화면(Safety Center)에 심사 호출이 반영되지 않아 확인하지 못했다. 예약액만 계산했다.

## 남겨 둔 것

- 테스트 사이트 `docket-judge-test-2026`, 프로젝트 DJV(이슈 18개)와 KAN(이슈 4개), 합성 댓글은 삭제하지 않았다. 모두 합성 데이터다.
- 이 브랜치의 `test/judge-non-delivery-reply.test.ts`는 D-01을 재현하는 **실패하는** 회귀 테스트다. 수정 전까지 `npm run check`가 이 테스트에서 실패한다.

## 문서

- [installation.md](installation.md) — 설치 과정과 8개 점검 항목
- [ai-model-results.md](ai-model-results.md) — 모델별 실행 결과, 응답 시간, 비용
- [functional-results.md](functional-results.md) — 네 진입점과 기능 화면
- [permissions.md](permissions.md) — 권한과 데이터 보호
- [defects.md](defects.md) — 결함 목록(P0–P3), 원인, 수정안
- [reviewer-experience.md](reviewer-experience.md) — 심사위원 관점 사용성
- [evidence/](evidence/) — 실행 기록(텍스트). 계정 이메일, 계정 ID, 서명된 설치 링크, 키는 포함하지 않았다
