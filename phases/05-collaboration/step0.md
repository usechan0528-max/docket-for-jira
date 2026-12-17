# messenger · P01, P02, P05, P06, P07

## 준비

- AGENTS.md, docs/PRD.md, docs/SPEC.md, docs/DELIVERY.md, docs/ARCHITECTURE.md, docs/ADR.md, phases/05-collaboration/index.json을 확인한다.
- 세부 계약은 docs/AGENT_ENGINE.md, docs/WIREFRAMES.md에서 확인한다. 시험 번호는 docs/MVP_PRD.md와 docs/ACCEPTANCE.md를 따른다.
- Track A는 [실행 엔진](../01-foundation/step8.md) 이후 대화 모듈을 준비한다. 연동 전 B의 팀방·승인함과 C의 배치 계약을 확인한다. [트랙별 인계 기준](../../docs/TRACKS.md)과 src/contracts.ts를 확인한다.
- 연동할 선행 모듈 후보는 `ui/release-team`, `src/domain/deployments`, `ui/approvals`이다. 경로가 달라졌다면 인계된 실제 파일을 사용한다.

## 작업

배치 DM·팀 상설방·주제 스레드·프로젝트 공용방에 그룹·리더·전체 멘션, 첨부·인용·답글·고정·검색·선택 전달·예약, 명령 13종의 라우팅을 연결한다. 후속 모듈이 없는 명령은 실행하지 않는다.

구현 위치 예시 `ui/messenger` · 인터페이스 예시 `sendMessage(roomId, threadId, input)`

기존 계약을 우선 재사용하고 실제 산출물 경로를 인계한다.

화면 구현과 검수에 design-taste-frontend, docs/DESIGN_SYSTEM.md, docs/UI_GUIDE.md를 적용한다.

## 인수 기준
3열 화면에서 Summary·Progress·Detailed와 왼쪽 정렬을 검증한다. 재접속·방 변경 시 초안과 자료가 섞이지 않는다. 사람 간 DM과 팀 간 자동 전달을 막고 수신권을 재확인한다.

## 검증 절차

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트는 가짜 Jira·모델·시계를 사용한다. 실제 설치와 외부 호출 결과는 따로 기록한다.

```sh
npm run check
```

빌드·대상 역할·입력·예상값·실제값·미검증 항목을 남긴다. .claude/commands/harness.md에 따라 해당 작업의 결과만 기록한다.
