# 4차 개발 QA 재시험

2026-12-19 KST · [결과 Excel](Docket-QA-R4-Retest.xlsx) · [180건 원자료](results.json) · [초회 결과](../README.md) · [TC 명세](../../README.md)

**초회 실패 10건과 차단 1건이 통과로 바뀌었다.** 이번에 수행한 137건은 모두 통과했다. 실모델 평가 23건과 실사이트 20건이 차단돼 출시 판정은 보류한다. 필수 P0 127건은 통과 88건, 차단 39건이다.

|담당|전체|통과|실패|차단|수행률|수행 기준 통과율|초회 대비 통과 증가|
|---|---:|---:|---:|---:|---:|---:|---:|
|A|49|38|0|11|77.6%|100%|+3|
|B|79|60|0|19|75.9%|100%|+1|
|C|52|39|0|13|75.0%|100%|+7|
|전체|180|137|0|43|76.1%|100%|+11|

로컬 133건과 현장 4건을 수행하고 남은 43건은 선행 조건을 재점검했다. 정상 47/56, 예외 52/61, 경계값 38/40, AI 품질 0/23건을 수행했다. 수행률은 수행/전체, 통과율은 통과/수행으로 집계한다. Excel의 실행 시트는 현재 결과이며 재시험 이력 시트에 초회 180건을 별도 보존했다.

## 수정 후 재현 결과

|TC|이전|현재|관찰|재현 근거|
|---|---|---|---|---|
|TC-A-007|Fail|Pass|월요일 10시 KST의 주간 위임을 저장했다. 대화와 업무 조회에서 ID·대상·담당·기한·완료 조건·원 스레드가 같고 재개 후 대기 1건이다.|test/messenger-workflow.test.ts A007 · test/personal-pages.test.tsx A007|
|TC-A-009|Fail|Pass|최초 업무 한도 2를 상속해 2단계까지 허용하고 3단계, 부모보다 긴 기한, 실행 직전 축소된 한도 위반을 거절했다.|test/runs.test.ts A009 · probes/A/probe.mjs 009|
|TC-A-020|Fail|Pass|첫 사용자의 새 ID와 Guardian 병행을 거부했다. 두 번째 사용자까지 허용하고 세 번째는 거절했다. 주체 변경 시 추가 예약 0건.|test/safety.test.ts · test/runs.test.ts · test/dispatch.test.ts · test/request-analysis.test.ts A020|
|TC-B-006|Fail|Pass|All 2명, Any 1명으로 그룹 조건 충족. Sequential 선행 승인 거절. Any에서도 Mina의 별도 확인 전 실행은 차단됐다.|test/approval-inbox.test.mjs B-006 · test/personal-pages.test.tsx · probes/B/probes.mjs 006|
|TC-C-002|Blocked|Pass|PAY 접근 회수 후 검색 1건과 일일 보고 입력은 DOC-2 BETA뿐이다. ALPHA·PAY·다른 프로젝트 노출 0건. 추가 회수 시 입력 차단.|test/studio-feed.test.ts C-002|
|TC-C-017|Fail|Pass|리더와 대체 수신자가 없으면 활동만 기록한다. 소유자 경로 지정 후 일괄 전달, Critical 긴급 경로 유지.|test/round4-report-insights.test.ts C-017 · retest/C-observed.txt|
|TC-C-024|Fail|Pass|권한 있는 합성 출처 12종의 고유 표식을 검색해 각 인용 위치를 열었다. 미승인·철회된 결정 요약은 반환되지 않았다.|test/round4-qa-studio.test.ts C024 · test/studio-host.test.ts|
|TC-C-028|Fail|Pass|수정 시 버전과 이력 증가, 낡은 버전·권한 회수 후 변경 거절. 중지 및 삭제 후 내용 보존 여부를 검사했다.|test/round4-qa-studio.test.ts C028 두 사례|
|TC-C-036|Fail|Pass|본인 동의 시 현재 5건·이전 4건과 원본 ID, UTC 기간·필터·갱신 시각을 확인했다. 타 사용자와 동의 철회 시 정보 없음.|test/round4-report-insights.test.ts C-036 · test/ui-verification.test.tsx|
|TC-C-046|Fail|Pass|네 생성 경로 모두 입력 4개를 치환하고 권한·출력을 표시했다. 저장 후 다른 프로젝트로 시험해도 실행·추가 권한 0건.|test/round4-qa-studio.test.ts C046|
|TC-C-047|Fail|Pass|12종 모두 출처·버전·인용이 일치했다. 외부 자료는 모의 서버 조회, PDF·DOCX·Excel은 위치가 있는 추출 JSON을 사용했다.|test/round4-qa-studio.test.ts C047 · probes/C/probe.mjs|

