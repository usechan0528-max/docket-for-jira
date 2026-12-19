# Round 6.1 Product Completion 인계 — Studio · Skills · Knowledge · Memory · Insights

- **브랜치**: `codex/round-6-product` · 시작 기준 `f464d6b` · Round 6 커밋은 그대로 보존(재설정·리베이스·병합 없음)
- **범위**: `03-studio`, `06-learning` 제품 모듈의 UI·도메인·전용 Forge 처리기·전용 테스트
- **검증 구분**: 이 문서의 "로컬 검증"은 가짜 Jira·가짜 모델·합성 자료 기준이다. 실사이트 수용은 한 건도 수행하지 않았다.
- **외부 지출**: USD 0. 실제 API 호출·유료 모델·배포·게시·푸시·병합 없음.

## 1. 통합 담당에게 요청하는 변경

### 1-1. PDF 원문 추출 의존성 (P10)

제품 코드는 파서를 주입받는 구조로 이미 준비했다(`ui/knowledge/pdfText.ts`의 `registerPdfParser`, `ui/knowledge/fileIntake.ts`).
파서가 등록되지 않은 현재 상태에서는 `.pdf`를 거절하고 기존 "위치가 있는 추출 JSON" 경로만 받는다.
정규식 기반 PDF 해석은 구현하지 않았다.

**권장 의존성**

| 항목 | 값 |
|---|---|
| 패키지 | `pdfjs-dist@6.5.438` (Apache-2.0), `dependencies`에 정확한 버전으로 고정 |
| 선택 의존성 | `@napi-rs/canvas`는 Node 렌더링 전용이라 브라우저 번들에 필요 없음. 설치 시 `--omit=optional` 가능 |
| 엔진 | Node `>=22.13 \|\| >=24` — 저장소 `engines`와 충돌 없음 |
| 번들 증가 | `build/pdf.min.mjs` 463 KB(gzip 134 KB) + `build/pdf.worker.min.mjs` 1,242 KB(gzip 371 KB). 아래 로더는 PDF를 고를 때만 내려받는다 |
| CJK 글꼴 표 | 일부 한·중·일 PDF는 `cmaps/`(약 1,140 KB)가 있어야 글자가 나온다. 1차 반영에서는 제외하고 누락 시 "선택 가능한 글자가 없음"으로 거절된다 |

**추가할 파일 한 개와 한 줄** (의존성이 없어 이 브랜치에서는 컴파일할 수 없으므로 넣지 않았다)

```ts
// ui/knowledge/pdfLoader.ts
import { registerPdfParser } from "./pdfText";

registerPdfParser(async data => {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerPort ??= new Worker(
    new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
  return pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
});
```

```ts
// ui/knowledge/ConnectedKnowledgeMemory.tsx 맨 위
import "./pdfLoader";
```

**설정과 CSP**

- 워커는 Vite가 같은 출처의 정적 파일로 내보낸다(`new URL(..., import.meta.url)`). `blob:` 워커를 쓰지 않으므로 `manifest.yml`의 `permissions.content.scripts` 변경은 요청하지 않는다.
- 워커 파일에는 `eval`/`new Function` 경로가 2곳 있다. `isEvalSupported: false`로 사용하지 않게 했다. `unsafe-eval` 허용은 요청하지 않는다.
- 외부 요청 없음. 글꼴·CMap·표준 글꼴 URL을 설정하지 않으며 `permissions.external` 변경이 없다.
- **미검증**: Forge Custom UI에서 같은 출처 모듈 워커가 실제로 뜨는지는 실사이트에서 확인하지 못했다.
- **대안**: 워커가 막히면 `unpdf@3.1.0`(MIT, 의존성 0)으로 바꾼다. 워커 없이 본 스레드에서 해석하며 단일 청크 1,412 KB(gzip 425 KB)다. 로더의 본문만 `const { getDocumentProxy } = await import("unpdf"); return getDocumentProxy(data);`로 교체하면 된다. 큰 파일에서 화면이 잠깐 멈출 수 있다.
- 두 패키지 모두 임시 폴더에서 합성 3쪽 PDF로 확인했다: `numPages`, `getPage(n).getTextContent()`의 `items[{str,hasEOL}]`, `destroy()`가 어댑터가 쓰는 형태와 일치했고 손상 파일은 예외로 끝났다.

