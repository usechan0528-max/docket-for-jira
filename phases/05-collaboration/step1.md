# delegation · P04, P05, P06, P07, P12, P13, P16, P17, P19

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/05-collaboration/index.json을 확인한다.
- 세부 계약은 docs/AGENT_ENGINE.md, docs/WORKSPACE.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [messenger](../05-collaboration/step0.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/runs`, `src/domain/routing`, `ui/tasks`, `ui/messenger`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

대화·My Tasks에서 지원·부분·전체·모니터링 요청을 생성한다. 담당·기한·반복·완료 조건·보고 위치를 지정해 순차·병렬·검토·토론·반응형을 선택하고 일시 정지·회수·재배정·재시도와 검토를 연결한다.

구현 위치 예시 `src/domain/delegation` · 인터페이스 예시 `delegateTask(task, route, limits)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

## 인수 기준
대화·업무 ID와 최초 한도가 일치한다. 수정 2회, 부분 실패, 순환 차단, 명시적 완료 조건을 시험한다. 기본 Review Required에서 AI 완료가 개인 완료나 Jira 변경을 일으키지 않는다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
