# 공유 프로젝트 근거의 제한 댓글 검증

2026-12-19 · `codex/access-claude` · 기준 `efba44d2735e4dad4b2aaa0dc0119aa2a4209534` · 단계 02-review/project-runtime (P14, P19). 단계 상태는 변경하지 않았다.

## 판정

로컬 회귀 통과, **실사이트 미검증**. 결함 1건을 재현한 뒤 수정했다. 나머지 경로는 기존 동작이 올바르므로 회귀 테스트만 추가했다. 범위 밖 잔여 문제 4건은 아래 계약으로 Codex에 넘긴다. 모든 시험은 가짜 Jira와 가짜 모델만 사용했다. Forge·사이트 접근, 실제 데이터, 유료 호출, 푸시·병합·배포는 없었다.

## 변경 범위

| 파일 | 내용 |
|---|---|
| `src/forge/project/runtime.ts` | 분석 시 새로 읽은 근거와 대조해 더 이상 공유할 수 없는 출처를 인용한 재사용 해석을 삭제 |
| `test/access-claude-restricted-evidence.test.ts` | 신규 11건 |
| `docs/handoff/access-claude.md` | 이 문서 |

`project-evidence.ts`, `shared-evidence.ts`, `evidence.ts`, `issue-facts.ts`는 수정하지 않았다. UI·승인·Studio·워크플로·공용 진입점·저장소·공용 테스트·매니페스트·의존성은 건드리지 않았다.

## 재현한 결함

공개 댓글이 제한으로 바뀌거나 삭제되면 재분석 후 결과 레코드에서는 인용문이 사라졌다. 그러나 재사용 해석 캐시(`project-interpretations-v1`, 이슈당 최근 2건)에는 그 댓글의 인용문·작성자·멘션이 계속 저장됐다. 화면에는 노출되지 않지만 TEAM_AGENT의 "이전 파생 결과를 즉시 무효화"에 어긋나는 보존이다.

- 수정 전: 런타임 단위 시험과 `projectHost` 경유 SQLite 덤프 시험 2건 실패. 덤프에 `LATER-MARK`가 남았다.
- 수정 후: 두 시험 통과. 제한·삭제·전체 제한·예산 보류 네 경우 모두 캐시에서 사라진다. 아직 공유 가능한 해석은 유지되어 시각만 바뀐 갱신에는 모델을 다시 호출하지 않는다.
- 저장소에서 복원한 캐시 항목이 손상돼 검사할 수 없으면 함께 버린다.

## 사례와 결과

공개 댓글 1건, 역할 제한 1건, 그룹 제한 1건에 서로 다른 합성 표식·작성자·멘션·링크를 넣고 권한자(제한 댓글을 받는 관리자)와 일반 열람자를 비교했다.

| 사례 | 결과 |
|---|---|
| 권한자·일반 열람자의 근거 수집 (1·2·100건 페이지) | 완전히 동일. 제한 댓글의 ID·본문·작성자·멘션·링크·가시성 값 없음 |
| 관리자가 실행한 공유 분석 | 프롬프트, 모델 입력, 예산 추정, 요청 수, 인용, 활동, 갱신 신호, 저장 레코드가 제한 댓글이 없는 사이트와 일치 |
| 제한 댓글 추가·수정·삭제 (이슈 시각만 변경) | 모델 호출·예산 예약·갱신 신호 각 1회 유지. 저장 레코드 불변. 두 열람자 조회 결과 불변 |
| 공개 → 제한 전환 | 재분석 전 두 열람자 모두 빈 결과. 재분석 후 해당 요청·인용 없음 |
| 가시성 값이 null·문자열·0·false | 수집 미완료. 공개 댓글 포함 아무 출처도 내보내지 않고 모델 호출 0회 |
| 가시성이 빈 객체·배열·미지 유형, jsdPublic이 true가 아닌 값 | 해당 댓글만 제외. 결과는 대조군과 동일 |
| 부분 페이지 10종 (429, 500, 총계 증감, 빈 페이지, 중복, 오프셋 오류, 초과, 형식 오류) | 출처 0건, 미완료. 기존 결과를 대체하지 않고 해당 열람자에게만 빈 결과. 복구 후 추가 호출 없이 원상태 |
| 불확정 권한 (이슈·댓글·재확인 단계의 401·403·404, 429·5xx) | 닫힌 쪽으로 실패. 한 열람자의 실패가 공유 레코드를 지우거나 바꾸지 않음 |
| 이슈 열람권 상실 | 조회 결과가 분석한 적 없는 프로젝트와 동일. 다른 열람자는 영향 없음. 복구 후 모델 호출 없이 복원 |

## 실행 명령