**반영 후 동작(이미 구현·단위 검증됨)**: 쪽마다 한 구획으로 `{page:n}` 위치를 달아 인용한다. 5 MB·500쪽·40,000자 상한, 암호 PDF·글자 없는 스캔본·손상 파일은 사유와 함께 거절한다. 링크·스크립트·양식·주석은 읽지 않으며 추출문은 인용 자료로만 다룬다.

### 1-2. Confluence 읽기 범위 (P10)

`src/forge/studio-source-reader.ts`는 Confluence 참조에 항상 `null`을 돌려주고 화면 선택지는 비활성이다. Jira 전용 매니페스트에 Confluence 읽기 범위가 없기 때문이다.
필요 변경: `manifest.yml`에 `read:page:confluence`(또는 `read:confluence-content.all`) 추가 후, 같은 파일에 `api.asUser().requestConfluence(route\`/wiki/api/v2/pages/${id}?body-format=storage\`)` 분기 추가. 응답은 기존 `connectDocument`의 매크로·스크립트 제거 경로로 넘기면 된다. 범위가 추가되면 제품 쪽 분기와 테스트는 이 트랙에서 작성할 수 있다.

### 1-3. 공용 영역 파일에 넣은 추가분 — 확인 요청

`ui/shell/StudioRoutes.tsx`의 `studioClient`에 새 작업 이름을 연결하는 줄만 추가했다(기존 줄 변경은 `listMemoryState` 한 줄: 두 번째 인자 `agentId` 전달). 화면 구조·경로·다른 담당 파일은 건드리지 않았다.
추가된 작업: `skills.update|delete|agents|mount|share|shared|subscribe|clone|subscriptions|repin|unsubscribe|completed|extract|suggestions|suggestion`, `memory.agents|enable`, `studio.edit|duplicate|versions|restore|members|remove|redeploy`.

`src/forge/studio-host.ts`는 읽기 작업 목록에 `"studio.versions"` 한 항목만 더했다(공용 범위에서 관리자 권한 없이 버전 비교를 읽기 위함).

### 1-4. 통합 시 알아야 할 동작 변경

| 변경 | 이전 | 이후 |
|---|---|---|
| Live 참조의 원문이 바뀜 | 목록·검색에서 조용히 사라지고 화면에서 지울 수도 없었다 | 현재 읽을 수 있는 최신본으로 교체하고 이전 본은 저장소에서 제거. 옛 인용은 `stale` |
| Pinned 참조의 원문이 바뀜 | 위와 같음 | 목록에 `stale`로 남고 검색·열기·인용에서 제외. 사용자가 끊거나 다시 연결 |
| 기억 이력 | 수정만 기록 | 승인·수정·비활성·재활성·삭제 기록. `test/round4-qa-studio.test.ts` 기대값 2곳 갱신 |
| `coach.feedback` 응답 | 항상 `null` | 수락으로 기억 제안이 생기면 `{memoryProposal}` |
| 실패·취소된 파일 가져오기 | 이전 내용 유지 | 이전 파일 내용 제거, 연결 버튼 비활성. `test/round6-ui-verification.mjs` 기대값 갱신 |

## 2. 요구사항별 상태

상태 표기: **구현·로컬 검증** / **차단**(선행 조건 필요) / **실사이트 미검증**(모든 항목 공통).

### P03 에이전트·팀 구성