### 판정 기준 및 적용 범위

- A-009는 최초 업무에 깊이 2를 명시했다. 설정하지 않은 기존 업무는 기본 상한 3을 유지한다. A-020은 사용자 한도 1과 모델 병행 한도 2를 적용해 새 ID, Guardian 및 실행 전 주체 변경을 점검했다. A-007은 명시적 주간 명령, 다음 기한, 원 스레드와 일시 정지·재개를 검증했다. 이후 주차의 무인 자동 실행과 실제 게시를 검증한 것은 아니다.
- B-006은 [권한 기준](../../../PERMISSIONS.md)에 따라 그룹 승인과 요청자 필수 확인을 독립 검사한다. 초회 검사는 Any 그룹 충족을 전체 승인으로 간주했다. 기존 필수 확인을 유지하고 두 상태를 UI에 구분해 표시했다. B-026은 [A03·A21](../../../ACCEPTANCE.md)에 맞춰 철회 뒤 재검토로 명세를 정정했다. 발언자·인용을 대조한 모의 시험만 통과했다.
- C-002는 SQLite 배치, 일일 보고, 검색 및 모델 입력 준비까지 확인했다. 실제 Forge 주기 실행은 별도다. C-024·047은 Jira·Confluence·승인 자료에 서버 조회 모의를 사용했다. PDF·DOCX·Excel은 인용 위치를 포함한 추출 JSON을 사용했다. 네이티브 파일 업로드는 검증하지 않았다. Confluence 실조회에는 현재 매니페스트에 없는 읽기 권한이 필요하다. C-046은 사용자가 입력한 예시로 네 종류의 초안을 시험했다.

## 브랜치별 자동화

각 트랙의 독립 버전에서 `npm run test:integration`을 실행했다. 이 명령에는 `npm run check`가 포함된다. A의 기존 통합 이력 위에 이번 B·C 수정을 병합하지 않았다. 세 트랙의 공통 검사는 중복 집계하지 않는다.

|트랙|브랜치|초회 → 재시험|Node|Vitest|pytest|브라우저|
|---|---|---|---:|---:|---:|---|
|A|codex/round-4-a|28c8b67 → 9b5f57d|308|473|70|통과|
|B|codex/round-4-b|5df2092 → 6b95c95|309|451|70|통과|
|C|codex/round-4-c|437d5c2 → 4a687a4|307|453|70|통과|

- A는 다른 작업자의 미커밋 모델 변경을 제외하기 위해 git archive와 독립 의존성 설치로 위 SHA를 재검증했다. [A 보완 검사](../probes/A/README.md)와 [인수 회귀 37건](legacy.txt)을 실행했다. 인수 회귀의 직접 게시 검사는 합성 Jira 전용이다. A08은 A 빌드의 test 폴더에서 [입력 파일](../probes/A08.mjs)을 `node --input-type=module`로 실행했다.
- [B 보완 검사](../probes/B/README.md)는 7+2건 통과했다. C는 4차 브라우저 검사도 별도 통과했다. C의 빌드 루트에서 `node ../../round-4-qa/JIRA/docs/qa/results/probes/C/probe.mjs`로 [관찰값](C-observed.txt)과 SQLite 등 27건의 결과를 확인할 수 있다.
- pytest는 각 트랙에서 경고 1건을 출력했다. 추가 검사 수치는 위 자동화 건수에 합산하지 않는다. TC는 기존 테스트와 보완 검사의 관찰 항목을 기준으로 대조했다. JSON의 test 경로는 해당 트랙, probes 및 retest 경로는 QA의 docs/qa/results 기준이다. QA 루트에서 `node docs/qa/results/retest/verify.mjs`로 ID, 초회 대비 변경, 증빙과 집계를 검사한다.

## 실사이트

Forge CLI에서 두 설치 모두 development 주 버전 3, Up-to-date로 확인했다. 이번 작업은 재배포 없이 기존 배포본을 검사했다. 단일 관리자로 KAN-1과 DD-1을 수동 분석하고 일시 정지·재개 후 양쪽 설정을 Enabled · automatic으로 복원해 재조회했다. Jira 상태와 원문은 변경하지 않았다. 프로젝트 화면과 이슈 패널에서 자기 키와 동일한 판정을 확인했다. KAN-2는 held, DD-2는 pending으로 표시됐다. 백그라운드 읽기 권한 부여 및 실모델 호출은 하지 않았다.

