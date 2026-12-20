# Docket for Jira

**결제 이슈는 Done입니다. 지금 출시해도 될까요?**

Docket은 Jira Cloud에서 댓글로 요청한 일이 실제로 이행됐는지 확인하는 앱입니다. 판단 근거가 된 원문으로 바로 이동할 수 있습니다. 개인 AI 팀에 검토를 맡기면 세 에이전트의 판단을 한 보고서에서 비교할 수 있습니다.

[English](README.md) · [직접 시연하기](#직접-시연하기) · [작동 원리](#작동-원리) · [로컬 실행](#로컬-실행)

![Studio에서 Release Manager 아래에 QA Engineer와 Tech Lead를 배치한 Gateway Review 팀](demo/team-playground.jpg)

*Studio에서 구성한 개인 팀 Gateway Review입니다. 모든 화면은 합성 데이터를 사용한 Jira Cloud 운영 사이트에서 캡처했습니다. 독립 설치한 심사용 사이트의 버전은 5.49.0입니다.*

## Jira에서 찾은 미해결 요청

**PAY-32**는 이미 Done이었습니다. Docket에서 확인해 보니 검토가 필요한 요청이 네 건 남아 있었습니다. 보안 관련 댓글에는 “Security sign-off is still required in SEC-1.”이라고 적혀 있었습니다. 이 문장을 근거로 보안 승인이 필요하다는 사실은 알 수 있지만, 누군가 승인했다는 결론을 내릴 수는 없습니다.

![PAY-32의 Jira 상태는 Done이지만 Docket에서는 네 건 모두 검토가 필요하다.](demo/pay-32.jpg)

**Evidence → Open request in Jira**에서 [근거가 된 문장](demo/quote.jpg)을 확인할 수 있습니다. Docket은 Jira 상태, 회신 여부, 요청 이행 여부를 따로 판단합니다. “내일 결과를 보내겠습니다”라는 답글이 있어도 요청한 결과는 아직 도착하지 않았습니다.

**PAY-2**에서는 QA에게 5분 제한 시간 직전과 직후에 두 결제 게이트웨이를 시험해 달라고 요청했습니다.

![PAY-2의 299초와 301초 시험 요청에는 연결된 회신이 없다.](demo/gateway-request.jpg)

시연자는 합성 시험 결과 세 건을 Messenger에 직접 입력했습니다. 이 위임 과정에서 에이전트가 Jira 댓글을 따로 가져오지는 않았습니다.

| 게이트웨이 | 299초 | 301초 |
| --- | --- | --- |
| A | 통과 | 통과 |
| B | 통과 | **결과 미제공** |

## 한 번의 요청으로 세 명이 검토하는 과정

Studio에서는 **누구에게 보고하는지**를 설정합니다. Messenger에서는 **누가 어떤 순서로 검토하는지**를 확인합니다. 이번 업무는 소유자가 아래 순서로 위임했습니다.

| 순서 | 에이전트 | 실제 검토 내용 |
| --- | --- | --- |
| 1 | Release Manager | A 두 건, B 한 건으로 결과를 집계했습니다. |
| 2 | QA Engineer | 네 가지 조합을 대조해 B의 301초 시험 결과가 빠졌음을 확인했습니다. |
| 3 | Tech Lead | 앞선 두 판단을 비교하고 누락된 결과를 확보한 뒤 출시를 결정하자고 권고했습니다. |

![Messenger에서 Gateway Review 팀, 입력한 시험 기록 세 건과 원래 업무의 Check status 버튼을 확인할 수 있다.](demo/messenger.jpg)

이번 시연에서는 위임에 동의한 뒤 **3분 55초** 만에 [세 검토 의견](demo/three-findings.jpg)이 **비공개 보고서 한 건**으로 도착했습니다. 남은 처리 단계는 0건이고 업무는 사용자 검토 대기(`review-required`) 상태였습니다. 출시 결정은 담당자에게 남았고 승인 처리나 Jira 변경은 없었습니다.

![개인 Report inbox에 역할별 판단과 불확실성, 다음 행동이 통합된 보고서가 도착했다.](demo/report-inbox.jpg)

**담당자가 QA에 보낼 수 있는 후속 질문**

> 게이트웨이 B의 301초 시험 결과를 공유해 주세요. 아직 실행하지 않았다면 언제 시험할 수 있을까요?

## 직접 시연하기

Jira Cloud 사이트 관리자가 심사용 비공개 설치 링크에서 **Docket Review Desk**를 선택합니다. 테스트 사이트를 지정하고 요청 권한을 확인해 설치하면 Jira에서는 **Docket**이라는 이름으로 표시됩니다. 심사용 설치에는 개인 모델 키나 Forge CLI가 필요하지 않습니다.

### 이슈에서 요청 확인하기

1. 테스트 이슈에 “QA, please share the checkout retry results for build 4.2.”라는 댓글을 남기고 이슈를 Done으로 변경합니다.
2. **Docket → Completion Check**에서 전송 안내를 읽고 **Analyze**를 누릅니다. 두 상태를 비교하고 **Evidence**를 펼칩니다. [실제 예시 보기](demo/completion-check.jpg)
3. 프로젝트의 **Docket → Risks**와 **Agent Activity**를 엽니다. 응답할 사람을 특정할 수 없는 요청은 **Waiting On**이 비어 있어도 검토 대상으로 남을 수 있습니다.

### 개인 팀에 검토 맡기기

1. [My Workspace](demo/workspace.jpg)에서 **Studio → Release Management → Customize team**을 엽니다. Release Manager를 AI 팀장으로 두고 QA Engineer와 Tech Lead를 유지합니다. 초안에서 PM과 Risk Analyst를 빼고 **Optional settings**에서 팀 이름을 입력합니다.
2. **Save team draft → Publish team → Activate team → Confirm deploy** 순서로 진행합니다. 소유자 외에 다른 사용자가 없고 AI 에이전트가 정확히 세 명인 개인 팀을 사용합니다. [활성화 상태 보기](demo/active.jpg)
3. **Messenger**에서 해당 팀을 선택합니다. 멘션, 첨부 파일, 예약 발송 없이 아래 원문을 새 메시지로 붙여 넣습니다.

```text
Review checkout release readiness. Require one result per gateway and time for A and B at 299s and 301s.
Synthetic test log (complete list of reported results)
- Gateway A | 299s | PASS
- Gateway A | 301s | PASS
- Gateway B | 299s | PASS
Count only the rows shown. Treat any unlisted combination as unknown. Release Manager, state the count and frame the decision. QA Engineer, check each combination against the log. Tech Lead, compare both findings, recommend ship or hold and give one precise follow-up. Identify uncertainty.
```

4. **Delegate in order**를 누르고 [요청 내용과 모델 제공자, 검토 순서](demo/consent.jpg)를 확인한 뒤 **Allow and delegate**를 한 번 누릅니다. 일반 자동 답변은 꺼져 있어도 됩니다.
5. 원래 업무의 **Check status**에서 진행 상황을 확인합니다. **My Workspace → Report inbox**의 결과를 시험 기록과 대조합니다. 전송 여부가 불분명하면 다시 보내기 전에 대화방을 열어 원래 업무를 확인합니다.

## 프로젝트에서 함께 확인하기

별도 테스트 프로젝트에서는 추적 중인 이슈 두 건이 모두 최신 상태였습니다. 두 요청 모두 응답할 사람이 명확하지 않아 검토 대상으로 표시됐습니다. 분석이 최신인 상태에서도 확인해야 할 업무가 남을 수 있습니다.

![KAN 프로젝트에서 이슈 두 건의 분석이 완료됐고 검토 두 건과 활동 두 건이 표시된다.](demo/overview.jpg)

[검토할 요청 두 건](demo/risks.jpg) · [최초 판단과 현재 상태 비교](demo/activity.jpg) · [분석 설정과 처리 현황](demo/agent-settings.jpg)

## 작동 원리

- **Jira와 Forge**에서 React와 TypeScript로 만든 네 가지 화면을 제공합니다. 서버는 이슈와 댓글을 읽을 권한을 확인한 뒤 근거, 요약, 건수를 반환합니다. Forge SQL에 판단과 활동을 버전별로 저장하며, Async Events를 통해 다음 에이전트에 업무를 전달합니다.
- **공유 분석**은 화면에 표시된 모델 제공자에게 이슈 본문, 공개 범위가 제한되지 않은 댓글과 프로젝트 지침을 전송할 수 있습니다. 제한 댓글은 공유 분석에서 제외합니다. 현재 제공자는 Anthropic이고 OpenAI는 운영자가 전환할 수 있는 예비 제공자입니다. 외부 처리를 사용해 Runs on Atlassian 대상에서 제외됩니다.
- **개인 위임**은 소유자가 동의한 요청과 앞 단계의 검토 의견을 Claude에 전달합니다. 이용 가능 기간과 사용 한도가 적용됩니다. 이 경로에서는 댓글 게시, 승인 처리, Jira 변경이 일어나지 않습니다. 별도 Jira 쓰기 작업에는 사용자 확인과 현재 Jira 권한이 필요합니다.

### 검증 범위

심사용 링크로 새 사이트에 5.46.0을 설치한 뒤 **5.49.0**으로 업데이트된 상태에서 세 에이전트의 순차 위임을 확인했습니다. 앞에 적은 소요 시간은 시연 한 건에서 측정한 값입니다. 모델의 해석은 실행마다 달라질 수 있습니다.

**로컬 모의 시험**에서는 합성 이슈 1,000개를 다섯 역할로 처리해 규칙 기반 판단 5,000건을 완료했습니다. 이슈 한 건을 수정하면 그 건만 다시 처리했습니다. 별도의 복구 시험에서는 저장해 둔 페이지부터 재개해 누락된 이슈 120개를 모의 모델로 각각 한 번씩 처리했습니다.

## 로컬 실행

소스 저장소에서 Node.js 26.13.0, Python 3.10 이상, Chrome을 사용합니다.

```sh
python -m pip install -r requirements-dev.txt
npm ci
npm run test:surfaces
```

브라우저 검사는 테스트 데이터와 모의 Forge Bridge로 실행합니다. 전체 로컬 검사는 `npm run test:integration`을 사용합니다. 실제 환경 구성은 저장소의 `docs/FORGE_SETUP.md`에, 심사용 설치 절차는 `docs/submission/REVIEWER_INSTALL.md`에 있습니다.