| 요구 | 구현 경로 | 로컬 검증 |
|---|---|---|
| 템플릿으로 생성·게시 | 기존 `studio.save`·`studio.publish` | 기존 테스트 |
| 이름·목표·지침·보고 형식 수정 | `studio.edit` → `studio-definition-journeys.ts` → `changeDefinitions` | `round61-studio-definitions` 1, Chrome |
| 같은 직무 두 에이전트가 서로 다른 지침 유지 | 위와 같음 | 같은 테스트 |
| 이름 중복 금지(대소문자·공백 무시) | `nameTaken` | 수정·복제 모두 거절 확인 |
| 복제 | `studio.duplicate` (미게시 초안으로 시작) | 테스트 2, Chrome |
| 버전 비교·복원 | `studio.versions`, `studio.restore` | 테스트 2, Chrome |
| 팀에 배치·제거, AI 15명 상한 | `studio.members` | 테스트 3·4, Chrome |
| 삭제 | `studio.remove` (팀에 배치된 에이전트·배포 중인 팀은 거절, 버전·기억까지 제거) | 테스트 5·8, Chrome |
| 재배치 | `studio.redeploy` (게시된 새 버전만) | 테스트 6, `round61-studio-ui` |
| 수정으로 권한·자율성 확대 금지 | `patch` 스키마가 해당 필드를 받지 않음 | 테스트 1 |

**남은 공백**: 스킬은 Skills 화면에서 장착한다(정의의 기본 스킬 목록 편집 없음). 권한 프리셋·자율성·모델 등급·보고 경로·일정은 화면에서 바꿀 수 없다(권한 확대 경로라 공용 정책 검토가 먼저 필요). 자연어 생성·빈 정의 생성은 도메인에만 있고 실행 경로가 없다. 팀 그룹 편집 없음. 재배치하면 참여자 권한은 유지되고 리더십은 게시된 팀 정의를 따른다(배포에서만 바꾼 리더 설정은 이어지지 않는다).

### P04 리더십

| 요구 | 구현 경로 | 로컬 검증 |
|---|---|---|
| 사용자·AI·무리더 전환 | `studio.leadership` | `round61-leadership-insights` 1 |
| AI 리더는 현재 AI 구성원으로 명시 | 저장소 검증 | 같은 테스트(미지정·없는 ID·사람 거절) |
| 리더가 팀에서 빠지면 사용자에게 복귀 | `studio.members` → 재배치 | 테스트 2, Chrome |
| 개인·공용 경계 | `liveOperation` 범위 검사 | 테스트 3 |

실제 위임 분배·보고 수신 동작은 05-collaboration 소관이며 이 라운드에서 다루지 않았다.

### P09 스킬

| 요구 | 구현 경로 | 로컬 검증 |
|---|---|---|
| 수동 작성·저장 전 입력·권한·결과 미리보기 | `ConnectedSkills` 미리보기 관문 → `skills.previewDraft` → `skills.create` | `round61-skills-ui` |
| 자연어 설명으로 초안 생성 | `skills.create`의 `origin: natural_language` (규칙 기반, 모델 미호출) | 기존 Round 6 테스트 |
| 수정(새 초안 버전)·재게시·삭제 | `skills.update`·`skills.delete` | `round61-skill-journeys` 1 |
| 여러 에이전트에 장착, 배치 추가분 포함 20개 상한 | `skills.agents`·`skills.mount` | 테스트 2·3, Chrome |
| 개인·지정 구성원·프로젝트 공유 | `skills.share` | 테스트 4·5·6 |
| 버전 구독과 독립 복제 구분, 회수·낡은 버전 처리 | `skills.subscribe`·`clone`·`repin`·`unsubscribe` | 테스트 4·6 |
| 설치가 권한을 늘리지 않음 | 구독·복제본은 실행 권한 없이 생성 | 테스트 4 |
| 완료 업무에서 절차 추출, 변수화 | `skills.completed`·`skills.extract` | 테스트 7 |
| 반복 절차 제안과 사용자 승인 | `skills.suggestions`·`skills.suggestion` | 테스트 8 |

**남은 공백**: 지정 구성원 공유는 Atlassian 계정 ID를 직접 입력한다(사용자 선택기 없음). 배치 추가 스킬(`extraSkills`)을 설정하는 실행 경로가 없다(있는 값은 상한에 반영). 장착한 스킬을 실제 에이전트 실행이 읽는 연결은 공용 실행 엔진 소관이다. 추출은 업무 제목만 쓴다(메모는 의도적으로 보관하지 않음). 자연어 스킬 생성은 규칙 기반 초안이며 모델을 호출하지 않는다.

