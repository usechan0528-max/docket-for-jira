# 사이트 작업 통합과 전체 로컬 회귀

2026-12-19 · `codex/site-integration` · 공통 기준 `4132158` → [Codex](site-codex.md) `e64a1f0`, [Claude](site-claude.md) `01cd027`, [Gemini](../qa/results/site-local/README.md) `a107fe5` → 병합 `2c6dc61` → 검증 코드 `4183308`. 검수 범위는 기준 대비 20개 파일이다.

## 판정

로컬 회귀 통과. **출시 보류**. [PRD 5절](../PRD.md)과 [인수 표](../SPEC.md)는 동일 빌드의 실환경 증빙이 더 필요하다. Dev에서 실제 설치한 코드는 `7b0f83f`다. 조회자로 전환한 뒤 프로젝트에서 제거하면 다음 탐색에서 접근이 차단됐고 구성원 복원 후 재진입했다. 열린 화면의 기존 정보는 다음 탐색 전까지 남았다. 이 시험에 새 개인 보고함은 포함되지 않았다. 이번 통합에서 배포·실제 Jira 변경·유료 호출·푸시는 하지 않았다.

## 재현과 결과

- `test/round61-ui-verification.mjs`에서 가짜 skills.agents 응답을 150ms 늦추자 두 에이전트가 표시되는지 확인하는 단언이 실패했다. 두 번째 체크박스가 보인 후 목록과 실제 장착 결과를 모두 검사하도록 수정했다. 지연 조건은 유지했다.
- `npm run test:integration` 종료 코드 0. 내부 `npm run check`에서 타입·빌드, Node 389건, Vitest 996건, pytest 70건 통과. 합계 1,455건과 브라우저 8종 통과. 기존 Vite 빌드 경고와 anyio의 pytest 폐기 예정 API 경고가 있다.
- [A01–A37 기존 매핑](../qa/results/closure-local/acceptance-matrix.json)의 request-engine, project-surfaces, project-runtime, jira-actions 네 파일 90건과 final-local- 보조 파일 5개 37건을 재실행해 통과했다. 위 합계에 포함된다. 매핑은 P14 중심이며 실사이트 판정으로 전환하지 않았다.
- 별도 브라우저 검사도 통과했다. claude-ui-browser, site-gemini-skills-readiness(대기 전 3회 중 2회 실패 재현, 대기 후 5/5), pilot-gemini-waiting-on-landmark(10개 조합·접근 회수·오류 0건), finish-local-browser-rehearsal(5단계·화면 10장·측정 32건). 생성물은 임시 폴더에 분리했다.
- 제출 자료 validate-package 349건과 validate-narration 통과. site-gemini-evidence-validator는 빈 양식의 구조만 확인했다. M01–M10과 T01–T08의 새 통합 빌드 실측 18건은 남아 있다. T09는 제외한다.
- `node scripts/activation-preflight.mjs` 오프라인 오류 0건. liveReady=false, writesDisabled=true, guardianDisabled=true. `scripts/forge-stage.mjs`의 기본 패키지는 시험용 전송을 차단한다. `src/forge/studio-report-access.ts`는 호출자·설치·현재 근거를 확인한다. 수신 확인은 Jira 변경 승인을 부여하지 않는다.

## P01–P19 잔여 작업

[기존 통합 검수](../CLOSURE_INTEGRATION_REVIEW.md)와 [직전 통합](pilot-integration.md)을 이번 변경과 대조했다. 주된 다음 작업으로 분류한 결과 검증 중심 9개, 구현·연결과 검증이 필요한 항목 10개다. 난이도와 공수는 서로 다르다. 단계 상태는 41개 중 완료 12개, 차단 14개, 대기 15개로 유지했다.

| 범위 | 우선 작업 | 남은 인수 조건 |
|---|---|---|
| P01–P03 | 검증 | 팀 재배치·동시 생성·신규 멤버 동의·이전 프로젝트 정보 격리를 다중 계정으로 확인 |
| P04–P05 | 연결 | 리더 변경과 승인 근거·실행자 권한을 연결하고 변경 후 자동 실행과 중복 처리가 없는지 확인 |
| P06–P07 | 검증 | 비공개 대화 격리, 반복·재위임 시 최초 업무 한도와 중지·재개 전파 확인 |
| P08 | 연결 | 개인 받은편지함 UI, 프로젝트 방의 이슈와 메시지·실행 근거 확인, 전달 실패 재시도와 수신권 회수 검증 |
| P09 | 검증 | 구독 철회·고정 버전·재귀 방지·장착 한도 확인 |
| P10 | 연결 | 원격 출처 본문과 인용, 배경 실행의 접근 철회·재동기화 검증 |
| P11–P12 | 검증 | 기억의 프로젝트 경계·삭제 반영, 개인 업무 네 보기의 중복 집계와 권한 확인 |
| P13 | 연결 | AI 차단 후 파생 결과 무효화, 개인 업무 전환과 미확정 결과 복구·중복 방지 확인 |
| P14 | 검증 | 제한 댓글·삭제·누락 이벤트·기존 탭과 과거 링크·판정 및 활동 버전 확인 |
| P15 | 연결 | 접근 불가 요청의 집계 제외, 요청 근거·기한 변경 이력과 코칭 동의 철회 확인 |
| P16–P17 | 연결 | 공통 중지와 한도 적용, 병렬 예약·미확정 비용·알림·실제 청구 대조 |
| P18 | 연결 | 실제 사건과 검토 모델 연결 후 Off/Observe 비교. 정상·확정 위반 0회, 동일 모호 사건 버전당 최대 1회 |
| P19 | 연결 | 실제 큐의 권한별 재사용·체크포인트 복구 계측. 1,000건·5개 역할, 모델 호출 0회, 변경 1건만 재처리 확인 |

같은 코드의 독립 설치 두 곳에서 읽기 전용 시험을 먼저 마친다. 승인된 쓰기 시험과 비용 대조는 분리한다. 출시 전 사용자 과업 비교, 설치 링크, 영문 설명과 실제 화면 영상, 선택 Rovo 여부도 확정한다.
