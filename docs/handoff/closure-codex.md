# 실행·승인 인계

기준은 로컬 `9cda95e3feebdc252c648dcbbf3cdcec2f3ed320`이고 브랜치는 `codex/closure-codex`다. 04-workspace의 approval-inbox, jira-actions, jira-conversion과 P16–P18 실행 경계를 검토했다. 하네스 상태와 공용 설정은 변경하지 않았다.

## 검증 범위

| 항목 | 결과와 근거 |
| --- | --- |
| 아키텍처·기술 스택 | 기존 Forge 호스트, RevisionStore, 실행 원장과 React 화면을 사용했다. 설치 정책과 실제 쓰기·Guardian 실행 게이트는 닫혀 있다. |
| P04·P05 | `504e873`에서 대화와 연결된 배포의 상태·리더 변경 시각·디렉터리 버전을 읽기와 승인 확정 때 검사한다. 시각이 같거나 잘못된 경우에도 새 요청이 필요하다. 대화 근거가 없는 팀 요청과 AI 실행자는 차단한다. 기존 요청을 숨기며 이전 승인 이력은 보존한다. |
| P05·P13 | `9b5d763`, `35cd8fb`에서 사용자 확인, 원문 변경 거절, 개인 중지, 응답 유실 대조를 검사했다. 유실 후 업무를 수정한 재현에서 생성 횟수가 2회에서 1회로 줄었다. 댓글의 확인·결과 조회는 가짜 브리지로, 필드 변경과 전환은 가짜 Jira 호스트로 확인했다. |
| P16–P18 | `31baeab`, `533c35c`에서 영역별 세부 중지·재개·종료, 이전 큐 거절, 추가 예산 상한, 단가 기준일, 최초 업무 중지와 공유 근거 변경 시 Guardian 재사용 차단을 검사했다. |
| 빌드·시험 | `npm run test:integration`이 내부 `npm run check`를 포함해 통과했다. Node 365건, Vitest 833건, pytest 70건이다. pytest 종속성의 폐기 예정 API 경고 1건이 있다. 로컬 합성 브라우저 검사는 320–1200px, 밝은·어두운 테마와 키보드 흐름을 포함한다. 새 세부 제어의 모든 화면 조합은 검증하지 않았다. |

## 연결 계약과 보류 사항

다음은 병렬 작업 종료 후 통합 담당자가 연결할 서버 내부 계약이다. 브리지 입력에서 권한이나 원장 식별자를 신뢰하지 않는다.

```ts
type ApprovalOrigin = {
  projectId: string
  roomId: string
  messageId: string
  assignmentId: string
  leaderChangedAt?: string
}
type RunBinding = {
  area: import("../../src/domain/guardian/types").Area
  job: import("../../src/domain/runs").Job
  limits: import("../../src/domain/budget").BudgetLimit[]
  price?: import("../../src/domain/safety-center/types").PriceEntry
}
```

- Studio·Messenger에서 승인 요청 생성 시 현재 배치의 방과 메시지 근거를 전달한다. 재배포한 배치 ID를 재사용하지 않는다. 리더 중지·재개·교체마다 디렉터리를 다시 발행한다. 현행 팀 긍정 승인은 현재 사용자 본인이 실행할 save_memory에 한정한다. 다른 실행자의 Jira 권한 증명, 저위험 라벨 일괄 승인과 충돌 예외의 실사용 경로는 보류한다.
- 전환의 단일 생성 키는 기존 버전별 키와 다르다. 과거 게이트를 연 설치가 있다면 이전 미확정·성공 기록을 먼저 대조해 이관해야 한다. 새로고침 뒤 미확정 초안을 다시 찾는 화면과 실제 Jira 권한·마커 가시성은 추가 확인한다. 생산 쓰기 게이트를 열지 않는다.
- 스케줄러·모델·릴리스 경로에서 같은 최초 업무와 영역을 유지하고 실행 원장의 advanceRun 검사를 통과시킨다. 별도 reserveCall 호출은 영역별 추가 상한 적용이 보장되지 않는다. 현재 추가 상한은 대상별 한 기간을 저장한다. 70%는 화면 표시, 90%는 저우선 보류, 한도 초과는 예약 거절이다. 알림 전달과 실제 모델별 단가·기준일 공급은 미연결이다.
- 세부 제어는 현재 영역 원장에 귀속된 작업을 불투명 참조로 구분한다. 사람이 확인할 수 있는 이름은 권한별로 다시 조회해야 한다. 재개는 과거 큐를 재생하지 않는다. 선택 재제출, 사건별 외부 반영 및 청구 대조 화면, 다중 Forge 인스턴스에서 Guardian 격리·동시성 검증이 남았다. 실제 Guardian은 꺼져 있다.