### P10 지침·지식

| 요구 | 구현 경로 | 로컬 검증 |
|---|---|---|
| Jira 이슈·댓글·변경 이력·승인된 결정 요약·직접 작성 지식 | `knowledge.connect` → `studio-references.ts` | `round61-knowledge-sources` 1 |
| 접근권 상실 시 본문·건수·인용 숨김, 복구 시 재표시 | `readableDocuments` (읽을 때마다 재검사) | 테스트 2 |
| 원문 개정 | Live 추종, Pinned는 stale 표시 | 테스트 3·4 (이번에 고친 결함) |
| 승인 철회·삭제·회수 후 잔존 본문 없음 | `knowledge.disconnect` | 테스트 5 |
| 자료 속 지시문은 실행하지 않음 | `untrustedData` 표시, 연결이 기억·스킬을 만들지 않음 | 테스트 6 |
| Markdown·TXT·CSV·DOCX·XLSX 파일 | `ui/knowledge/fileIntake.ts` | `round6-knowledge-intake`, Chrome |
| 파일 선택·교체·취소·실패·늦게 도착한 결과 | `ui/knowledge/intakeSession.ts` | `round61-knowledge-intake` 9건 |
| PDF 원문 | 어댑터 준비됨 | **차단**: 1-1 의존성 |
| Confluence | — | **차단**: 1-2 범위 |

### P11 기억

| 요구 | 구현 경로 | 로컬 검증 |
|---|---|---|
| 사용자 지시로 생성(승인 전 미저장) | `memory.propose` → `memory.decide` | `round61-memory-lifecycle` |
| 에이전트 제안은 승인 필요 | 코치 제안 수락 → `proposeAgentMemory`(대기 상태만) | 테스트 8·9 |
| 프로젝트 전용·에이전트 공통 선택, 모호하면 프로젝트 전용 | `memory.decide` 기본값, 공통은 화면에서 별도 확인 | 테스트 4, `round61-memory-ui`, Chrome |
| 조회·수정·비활성·재활성·삭제·이력 | `memory.list|edit|disable|enable|delete` | 테스트 1, Chrome |
| 삭제된 기억의 부활 방지 | 본문 삭제, 같은 패턴 재제안 차단 | 테스트 2 |
| 공통 기억에 식별자·원문 유입 방지 | 이슈 키·메일·멘션·링크·계정 ID·UUID·긴 숫자·인용문·500자 초과 거절 | 테스트 5, Chrome |
| 조회·적용 시 현재 접근권 확인 | 프로젝트 기억은 `browse` 재검사 | 테스트 3, Chrome |
| 에이전트별 기억, 타인 에이전트 거절 | `memory.agents` | 테스트 6 |
| 개인 설정과 팀 정정 분리 | 공용 범위에서 `memory.*` 전부 거절 | 테스트 7 |

**남은 공백**: 자유 문장 속 사람 이름은 형식으로 구분할 수 없어 기계적으로 막지 못한다(공통 승인 확인 문구로 안내). 사용자 정정의 반복 관찰(`recordPatternObservation`)을 호출하는 실행 경로는 대화 엔진 소관이라 연결하지 않았다. 승인된 기억을 실제 에이전트 실행에 주입하는 연결도 공용 엔진 소관이다. 만료일 지정 화면 없음.

### P15 Work Insights

| 요구 | 구현 경로 | 로컬 검증 |
|---|---|---|
| 동의 전·철회 후·타인에게 결과 없음 | `insights.get`·`insights.consent` | `round61-leadership-insights` 5 |
| 관찰과 근거 표본 표시 | `planCoaching` | 같은 테스트 |
| 수락만으로 기억·권한 변경 없음 | `coach.feedback` | `round61-memory-lifecycle` 8 |
| 철회 후 코치 설정·내보내기·제안 중단 | 같은 경로 | 테스트 5, `round61-memory-lifecycle` 9 |
| 업무 피드 장애 시 이전 수치 미표시 | `liveCoach` | 테스트 6 |
| 불러오는 중·빈 상태·오류·권한 없음 화면 | 각 Connected 화면 | `round61-studio-ui` 5, Chrome(접근 상실 후 재시도) |

