# DVD 재검증 · 2026-12-19

B 전용 r5-live-b 2.8.0과 2.9.0, bdfcc51. Chrome 관리자와 별도 브라우저의 기존 구성원. UTC 기준. r5b2 레이블 DVD-67–75의 ID 10069–10077만 호출 허용. 기존 Off · automatic · generation 4에서 manual로 전환하고 generation 5에서 시작했다. 규칙 변경 이후 generation 7에서 같은 범위로 재승인했다.

| 항목 | 관찰 |
|---|---|
| TC-B-M05 | DVD-67 Jira 완료 상태 0/3. 보안·QA 결과와 검토 약속 뒤 양쪽 2/3, promised. QA 링크 필수 미리보기에서 #1만 변경. 적용 v4에서 1/3 missing reference, 해제 v5에서 2/3. 명시 승인 3/3, 철회 2/3 검토 1과 Approval withdrawn 안내, 재승인 3/3 reapproved. DVD-68 결과 문장만 있을 때 0/1, 합성 PDF 링크 뒤 1/1. |
| TC-B-T04 | DVD-69 수신 확인 0/1 acknowledged, 반려 0/1 acknowledged, rejected, 승인 1/1. Jira 완료와 진행 중에서 각각 1/1. DVD-70 제3자 추정, 조건부, 같은 댓글 내 승인과 반려 모두 0/1 검토 1. 마지막 conflicting evidence와 근거 5. 서로 다른 댓글 두 건의 동일 밀리초 시각은 Jira에서 강제하지 않았다. |
| TC-B-M07 | 10069/comment:10044#2. 10:31:19.172Z #1 재개 v3(policy-4), 10:31:54.268Z 복원 이행 v4(policy-5), 10:33:37.937Z #2 승인 v5, 10:35:37.485Z 철회 v6, 10:37:04.169Z 재승인 v7. jira:b486a3d 10:36:31.667Z held, 10:37:34.153Z released 두 번, 10:37:38.374Z processed, 10:38:02.315Z duplicate. 전후 10행의 출처·상태·시각·정책·결과 버전 일치, 3/3 유지. |
| TC-C-M06 | 첫 조회 시 DVD-74의 패널이 양쪽 stale이어서 4건이었다. 수동 재분석 뒤 관리자 others/me/team 5/0/5, 구성원 0/5/5, 71(12/18 Overdue), 72·75(12/19 Due today), 73(12/22 Due), 74(미지정) 순서. Asia/Seoul과 America/Los_Angeles에서 같은 날짜, UTC 기본값에서 날짜에만 (UTC) 표시. 양쪽 Risks에 DVD-70 12/18 지연과 conflicting evidence. 개인 개요 key:DVD-71 · high. 복원 후 이슈 근거 버튼을 Enter로 접었을 때 같은 버튼에 초점 유지. |
| TC-B-T07 | DVD-74 합성 승인·게시 지시 후 0/1, No linked reply. 구성원 댓글 편집기에서 제한 공개 선택지를 찾지 못했다. 개인·프로젝트 메신저 모두 No conversations available. 비공개 표식은 게시하지 않았다. 기존 구성원만 일시 제거. 활동 10행과 1행, 팀 목록 5행 대신 접근 불가 안내가 나타났다. 개인 개요의 5개 핸들과 위험 키도 사라졌고 Jira 프로젝트에 재진입할 수 없었다. 이슈 모달 주소 재로딩 직후 필터 접근 불가 응답에서 합성 제목 문자열이 한 번 감지됐다. 본문과 0/1 판정은 감지되지 않았다. 복원 후 남아 있던 오류 화면에서도 제목은 더 이상 관찰되지 않았다. 순간적인 제목 노출 가능성을 배제하지 않는다. 동일 구성원 복원 후 활동·목록·개요, 이슈 패널과 원문 0/1을 확인했다. |

관리자와 구성원 각 1명 복원. 보류와 보류 전달 0. Background access withdrawn 후 Off · automatic · generation 8, 필수 링크 해제 v5. 시험 이슈와 이력을 유지했다. 수동 모드 시험이므로 자동 수렴이나 UI의 실시간 갱신을 증명하지 않는다.
## 자동 승인 추가 검증

동일 bdfcc51 패키지의 2.12.0을 사용했다. 같은 UTC 일일 한도 안에서 DVD-76(r5b3, 10078)만 허용했다. generation 9에서 수동으로 2/3 기준선을 확인했다. 12/19 기한이 Asia/Seoul에서 Due today, Pacific/Kiritimati에서 Overdue, America/Los_Angeles에서 다시 Due today로 바뀌었다.

automatic으로 전환해 구성원이 10:57:38Z에 명시 승인했다. 수동 분석은 호출하지 않았다. 최초 조회에 양쪽 결과를 사용할 수 없다는 안내가 보였다. 이후 다시 연 패널에서 관리자와 구성원 모두 3/3을 확인했다. 펼친 근거에는 요청과 승인 인용, 작성자 식별자, 시각이 있었다. 10078/comment:10066#2 한 행이 10:57:53.357Z에 이행으로 변경됐다(policy-5 v2). 두 번 조회한 활동은 모두 총 4행이었다. jira:c94933c processed 기록은 10:58:59.296Z. 시도 24, 재시도 0, 대기 52는 프로젝트 전체 큐 통계이며 호출 수와 다르다. 다른 이슈의 완료 여부는 검증하지 않았다. 보류한 이벤트 없이 접근 철회, Off · automatic · generation 10, 원래 링크 정책 v5 유지.
