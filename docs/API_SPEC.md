# Forge Resolver와 이벤트 계약

[공식 명세](SPEC.md) · [데이터 모델](DATA_MODEL.md) · [실행 정책](PERMISSIONS.md)

Custom UI에서 Bridge invoke로 호출할 내부 계약이다. 외부 공개 REST 서버를 두지 않는다. 아래 이름은 구현 전 제안 식별자다. 설치·호출자·Jira 문맥은 서버에서 얻는다. 클라이언트의 소유권·권한·비용 주장은 신뢰하지 않는다.

## 요청과 응답

조회는 scopeRef, filters, cursor, limit를 받는다. 권한 필터 후 items, nextCursor, asOf, coverage를 반환한다. 변경은 requestId, idempotencyKey, targetRef, expectedVersion, input을 받는다. 최초 생성은 expectedVersion을 생략한다. Zod로 입력·모델 출력·반환값을 검증하고 스킬 입출력은 JSON Schema로 교환한다. 동일 키·동일 본문은 현재 권한을 다시 확인한 뒤 기존 결과를 반환한다. 같은 키의 다른 본문은 거절한다.

| Resolver | 업무 입력 | 결과 |
|---|---|---|
| studio.list / save / publish / deploy | 종류, 정의, 기준 버전, 배치 범위 | 버전, 차이, 유효 권한 |
| studio.preview / skills.run | 시험 여부, 스킬 버전, 변수 | 예상 단계·비용 또는 runId |
| messenger.send / meetings.start | 방, 스레드, 멘션, 참조, 안건 | messageId, meetingId 또는 확인 질문 |
| tasks.list / create / delegate / control | 대상, 완료 조건, 담당자, 명령 | taskId, runId, 상태, 다음 행동 |
| personal.setAccess / convertPreview / convertConfirm | 필드 범위, 동의 버전, 공개 초안 해시 | 접근 버전, 차이 또는 연결 ID |
| review.get / analyze / report / correct | 이슈, 요청, 근거, 기준 판정 버전 | 판정·누락·활동 또는 작업 ID |
| policy.preview / publish / restore | 대상, 지침, 예외, 버전 | 영향 범위, 새 정책 버전 |
| approvals.list / decide / actions.confirm | 요청, 판단, 사유, 변경 해시 | 남은 승인 조건, 실행 상태 |
| knowledge.connect / search / disconnect | 원본 참조, 버전, 검색 조건 | 인용 가능한 구간과 연결 상태 |
| memory.propose / decide / disable / delete | 내용, 출처, 범위, 만료 | 제안 또는 승인 버전 |
| insights.consent / get / coach / export | 동의, 기간, 대상, 형식 | 표본·근거·목표·보고서 |
| safety.control / usage.get / guardian.configure | 관리 범위, 명령, 기간, 설정 | 중지 세대, 잔액, 사건 상태 |

예를 들어 사용자가 진행 중인 업무를 멈추면 다음과 같이 요청한다.

```json
{"requestId":"req-8","idempotencyKey":"pause-8","targetRef":"task-42","expectedVersion":3,"input":{"command":"pause"}}
```

```json
{"ok":true,"data":{"taskId":"task-42","version":4,"state":"Paused","stopEpoch":2}}
```

## 비동기 처리와 오류

긴 처리는 작업 ID를 즉시 반환한다. Jira 변경·예약 대조 → 근거 갱신 → 분석 → 판정 확정 → 화면 무효화 순으로 처리한다. 위임·승인·중단·예산 사건은 같은 실행 원장을 사용한다. 이벤트에는 eventId, type, scopeRef, rootTaskId, parentId, targetRef, sourceVersion, stopEpoch, occurredAt을 담는다. 원문·비밀을 큐에 복제하지 않는다. 소비자는 중복과 오래된 세대를 제거하고 최신 원문과 권한을 다시 읽는다. 알림 누락은 다음 조회와 대조에서 복구한다.

실패는 ok=false, code, requestId, retryable, safeMessage로 반환한다. INVALID_INPUT은 필드 수정, NOT_AVAILABLE은 접근 불가와 존재하지 않음을 동일 처리, VERSION_CONFLICT는 재조회, APPROVAL_REQUIRED는 승인 카드, BUDGET_HELD와 STOPPED는 보류, SOURCE_INCOMPLETE는 미확인이다. 일시적 읽기 장애만 상한 내 재시도한다. WRITE_UNKNOWN은 대조 전 재전송하지 않는다.