## 3. 검증 명령과 결과

| 명령 | 결과 |
|---|---|
| `npm run check` | 통과(exit 0): forge-pins, 타입 검사 2종, 빌드, `node --test` 343건, vitest 103파일 606건, pytest 70건 |
| `node test/round61-ui-verification.mjs` | 통과 — 로컬 Chrome, 실제 `liveOperation`을 메모리 저장소에 연결, Jira는 스텁 |
| `node test/round6-ui-verification.mjs` | 통과 — 파일 가져오기 화면 |

Chrome 확인 내용: 에이전트 수정→버전 비교→복원→복제(중복 이름 거절), 팀 배치→AI 리더 제거 시 사용자 복귀, 배치된 에이전트 삭제 거절, 기억 제안→프로젝트 전용 승인→비활성→재활성과 이력, 공통 범위 확인 대화상자와 식별자 거절, 프로젝트 접근 상실 시 오류 화면과 재시도, 스킬을 두 에이전트에 장착, 1200·768·480·320px 가로 넘침 없음, 페이지 오류 0건.

## 4. 실사이트에서 확인해야 할 항목

1. Forge Custom UI에서 PDF 모듈 워커 기동 여부와 CSP 위반 로그(1-1 반영 후).
2. 실제 Jira 이슈·댓글·변경 이력 연결과 권한 회수(프로젝트 권한 제거, 댓글 공개 범위 변경) 후 목록·검색·인용 소거.
3. 실제 승인 건의 결정 요약 연결과 승인 만료·철회 반영.
4. 계정 두 개로 스킬 지정 공유·프로젝트 공유·구독·회수.
5. 프로젝트 관리자·일반 구성원 계정으로 공용 Studio 수정·재배치 권한.
6. 실제 업무 피드 기준 Work Insights 동의·철회와 코치 제안 수락 후 기억 제안 표시.
7. Forge 저장소 크기 한도에서 버전 이력이 긴 정의의 저장(이력 개수 상한은 두지 않았다).

## 5. 독립 검수 결과

기준 `f464d6b`부터의 `src`·`ui` 변경 전체를 별도 검수자가 읽기 전용으로 검토했다. 범위 경계·권한 우회는 발견되지 않았다.

| 발견 | 심각도 | 처리 |
|---|---|---|
| Live 참조 갱신이 진행 중일 때 끊은 출처가 되살아날 수 있음 | 중 | 수정. 조건부 교체 `refreshDocument` · `round61-knowledge-sources` 7 |
| 재배치가 버전을 원자적으로 확인하지 않아 방금 해제한 팀이 되살아날 수 있음 | 중·저 | 수정. 저장소에서 `expectedPreviousVersion` 확인 · `round61-studio-definitions` 9 |
| 재배치 시 공용 팀 참여자 권한이 기본값으로 초기화됨 | 중·저 | 수정. 기존 참여자 유지 · 같은 테스트 |
| 에이전트 삭제 후 기억 삭제가 실패하면 본문이 남음 | 중·저 | 수정. 기억을 먼저 지움 |
| 같은 스킬 ID를 두 소유자가 공유하면 옛 방식 참조가 다른 소유자 것을 가리킬 수 있음 | 저 | 수정. 모호한 참조 거절 · `round61-skill-journeys` 10 |
| 반복 절차 제안 수락이 두 번의 쓰기라 실패 후 재시도 시 초안이 중복될 수 있음 | 저 | **미수정**. 중복 초안은 사용자가 삭제 가능 |
| 정의 삭제와 동시 배치 사이의 경합(서로 다른 저장 자원) | 저 | **미수정**. 두 자원을 묶는 공용 저장 계층 변경이 필요 |