```sh
npm ci --no-audit --no-fund
npx vitest run --config vitest.config.mts test/access-claude-restricted-evidence.test.ts
npm run check
```

- 집중 시험: 수정 전 11건 중 2건 실패(위 결함), 수정 후 11건 통과.
- `npm run check` 종료 코드 0. Node 389건, Vitest 160개 파일 1,007건, pytest 70건과 기존 경고 1건.
- 초안 단계의 나머지 실패는 시험 코드 오류였다. 결함으로 집계하지 않았다.

## 검수

`.claude/commands/review.md`와 security-audit을 데이터 격리 범위로 적용했다. 대상은 `runtime.ts`의 추가 17줄·수정 1줄과 신규 시험이다.

- 삭제만 하므로 새 읽기·쓰기 경로나 권한 상승이 없다. 완전한 수집에서만 동작해 불완전한 읽기가 캐시를 지우지 못한다.
- 공개 댓글은 모든 열람자에게 같으므로 다른 열람자의 유효한 캐시를 잘못 지우지 않는다.
- 캐시 키는 출처 ID와 판본만 담는다. 삭제는 재사용 기회만 줄이며 결과 정확도에 영향이 없다.

## Codex에 넘기는 계약

이번 범위 밖이라 수정하지 않았다. 1번은 로컬에서 직접 관찰했고 2–4번은 코드 경로를 읽어 확인했다.

1. **활동 기록의 존재 신호** (`src/forge/project/surfaces.ts`, project-surfaces). 제한으로 바뀐 댓글의 요청 이력이 일반 열람자의 Agent Activity에 `31/comment:905#0`의 requested·removed 행으로 남는다. 본문은 없으나 댓글 ID와 요청이 있었다는 사실이 드러난다. `createProjectRuntime.activity()`는 이미 아래 조건으로 걸러낸다.

   ```ts
   type ShownActivity = (row: ActivityRow, current: StoredResult) => boolean;
   // row.resultVersion === current.resultVersion &&
   //   current.assessment.requests.some(r => r.id === row.requestId)
   ```

2. **401 처리** (`project-evidence.ts`와 공용 시험 `project-evidence.test.ts`). 인증 불확정인 401이 403·404와 같이 `unavailable`이 된다. 배경 경로는 `allowRemove: true`라 공유 결과를 삭제한다. 제안은 아래 값을 추가하고 런타임이 이 값에서 삭제 없이 중단하게 하는 것이다. 기존 공용 시험이 현재 동작을 고정하고 있어 손대지 않았다.

   ```ts
   type IssueFetch = /* 기존 */ | { kind: "indeterminate" };
   ```

3. **재분석 전 저장 결과** (`ResultStore`, 저장소). 수동 모드·일시 중지·예산 보류 동안에는 옛 결과 레코드에 제한된 인용문이 저장된 채 남는다. 조회 시 판본 대조로 숨겨지지만 저장소에서 지울 수단이 없다.

   ```ts
   interface ResultStore { withhold(issueId: string, expectedResultVersion: number): Promise<CommitResult>; }
   ```

4. **열린 화면과 승인** (UI, 승인 제품 코드). 갱신 신호는 확정 시에만 나간다. 제한 전환 후 재분석이 없으면 열린 탭은 다음 조회까지 옛 인용문을 보여 준다. 승인 근거도 실행 직전 같은 기준으로 재확인해야 한다.

   ```ts
   interface RefreshSignal { projectId: string; resultVersion: number | null; reason: "committed" | "withheld"; }
   type EvidenceStillShareable = (ref: { sourceId: string; revision: string }, fresh: IssueFacts) => boolean;
   // shareableSources(fresh).some(s => s.id === ref.sourceId && s.revision === ref.revision)
   ```

## 남은 위험

- Jira가 제한 댓글에 `visibility`를 생략하는 응답은 공개와 구별할 수 없다. 실제 사이트의 역할·그룹 제한과 서비스 데스크 내부 댓글에서 확인해야 한다.
- 제한 댓글도 이슈 `updated`를 움직인다. 자동 모드에서는 재확인 전까지, 수동 모드에서는 다음 실행까지 결과가 대기 상태로 보인다. Jira 자체가 같은 시각을 일반 열람자에게 보여 주므로 새 신호는 아니다.
- 페이지 사이에 댓글이 삭제·추가되면 마지막 이슈 재확인의 `updated` 비교에 의존한다. 삭제가 `updated`를 움직이지 않는 사이트가 있는지 미확인이다.
- 실제 이벤트 수신, 오프라인 asUser, 두 계정 실측(M·T 항목)은 Codex의 실사이트 검증 범위다. 이 문서의 결과는 로컬 증빙이며 실환경 인수로 볼 수 없다.
