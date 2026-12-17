# safety-center · P05, P16, P17, P18

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/02-review/index.json을 확인한다.
- 세부 계약은 docs/AGENT_ENGINE.md, docs/DATA_MODEL.md, docs/WIREFRAMES.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- 선행 작업 [guardian](../02-review/step5.md)의 검증 요약을 확인한다. src/contracts.ts와 관련 테스트를 먼저 읽는다.
- 연동할 선행 모듈 후보는 `src/domain/guardian`, `src/domain/budget`, `ui/components`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

사건 경로, 업무·에이전트·팀·관리 영역 정지와 재개, 기존·신규 팀 정책, 일·주·월별 호출·토큰·시간·동시성·단가·예약·추정·청구·예측을 표시한다.

구현 위치 예시 `ui/safety` · 인터페이스 예시 `SafetyCenter(props)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
개인·관리자별 조회와 제어를 분리한다. 예산 경보, Guardian 비용 중복 제외, 예약까지 긴급 정지, 승인 만료 후 재개 거부를 확인한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
