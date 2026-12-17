# 논리 데이터 모델과 일관성

[공식 명세](SPEC.md) · [아키텍처](ARCHITECTURE.md) · [API](API_SPEC.md)

아래 이름은 구현 계약의 논리 단위다. 구체적인 테이블 분할은 원자성 시험 후 결정한다. 모든 키에 서버가 결정한 installationId를 포함한다. 개인 영역은 ownerAccountId, 공용 영역은 projectId로 구획한다. 동일 프로젝트에 연결된 개인 팀에도 개인 경계를 유지한다. 시각은 UTC로 저장하고 화면에서 사용자 시간대로 변환한다.

| 집합 | 주요 키와 관계 | 불변 조건 |
|---|---|---|
| Definition, DefinitionVersion | kind, definitionId, version, normalizedName, owner, schema | 이름은 영역·종류별 고유, 게시된 버전 불변 |
| Team, Membership, Group | teamId, agentId, leaderId, groupIds, version | 공용 projectId 고유, AI 정원·리더·중복을 같은 버전에서 검사 |
| Deployment, SkillBinding | deploymentId, teamId, definitionVersion, projectScope, overrides | 적용 버전과 현재 사용 자격 분리 |
| Thread, Message, Meeting | roomId, threadId, sender, sequence, audience, sourceRefs | DM·팀방·회의 공개 범위와 원문 ACL 동시 검사 |
| Task, Run, AgentRun, SkillRun, Call | rootTaskId, parentId, attempt, checkpoint, stopEpoch, deadline | 같은 최초 업무의 예산·중지 세대 상속 |
| PolicyVersion, Grant, Approval, Action | subject, action, target, payloadHash, sourceVersion, expiresAt, idempotencyKey | 승인된 내용과 단일 실행 선점 일치 |
| KnowledgeSource, Chunk, Memory | scope, sourceId, revision, locator, expiry, consentVersion | 비활성·만료·회수된 항목과 파생물 제외 |
| IssueSnapshot, Fact, Request | projectId, issueId, visibilityKey, sourceVersion, requestId | 동일 요청은 지침 변경 후에도 ID 유지 |
| DecisionRevision, Correction | requestId, resultVersion, expectedVersion, before, after, actor, evidenceRefs, policyVersion | 판정과 활동을 한 레코드로 확정. 신고는 별도 보관 |
| PersonalTask, Relation, WorkLog | owner, taskId, jiraIssueId, accessVersion, fieldMask, interval | Jira 연결 후 원본 보존, 개인 관계와 시간 중복 제거 |
| Insight, Goal, Coaching | owner, consentVersion, period, sampleRefs, baseline, target | 철회 후 계산·배포 중단 |
| Reservation, Settlement, Incident | rootTaskId, callId, scope, window, amount, status, eventVersion | 중복 정산과 동일 사건 재진입 금지 |

## 저장소 선택과 경합

Forge SQL(TiDB)을 기본으로 한다. 외래 키에 의존하지 않고 애플리케이션에서 소유 관계를 검증한다. 한 호출에 한 문장을 쓰는 설계로 고유 키·조건부 갱신·버전 비교를 적용한다. 충돌 시 최신 상태를 다시 읽고 사용자 변경을 덮어쓰지 않는다. 여러 행의 조건부 원자성이 필요한 경우 Custom Entity Store의 트랜잭션 적합성을 시험한다. 한 불변 조건에 대한 권위 저장소는 하나만 둔다. 안전한 원자성이 확인되기 전에는 해당 변경을 보류한다.

KVS에는 재생성 가능한 캐시와 개인 표시 설정을 둔다. 파일은 Forge Object Store를 대상으로 검증한다. 파일 참조에도 출처 권한을 적용한다. 원문 전체·토큰·모델 키를 로그나 활동에 저장하지 않는다. 삭제·이동·철회 시 참조 역색인으로 파생물과 예약을 무효화한다. 설치 제거·만료·백업 삭제는 실사이트 검증 항목이다.

## P17 예약과 정산

1. 호출 전 입력과 최대 출력, 도구 단가로 비용 상한을 계산한다. 설치·프로젝트·개인·팀·에이전트·최초 업무와 Guardian 하위 한도의 횟수 및 금액 잔액을 한 번에 예약한다. 하나라도 부족하면 전체 보류한다.
2. callId별 한 번만 정산하고 차액을 반환한다. 타임아웃으로 과금 여부가 불명확하면 예약을 유지하고 대조한다. 재시도는 새 호출로 같은 최초 한도에 포함한다. Guardian 비용은 총액에 한 번만 반영한다.
3. 예약 포함 70%에서 경고, 90%에서 저우선 자동 분석·회의 제한, 100%에서 신규 유료 호출 중단을 기본값으로 한다. 초과 예상은 호출 전에 차단한다. 정지·규칙 검사·허용된 조회는 계속한다.
4. 일·주·월별 토큰, 모델·API 호출, 실행 시간과 동시성, 단가 기준일·통화, 예약·추정·확인 청구·월말 예측을 분리한다. 미측정 비용은 0으로 표시하지 않는다.
