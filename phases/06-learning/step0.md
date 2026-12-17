# skills · P03, P05, P09, P16, P17

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/06-learning/index.json을 확인한다.
- 세부 계약은 docs/STUDIO.md, docs/API_SPEC.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- Track C는 [Playground](../03-studio/step3.md) 이후 제작기를 준비한다. 실제 업무 추출에는 Track A의 [Messenger](../05-collaboration/step0.md)를 사용한다. [트랙별 인계 기준](../../docs/TRACKS.md)과 src/contracts.ts를 확인한다.
- 연동할 선행 모듈 후보는 `src/domain/library`, `ui/studio`, `ui/messenger`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

Instruction·Action·Workflow를 Simple·Advanced에서 제작한다. 57종 카탈로그, 직접·템플릿·자연어·완료 업무 추출, 30일 3회 반복 제안, 변수·입출력 스키마·단계 블록과 시험 실행을 연결한다.

구현 위치 예시 `ui/skills` · 인터페이스 예시 `validateSkill(definition, bindings)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
20단계와 깊이 3까지 허용하고 초과·순환·임의 코드·스키마 불일치를 거부한다. Save as skill에서 개인 값을 변수화하고 소유자 검토 전 배포하지 않는다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
