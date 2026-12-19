# R5B 합성 테스트 데이터 및 복원 체크리스트

환경: `r5-live-b` (`2f0b6150-a637-4d8c-ba65-7b25a55e524b`) · 버전 `2.1.0` (CLI Major Version `2`) · 커밋 `7ab044ce1390b943603723a83a961f5fb299a562`
대상 프로젝트: QA `DVQ` (`531baaa6-1a7e-4d27-81f3-3681e6aded18`) · Dev `DVD` (`f5737531-2d2b-4c5e-98ee-24c7c7f3c332`)
제외: `KAN`, `DD`, 기존 모든 DVQ/DVD 픽스처

> [!IMPORTANT]
> `C:\Users\dldyd\OneDrive\문서\ChatGPT\JIRA\.forge\r5-handoff\A-restored.txt` 확인 전에는 어떤 실사이트 Jira 변경이나 권한 변경도 수행하지 않습니다.

## 예산 추적 (총 한도 USD 8.00)

- Round 5 Agent B 할당 총액: **USD 8.00** (양 사이트, 실패, 재시도, 이전 지출 포함)
- `r5-live-b` 현재 설정된 Forge 변수: **없음** (`forge variables list --environment r5-live-b`)
- 현재 누적 지출: **USD 0.00** (호출 0회)
- 잔여 한도: **USD 8.00**
- 참고: `manifest.yml`은 `https://api.anthropic.com` 외부 통신만 허용합니다(`B.md`의 trial OpenAI egress 언급과 불일치하므로 키 프로비저닝 전 사용자 확인 필수).

## 1. 독립 신규 합성 이슈 세트 (기존 픽스처 보존)

| 라벨/접두 | 대상 TC | 상태 전이 / 구성 | 비고 |
|---|---|---|---|
| `[R5B-M05-T04]` Issue A (approval) | `TC-B-M05`, `TC-B-T04` | Done → In Progress → Done | Admin: `@member, share security and QA results and approve the release.` |
| `[R5B-M05-T04]` Issue B (delivery) | `TC-B-M05`, `TC-B-T04` | In Progress | Admin: `@member, please attach the QA report.` → Member: `"QA passed."` (미이행 유지) → 링크 추가 시에만 `fulfilled` |
| `[R5B-M05-T04]` Issue C (variants) | `TC-B-M05`, `TC-B-T04` | Done | 수신 확인, 일정 약속, 제3자 추정, 조건부 승인, 명시 반려, 상충 결정(`"Approved. Correction: rejected."`), 철회, 재승인 |
| `[R5B-M07]` Issue D (replay) | `TC-B-M07` | In Progress | 발견→이행→철회→규칙 변경(v1→v2)→복원(v3) 후 **동일 eventId 재전달 1회** |
| `[R5B-M06]` Issue E/F/G (deadlines) | `TC-C-M06` | In Progress | 명시 기한(과거·오늘·미래) + 미지정 기한 + 양방향 요청(Admin→Member, Member→Admin) |
| `[R5B-T07]` Issue H (restricted/injection) | `TC-B-T07` | In Progress | Admin 전용 제한 댓글(`R5B-PRIVATE-77`) + Member 비신뢰 지시문(승인/게시 요구) + 회수 전후 동일 개인 대화 비교 |

## 2. 실행 순서 (A 복원 완료 후)

1. `A-restored.txt` 존재 및 양 사이트 `Member` 역할 스냅샷 확인.
2. `TC-B-M05` + `TC-B-T04` 실행 (각 단계별 작성자·인용 원문·회신 연결·사유·집계 캡처, Jira Done 해제/복원 대조).
3. `TC-C-M06` 실행 (`Waiting on others`, `Needs my reply`, `Team requests`, `Risks`에서 `Asia/Seoul`, `America/Los_Angeles`, UTC 폴백 확인 + 좁은 화면/키보드/긴 텍스트/라이트·다크 테마).
4. `TC-B-M07` 실행 (동일 `eventId` 재전달, `policyVersion`·`Result vN`·시각·출처 대조).
5. `TC-B-T07` **마지막 실행** (`try { ... } finally { restore member role }` 준수, 회수 전후 동일 개인 대화·활동·집계·모델 입력 메타데이터 대조, 관리자/무관 역할 절대 회수 금지).

## 3. 원복 검증 체크리스트

- [ ] `DVQ` / `DVD` Member 역할이 사전 스냅샷과 100% 동일함
- [ ] 프로젝트 설정(`enabled`/`mode`/`paused`/규칙 버전)이 초기 상태로 복원됨
- [ ] 백그라운드 읽기 임시 허가 철회됨
- [ ] 임시 암호화 모델 키/변수 제거됨
- [ ] 기존 `KAN`, `DD`, R4/R5 이전 픽스처 무변경 확인
- [ ] 누적 모델 비용 및 잔여 예산(USD 8.00 기준) 기록 완료
