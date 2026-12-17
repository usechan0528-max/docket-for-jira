# Track C Handoff — AI Studio, Skills, Knowledge & Memory, Insights, Coach, Overview

브랜치: `codex/track-c` · 공통 기준 커밋: `b1d1ba4` · Track A(`4821e70`) 및 Track B(`196d538`) 통합 반영

## 1. 구현 산출물 요약

### 도메인 & 서비스 (`src/domain/`, `src/forge/`)
- `src/domain/library/` — 11종 기본 직무 + `Custom`, 9종 팀 템플릿(`TEAM-01`~`TEAM-09`) + `Release Review Team` 프리셋, 57종 기본 스킬(`S01`~`S09`), 4종 생성(템플릿·자연어·빈 양식·복제), 이름 정규화 및 동시 중복 차단, 불변 게시/버전 비교/비파괴 복원, AI 15명 정원·프로젝트당 공용 팀 1개 검증, allowlist 기반 비밀/권한/개인정보 제거 및 비활성 가져오기
- `src/domain/deployments/` — 개인 다중 팀(0+ 프로젝트, 자동 추가 금지), 동시성 포함 프로젝트당 공용 팀 1개 제한, 교차 배치 격리, 에이전트 재사용, AI 15명 정원(AI 리더 포함·사람 제외·다중 그룹 1회 집계), 단일 단계 그룹, 배치별 오버라이드·JQL 필터, 해제 시 예약/실행 중단 및 ACL 이력 필터
- `src/domain/routing/` — 3종 리더십 모드, 5종 리더 권한 프리셋(`Manager` 기본, 실행 권한 우회 불가 교집합), `A`~`D` 자율성(`B` 기본), `Advisor`/`Reviewer`, 사전 허용 백업 담당자(승인권 승계 불가), 수명주기/실행 상태 분리, 우선순위 라우팅, 팀 간 위임 차단, 리더 교체 시 승인 승계 차단
- `src/domain/playground/` — `StudioBuilderSession`(Quick/Advanced, 30초/1분 목표 계측) 및 무부작용 `previewDeployment`(운영 쓰기·위임·알림·장기 기억 저장 0건, 실모델 시험 시 공용 P17 예산 연동)
- `src/domain/skills/` — 57종 실행 가능 기본 스킬 정의(`catalogSkills.ts`), `validateSkill`(20단계·깊이 3·순환·임의 코드·스키마 검증), `Save as skill` 변수화, 30일 3회 반복 제안, 20개 장착 상한, 구독/회수/독립 복제, JSON/`SKILL.md` 교환, `executeSkill`
- `src/domain/knowledge/` — 10종 자료 + Live/Pinned + 안전 문서 파서(Markdown/TXT/CSV/Confluence 매크로·스크립트 제거) + ACL 선필터 + 프롬프트 주입 비신뢰 태깅 + 충돌 보존 + Pinned 포함 회수 즉시 무효화
- `src/domain/memory/` — Working/Conversation/Long-term 3계층 분리, 매회 승인, 30일 3회·하루 1회·거절 후 30일 쿨다운, `agent_common` 식별자 차단, 개인↔공용 전송 차단, 영구 삭제 파기, 기억 없이 재실행
- `src/domain/insights/`, `src/domain/coach/`, `src/domain/overview/` — 동의 기반 30일 비교·시간 구간 합집합·표본 부족 시 절감 생략·순위 미생성, 5종 코칭(`Balanced` 주 3회)·방해 금지·수락 시 자동 변경 0건·Markdown/CSV/PDF 내보내기, 개인/프로젝트 Overview 분리·계정별 위젯 설정·13종 슬래시 명령
- `src/domain/studio-bridge.ts` & `src/forge/studio-resolvers.ts` — Track A `parseIdentity`·`RevisionStore`·`budget`·`safety`·`runs`·`messenger` 및 Track B `ProjectReviewService` 실연동 브리지 + `docs/API_SPEC.md` Track C 전체 Resolver 계약
- `src/domain/verification/` — Phase 07 `verifySurfaces` 및 `evaluateSubmissionReadiness`

### React + ADS UI (`ui/`)
- `ui/studio/StudioView.tsx`, `ui/skills/SkillsView.tsx`, `ui/knowledge/KnowledgeMemoryView.tsx`, `ui/coach/CoachView.tsx`, `ui/overview/OverviewView.tsx` (각 ADS `--ds-*` 토큰 전용 CSS 포함)

## 2. Track A / Track B 인계 사항

1. **Track A 통합 요청**: `src/index.ts`에 `StudioResolverService` 핸들러 등록 및 `ui/shell/App.tsx`의 전역/프로젝트 탭 라우팅에 Track C 5개 뷰 마운트 (`manifest.yml`, `package.json`, `src/index.ts`, `ui/shell/App.tsx`는 Track A 소유 경계 준수 위해 미수정).
2. **Track B 연동 요청**: `04-workspace`(개인 업무·시간 기록·승인함) 완료 시 `WorkSampleItem` 및 `OverviewDataInput` 실피드 연결, `02-review/step3`에서 `RELEASE_REVIEW_TEAM_PRESET` 호환 재확인.

## 3. 남은 실환경·제출 전 항목 (Phase 07)

- 실제 Jira 개발 사이트 배포 후 두 번째 환경에서 설치·권한별 동작·`@forge/llm` 실제 비용 측정 및 T09 사용성 측정(첫 사용자 5명 중 4명 30초 목표)
- 최종 제출 직전 프로젝트 Markdown 문서 일괄 영문화 및 심사자용 5분 미만 YouTube 시연 영상 확인 (사용자 명시적 승인 없이 외부 제출 금지)
