# 마지막 실행·승인 연결 인계

로컬 기준은 `42cab2ea9bc91ee1817a07fc3f934c8265715607`이며 작업 브랜치는 `codex/finish-codex`다. 구현과 테스트의 마지막 커밋은 `f73a6a514dbd3e0b581f7bb03dea39abab385a64`다. 기존 단계 상태, 공용 테스트, 매니페스트와 다른 작업자의 파일은 유지했다.

## 구현과 검수 범위

| 영역 | 변경 및 확인한 경계 |
| --- | --- |
| P04·P05 | `56ff94d`, `02f1bac`에서 프로젝트 방의 메시지·인용 연결, 원래 배포 ID, 배정 ID, 배포·디렉터리 버전, 리더 정보를 근거 해시에 묶었다. Studio 원본이 있을 때 해당 배정을 대조한다. 중지·교체·접근 회수 후 기존 요청을 숨기며 승인 저장은 기존 디렉터리 버전 조건을 유지한다. 사용자 확인으로 만드는 팀 기억 요청은 대기 상태다. 승인과 실제 기억 반영은 별개다. |
| P05·P13 | `c7c14cd`, `43a27b8`, `f73a6a5`에서 개인별 미확정 변경을 다시 찾고 권한 재검사 후 결과 마커만 조회한다. 동일 내용의 미확정 변경은 다른 초안 ID로도 중복 요청을 막는다. 개인 업무 전환은 새로고침 후에도 기존 단일 생성 키로 결과를 확인한다. |
| P16–P18 | `ad72252`, `e86bddf`에서 최초 업무의 설치·루트 예산과 실행 제한을 후속 예약에도 적용한다. 영역은 협업 권한에서 유도하며 기존 무영역 작업에 영역 제어나 제한이 있으면 거부한다. 릴리스는 모델 견적을 예약하고 유효하지 않은 정산은 미확정으로 유지한다. 예약 시 70/90/100% 도달 수준과 모델명을 저장한다. 새 단가가 미래이거나 예약 후 모델 선택이 바뀌면 실행을 막는다. 검증된 청구 자료도 예약 모델과 달라지면 거부한다. |

## 소유자 간 연결 계약

기존 `src/index.ts`의 프로젝트 `approval.call` 및 전역 `jira.actions` 등록을 재사용했다. 새 Forge 트리거나 매니페스트 변경은 없다.

```ts
type Request = import("../../src/forge/hosts/approvals").TeamMemoryRequest
type PendingQuery = {action: "pending"}
type PendingItem = {actionId: string; draftVersion: number; kind: string; updatedAt: string}
type CheckResult = {action: "reconcile"; actionId: string; draftVersion: number}
type ModelGrant = import("../../src/forge/model").ModelPolicy
type ExecutionGate = import("../../src/domain/runs").Gate
```

- 공용 메신저 담당자는 프로젝트 화면에서 사용자가 원문을 확인한 뒤 `{action:"requestTeamMemory",roomId,messageId,confirmed:true,idempotencyKey}`를 보낸다. 요청 키는 동일 확인의 재시도에서 유지한다. 본문·배포·권한 입력은 거부한다. 2,000자를 넘거나 Jira 참조가 포함된 원문은 지원하지 않는다. Studio에서 리더 또는 동의가 바뀌면 채널을 다시 발행해야 한다. 기존 원배포 ID 없는 프로젝트 채널도 재발행해야 한다.
- 승인함의 Find pending changes는 개인별 참조 최대 20건을 확인한다. 기능 적용 전 미확정 초안은 색인에 없다. 프로세스가 예약 직후 중단돼 전송 기록이 없는 경우 잔여 참조의 별도 대조가 필요하다. 과거 버전별 전환 키 이관과 실제 마커 가시성은 검증하지 않았다.
- 일정·모델 담당자는 동일한 최초 업무 ID와 영역, 권한, 원장, 현재 상한을 유지한다. 단가 기준일 `asOf`는 기존 설정과 호환되도록 선택 사항이다. 실단가 공급, 임계치 외부 알림, 선택 재제출, 외부 반영·청구 대조 화면과 다중 인스턴스 Guardian 시험은 남았다. `src/workflow.ts`의 `studioAgentContextPort`를 유지했다.
- 실제 Jira 쓰기와 Guardian 실행은 닫혀 있다. 다른 실행자의 권한을 입증하는 경로가 없어 저위험 라벨 일괄 승인과 예외 처리를 브리지에 노출하지 않았다. 공용 메신저 버튼과 Studio 기억 반영은 다른 소유자의 연결 사항이다.

## 검증 기록

독립 체크아웃에서 오프라인 설치 후 가짜 Jira와 모델만 사용했다. `npm run test:integration`은 구현 커밋 `e86bddf`에서 Node 365건, Vitest 874건, pytest 70건과 로컬 브라우저 검사를 통과했다. 이후 복구 목록 권한 테스트 한 건만 추가했다. `vitest run --config vitest.config.mts finish-codex`는 15건, 마지막 `npm run check`는 Node 365건, Vitest 875건, pytest 70건이 통과했다. anyio의 pytest 폐기 예정 API 경고 1건이 있다. 신규 버튼의 모든 브라우저 조합과 실사이트, 유료 모델은 미검증이다.
