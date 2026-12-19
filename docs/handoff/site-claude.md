# 개발 사이트 라운드 — Claude 인계 (개인 보고 받은편지함)

- 담당: 05-collaboration/proactive-reports. `studioCall` 경계의 개인 `reports.inbox`, `reports.acknowledge`.
- 브랜치: `codex/site-claude`, 기준 `4132158cc69b0465f4b154488be0b79616b31145`. 최종 SHA는 `git log -1 codex/site-claude`.
- 환경: 가짜 Jira, SQLite 메모리 저장소만 사용. 실사이트, Forge 배포, 외부 호출, 유료 호출, push, 병합 없음. 의존성은 이 체크아웃에서 `npm ci`로 별도 설치했다.
- 시작 시 작업 트리 깨끗함, `.harness.lock` 없음. 단계 상태(`phases/`), 매니페스트, 패키지, 공용 테스트, 공용 진입점은 변경하지 않았다.

## 1. 변경 파일

| 파일 | 내용 |
| --- | --- |
| `src/forge/studio-report-access.ts` (신규) | 대화형 권한 어댑터. `interactiveReportPorts`, `ownerReports` |
| `src/forge/studio-host.ts` | 개인 범위에서 `reportDelivery`를 `ownerReports(checkedStore, {installationId, accountId})`로 교체 (2줄) |
| `test/site-claude-report-inbox.test.ts` (신규) | `studioCall` 경계 테스트 6건 |

`studio-report-runtime.ts`, `studio-report-delivery.ts`, `studio-live.ts`, `src/workflow.ts`는 변경하지 않았다. 전달 정책과 배경 런타임은 그대로다.

## 2. 동작

pilot 인계 §9-5(Studio 화면이 포트 없는 런타임을 써서 목록이 항상 빔)를 닫았다.

- **근거 확인**: `issue:KEY` 참조만 확인한다. 호출자 본인의 대화형 세션(`api.asUser()`, 계정 인자 없음)으로 `/rest/api/3/issue/{key}?fields=id`를 요청마다 새로 읽는다. 401·403·404는 거부, 그 밖의 실패와 예외는 `unknown`이며 받은편지함에서는 숨김이다. 캐시 없음.
- **확인할 수 없는 참조 거부**: `task:`, `attachment:`, 형식이 틀린 참조는 거부. owner·deployment 경로의 `message:`/`run:` 참조는 `workflowAccess`를 연결하지 않았으므로 거부. Jira 참조가 함께 있어도 거부.
- **방 확인**: room 경로 보고는 `channelSnapshot`으로 방을 다시 확인한다. 저장된 `scopeKey`·`roomId`·`teamId`가 현재 디렉터리와 일치하고 호출자가 구성원이어야 한다. 재확인 질문은 호출자 세션의 `mypermissions`(프로젝트 방이면 해당 프로젝트 BROWSE)다. 확인 실패는 방 미확립으로 처리한다.
- **소유자만**: 포트는 호출자와 계정·설치가 같은 주체에만 답한다. 브라우저는 소유자·경로·참조를 넘길 수 없다(기존 strict 스키마). 공용(프로젝트) 범위에는 받은편지함이 없다.
- **확인(acknowledge)**: 지금 받은편지함에 보이는 보고만 확인할 수 있다. 회수됨, 확인 불가, 없는 incident는 모두 같은 `NOT_AVAILABLE`이고 상태를 바꾸지 않는다. 접근권이 돌아오면 미확인 상태로 다시 보인다. 확인된 보고도 접근권을 잃으면 숨는다.
- 어댑터는 전송·예약·예산 사용을 하지 않는다. `settingsChanged`는 기존 동작 그대로 위임한다.

## 3. 의도적으로 좁힌 부분

- **방 보고 안의 이슈 참조는 표시하지 않는다.** 방의 이슈 근거(`channelSources`)는 방의 다른 구성원 계정으로 Jira를 읽어 교집합을 만든다. 이는 호출자 세션이 아니므로 대화형 받은편지함에 붙이지 않았다. 결과적으로 room 경로 보고는 워크플로 메시지만 근거일 때 보이고, 이슈 의존성이 있으면 숨는다(노출 없음, 목록 누락). 배경 전달 판정은 영향 없음.
- 확인은 최근 읽을 수 있는 50건 안에 있는 incident만 가능하다. 아직 전달되지 않은(보류 중) incident는 이 경로로 확인할 수 없다. 현재 UI에는 이 두 연산의 호출부가 없어 영향받는 화면은 없다.

## 4. Codex에 요청하는 진입점 계약

1. **진입점 변경 불필요.** `src/index.ts`의 `studio.call` 정의는 그대로 동작한다. `studioCall` 시그니처는 바뀌지 않았다.
2. **호출 조건**: `reports.inbox`·`reports.acknowledge`는 `docket-global`(personal) 호출에서만 답한다. 요청 1회당 Jira 읽기는 고유 이슈 키 수 + 방 경로 수만큼의 `mypermissions`(최대 50건 목록 기준)이다. 사용 권한은 기존 `read:jira-work` 범위 안이고 매니페스트 변경은 필요 없다. 실사이트에서 호출량과 응답 시간은 측정하지 않았다.
3. **결정 필요**: 방 보고 안의 이슈 참조를 호출자 세션만으로 증명하는 방법(예: 호출자 본인에 한한 이슈 조회로 `canRead`를 구성). 방 근거 계약(`ChannelPorts.sources`)이 공용 진입점 소유라 손대지 않았다.
4. **결정 필요**: owner·deployment 경로의 `message:`/`run:` 참조용 `workflowAccess`(실행 원장 기반). pilot 인계 §9-3과 동일하게 미해결이다.
5. UI에 받은편지함 화면을 붙일 때 응답 필드는 `incidentId, version, eventType, severity, destination, reason, fallback, summary, at, acknowledged, taskId, rootTaskId`이며 참조·경로·소유자는 나가지 않는다.

## 5. 검증

| 명령 | 결과 |
| --- | --- |
| `node_modules/.bin/vitest.cmd run --config vitest.config.mts site-claude` | 구현 전 6건 전부 실패 확인(1건은 픽스처 오류로 실패해 픽스처를 고친 뒤 재확인하지 않음), 구현 후 6/6 통과 |
| `npm run check` | 종료 코드 0: forge pins, lint, build, node --test 381/381, vitest 159 파일 996/996, pytest 70(경고 1건) |

미실시: `npm run test:integration`(브라우저), `activation-preflight`, 실사이트 확인 전부(대화형 세션의 401/403/404 실제 응답, 프로젝트 방 경로, 호출량). 프로젝트 방 경로는 자동 테스트가 없다(개인 방만 시험).