|TC|판정|양쪽 사이트 관찰 또는 남은 조건|
|---|---|---|
|TC-A-033|Pass|KAN-1·DD-1 각각 자기 키와 No explicit requests, 대기 0건. 개인 업무 QA 1 / Dev 0. 규칙 전용 분석.|
|TC-B-020|Blocked|양쪽 대기 0건. KAN-2는 held, DD-2는 pending으로 대기 요청 1건의 판정·근거 비교가 불가능하다.|
|TC-B-021|Pass|수동 분석 후 양쪽 요청 0건, Jira 상태 유지. 정지 후 재개하고 Enabled · automatic 복원·재조회.|
|TC-B-024|Blocked|제한 댓글과 권한이 다른 두 번째 계정이 없어 회수 후 노출을 확인할 수 없다.|
|TC-C-042|Pass|두 사이트 모두 배치 0개에서 Channels match saved deployments. 교차 채널이나 실행 흔적 없음.|
|TC-C-043|Pass|새로고침 전후 My Tasks가 QA 1건, Dev 0건으로 유지됐다.|
|TC-C-M01|Blocked|PM·QA 프리셋은 보이나 독립 계정 간 팀과 대화 격리는 확인 불가.|
|TC-A-M02|Blocked|실제 QA 검토와 PM 종합에 필요한 모델 실행 승인과 시험 팀이 없다.|
|TC-B-M03|Blocked|단건 수동 분석·정지·재개 확인. 대량 탐색과 실패·예산 보류를 일으킬 전용 데이터가 없다.|
|TC-B-M04|Blocked|규칙 적용 전후를 비교할 QA 링크 요청과 공유 규칙 변경용 환경이 없다.|
|TC-B-M05|Blocked|재조회 시 KAN-2 held, DD-2 pending. 텍스트 해석 완료와 승인·철회 근거가 확인되지 않았다.|
|TC-C-M06|Blocked|대기 세 탭은 모두 비어 있어 응답자와 기한 정렬을 확인할 수 없다.|
|TC-B-M07|Blocked|양쪽 모두 No visible activity. 판정·철회·규칙 변경 이력이 필요하다.|
|TC-B-M08|Blocked|후속 초안 대상 요청과 요청자 외 계정이 없어 복사 제한을 비교할 수 없다.|
|TC-B-M09|Blocked|두 번째 계정과 제한 댓글·권한 회수 시험이 보류됐다.|
|TC-A-M10|Blocked|이미 설치된 두 사이트만 있어 심사자 신규 설치 및 복구 절차는 미확인.|
|TC-A-T01|Blocked|두 환경 모두 설치 상태다. 신규 사이트에서 안내만으로 설치하는 과정은 미확인.|
|TC-C-T02|Blocked|타 사용자 팀과 대화를 직접 조회할 별도 권한 계정이 없다.|
|TC-A-T03|Blocked|실모델 위임과 QA 중단·중복 호출 시험을 위한 승인 및 시험 팀이 없다.|
|TC-B-T04|Blocked|KAN-2 댓글·DD-2 설명 변경은 단일 작성자이며 판정 보류. 별도 작성자·해석기 필요.|
|TC-B-T05|Blocked|비관리자 계정 및 규칙 변경·복원용 프로젝트가 없다.|
|TC-A-T06|Blocked|정지·재개는 확인. 25건 이상 이슈와 역순·유실 이벤트를 제어할 환경이 없다.|
|TC-B-T07|Blocked|제한 댓글, 권한 회수용 계정과 모델 입력 추적 환경이 없다.|
|TC-C-T08|Blocked|추가 합성 이슈의 승인·철회 해석이 보류되어 유효한 요청과 초안이 없다.|

## 실모델 품질 평가

합성 입력의 외부 전송 범위, 모델·버전, 단가 및 총 지출 상한이 확정되면 승인된 환경에서 같은 조건으로 TC별 새 대화 3회씩 평가한다. 채점 대상은 최소 69개 응답이다. 모델 키만으로는 허가나 예산이 성립하지 않는다. 모의 응답을 점수에 포함하지 않았다.

- A · TC-A-006, TC-A-011, TC-A-016, TC-A-022, TC-A-028, TC-A-034
- B · TC-B-010, TC-B-018, TC-B-019, TC-B-026, TC-B-027, TC-B-028, TC-B-036, TC-B-037
- C · TC-C-004, TC-C-009, TC-C-014, TC-C-018, TC-C-023, TC-C-027, TC-C-031, TC-C-035, TC-C-039

실사이트 후속 검증은 계정·설치별 권한과 예산이 적용된 프로젝트 해석기 배포본, 역할이 다른 계정과 제한 댓글, 전용 규칙 변경 및 다량 이벤트 재현 환경, 신규 설치 환경과 독립 검증자가 필요하다. 추가 계정 확인은 기존 보류 지시를 유지한다.
