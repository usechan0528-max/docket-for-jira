# agent-team-library · P01, P02, P03, P09

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/03-studio/index.json을 확인한다.
- 세부 계약은 docs/STUDIO.md, docs/PERMISSIONS.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- Track C는 정의와 카탈로그 테스트를 즉시 시작한다. 저장·배치 전에 Track A의 [접근 계약](../01-foundation/step3.md)을 확인하고 Track B의 PM·QA 프리셋과 호환성을 검증한다. [트랙별 인계 기준](../../docs/TRACKS.md)과 src/contracts.ts를 확인한다.
- 연동할 선행 모듈 후보는 `src/forge/storage`, `src/domain/access`, `ui/release-team`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

기본 직무 11종과 Custom, 팀 템플릿 9종, 기본 스킬 57종의 정의와 직무별 장착을 등록한다. 이름 정규화와 버전 저장·비교·복원, JSON 공유·복제·가져오기·내보내기를 구현한다.

구현 위치 예시 `src/domain/library` · 인터페이스 예시 `publishDefinition(draft, expectedVersion)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
동일 직무의 다른 이름은 허용하고 공백·대소문자만 다른 이름의 동시 저장과 복제는 거절한다. 공유본에 원문·기억·인증·권한이 없고 가져온 정의는 비활성이다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
