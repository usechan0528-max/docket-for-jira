# Docket for Jira

**The checkout ticket is Done. Can we ship?**

Docket is a Jira Cloud app that helps teams check whether a request was actually fulfilled. It links each assessment to the original comment. Give a private AI team a single question and compare each agent’s findings in one report.

[한국어](README.ko.md) · [Try the demo](#try-the-demo) · [How it works](#how-it-works) · [Run locally](#run-locally)

![Gateway Review in Studio. The Release Manager leads a QA Engineer and a Tech Lead.](demo/team-playground.jpg)

*Gateway Review, a personal team in Studio. All screenshots are from production Jira Cloud with synthetic test data. The reviewer site ran Docket 5.49.0.*

## Follow the evidence

**PAY-32** was already Done when the team checked it. Docket found four requests to review. One comment said “Security sign-off is still required in SEC-1.” That sentence tells the team what to seek. It gives them no authority to release.

![Completion Check on PAY-32 shows Done alongside zero of four requests fulfilled.](demo/pay-32.jpg)

Expand **Evidence** and choose **Open request in Jira** to check the [original wording](demo/quote.jpg). Docket tracks workflow status, a linked reply and fulfillment separately. “I’ll send the results tomorrow” can answer a question in the thread while leaving the requested work open.

**PAY-2** had a different gap. QA had been asked for results from two gateways on either side of a five-minute timeout.

![PAY-2 asks for both gateways at 299 and 301 seconds. No reply is linked.](demo/gateway-request.jpg)

For the review, the presenter supplied three synthetic results in Messenger. The agents received that brief directly. They did not fetch Jira comments.

| Gateway | 299 seconds | 301 seconds |
| --- | --- | --- |
| A | Pass | Pass |
| B | Pass | **No result supplied** |

## One brief, three reviews

Studio shows **who reports to whom**. The Messenger confirmation shows **who reviews first**. For this assignment, the owner confirmed the route below.

| Order | Agent | Contribution |
| --- | --- | --- |
| 1 | Release Manager | Counted two results for A and one for B. |
| 2 | QA Engineer | Checked all four combinations and identified the missing B result at 301 seconds. |
| 3 | Tech Lead | Compared both findings and recommended getting the missing result before deciding whether to ship. |

![Messenger shows the Gateway Review team, the three supplied results and the original task with Check status.](demo/messenger.jpg)

The [three findings](demo/three-findings.jpg) arrived in **one private report** after **3 minutes 55 seconds** in this run. The task reached `review-required` with zero pending steps. The owner decides whether to ship. No approval was issued and no Jira field changed.

![Report inbox contains a single entry with each agent’s assessment, uncertainty and next action.](demo/report-inbox.jpg)

**A follow-up for QA**

> Please share Gateway B’s 301-second result. If it hasn’t run, when can QA run it?

## Try the demo

A Jira Cloud site administrator can use the private installation link supplied to reviewers. Select **Docket Review Desk**, choose a test site and review the permissions. Open **Docket** in Jira after installation. No personal model key or Forge CLI is required for this exercise.

### Check an issue

1. In a test project, add a comment such as “QA, please share the checkout retry results for build 4.2.” Mark the test issue Done.
2. Open **Docket → Completion Check**, read the provider notice and select **Analyze**. Compare the two statuses and expand **Evidence**. [See the example](demo/completion-check.jpg).
3. Open **Docket → Risks** and **Agent Activity** in the project. A request with no confirmed responder can need review even when **Waiting On** is empty.

### Delegate a review

1. In [My Workspace](demo/workspace.jpg), open **Studio → Release Management → Customize team**. Keep Release Manager as the AI leader, QA Engineer and Tech Lead. Remove PM and Risk Analyst from this draft. Name the team under **Optional settings**.
2. Choose **Save team draft → Publish team → Activate team → Confirm deploy**. Use a personal team with only the owner and exactly three AI agents. [Check the active team](demo/active.jpg).
3. Open **Messenger**, select the team and paste the brief below as a new message without mentions, attachments or a schedule.

```text
Review checkout release readiness. Require one result per gateway and time for A and B at 299s and 301s.
Synthetic test log (complete list of reported results)
- Gateway A | 299s | PASS
- Gateway A | 301s | PASS
- Gateway B | 299s | PASS
Count only the rows shown. Treat any unlisted combination as unknown. Release Manager, state the count and frame the decision. QA Engineer, check each combination against the log. Tech Lead, compare both findings, recommend ship or hold and give one precise follow-up. Identify uncertainty.
```

4. Choose **Delegate in order**. [Check the request, provider and order](demo/consent.jpg), then choose **Allow and delegate** once. Automatic replies can stay off.
5. Use **Check status** on the original assignment. Read **My Workspace → Report inbox** and compare the findings with the log. If delivery is unclear, reopen the room and inspect the task before sending again.

## See the project view

On a separate test project, both tracked issues were current. Both needed review because the responder was unconfirmed. The team could see exactly which requests to investigate.

![The KAN project has two analyzed issues, two review items, zero waiting requests and two activity entries.](demo/overview.jpg)

[Review the two risks](demo/risks.jpg) · [Compare then and now](demo/activity.jpg) · [Inspect analysis settings](demo/agent-settings.jpg)

## How it works

- **Jira and Forge.** React and TypeScript power four Forge Custom UI surfaces. Resolvers check the reader’s access to issues and comments before returning evidence, summaries and counts. Forge SQL stores versioned assessments and activity. Async Events carry the ordered review between steps.
- **Data sent for analysis.** The notice identifies the provider. Shared analysis can send issue text, unrestricted comments and project instructions to Anthropic. Restricted comments are excluded. OpenAI is an operator-controlled standby. External processing makes this build ineligible for Runs on Atlassian.
- **Private delegation.** With the owner’s confirmation, Claude receives the supplied request and preceding findings. This route needs an active provider window and available allowance. It cannot post comments, grant approval or make Jira changes. Other supported Jira writes require a separate user confirmation and current Jira permissions.

### What we tested

We used the reviewer link to install 5.46.0 on a clean site. We verified the updated installation and the three-agent review on **5.49.0**. The elapsed time above describes one recorded run. Model output can vary.

In a **local simulation**, Docket processed 1,000 synthetic issues across five roles, producing 5,000 rule-based decisions. Changing one issue required reprocessing only that issue. A separate recovery test resumed at the saved page and processed 120 missed issues exactly once with a mock model.

## Run locally

From the source repository, use Node.js 26.13.0, Python 3.10 or newer and Chrome.

```sh
python -m pip install -r requirements-dev.txt
npm ci
npm run test:surfaces
```

The browser checks use fixtures and a simulated Forge Bridge. For the full local suite use `npm run test:integration`. The repository’s `docs/FORGE_SETUP.md` covers live setup, and `docs/submission/REVIEWER_INSTALL.md` covers reviewer access.
