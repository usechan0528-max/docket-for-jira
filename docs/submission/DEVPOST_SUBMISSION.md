# Docket for Jira

## Elevator pitch

Jira says Done. Did QA actually sign off? Docket tracks open requests in Jira comments and shows the exact words behind each decision.

## Project story

### Inspiration

Imagine you’re about to ship a checkout fix. The issue is Done. The release manager asked for test results, and the QA engineer replied. Would you ship?

Now read the reply.

> I’ll send them tomorrow.

That one sentence changes the release decision. The engineer acknowledged the request, but the team still needs the results. We built Docket so the person making the call can spot that gap without rereading the entire thread.

### What it does

Docket gives each request its own history inside Jira. Open **Completion Check** on an issue to compare the Jira status with Docket’s assessment. You can see who was asked, what they were asked to deliver, and which words support the assessment.

Suppose the engineer follows up with “All 12 checkout retry tests passed, with no duplicate charges.” That answers the request for results. If the release manager also asked for approval to ship, that second request stays open. And if a reviewer approves and later withdraws approval, the team needs to see the withdrawal before it acts.

**Waiting On** brings those open requests together across a project. A release lead can start with the outstanding item, inspect its evidence, and decide whom to follow up with. The reviewer build leaves Jira comments and workflow status unchanged.

### How we built it

We built Docket on Atlassian Forge with React, TypeScript, and Custom UI. The issue panel, project page, project settings, and personal workspace share the same request assessment logic.

When a reviewer selects OpenAI or Anthropic, the model proposes requests and links them to evidence in the conversation. Server-side rules check the source revision, the quoted text, and who replied. We keep the Jira status, the presence of a reply, and fulfillment separate so that a plausible summary cannot stand in for approval.

Forge SQL stores versioned assessments. Async Events and scheduled triggers handle background work when a project enables it. Before showing a result, Docket checks what the current reader can access. That check covers the counts as well as the quotes.

### Challenges we ran into

One of our most useful test replies was “No QA results are provided.” An early build treated it as fulfillment. The reply named exactly the item we were looking for and explicitly said it was missing.

We changed the extraction instructions, added a regression check, and replayed the example on two development sites. Both sites showed **waiting**. On the site that had marked the request fulfilled, the activity log showed it reopening. Other wording can still trip up a model, which is why the original quote belongs next to the assessment.

### Accomplishments we’re proud of

We made a change of mind visible. An approval can be withdrawn while an issue stays Done and the request is already under review. Docket records that withdrawal in **Agent Activity** even when the overall status does not move. A release lead can see what changed and why another review is needed.

### What we learned

A count can reveal private information. Hiding an inaccessible comment still leaves a problem if a dashboard tells someone that one more approval exists. We learned to filter the evidence for the person reading it before calculating what the interface should show.

### What’s next

We want to test more handoffs across languages, especially replies that deliver only part of a request. We also want to measure how quickly a first-time reviewer can find the missing evidence and make the right release decision.

## Built with

Atlassian Forge, Jira Cloud, Forge Custom UI, Forge Bridge, Forge SQL, Async Events, Jira REST API, React, TypeScript, Node.js, Atlassian Design System, OpenAI, Anthropic.

## Try it out

Use a Jira Cloud test site with synthetic data. A site admin can install **Docket Review Desk** from the supplied link. Review the permissions and external data transfer notice first. The reviewer build uses operator-managed credentials.

1. Create a Jira issue titled **Verify checkout retries for release 2.8**. Mention a teammate and ask for the QA results.
2. Have that teammate reply, “I’ll send them tomorrow.” Mark the issue Done in Jira.
3. Open **Completion Check**. Choose **Analyze with OpenAI** or **Analyze with Claude (Anthropic)** to send the shared issue text, unrestricted comments, and project instructions to that provider.
4. Expand **Evidence**. Look for an outstanding request alongside the Done status. The promise alone should not close it.
5. Have the same teammate reply, “All 12 checkout retry tests passed, with no duplicate charges.” Run the check again. Compare the supporting quotes. The evidence has changed while the Jira status has stayed the same.

[Full walkthrough and data handling](https://github.com/usechan0528-max/docket-for-jira#try-it-in-jira)

---

## Submission worksheet

*For the submitter. Copy the sections above into the corresponding Devpost fields. Keep these operational notes out of the project story.*

| Field | Entry |
| --- | --- |
| Track | Apps for Software Teams |
| Track fit | Release managers, engineers, and QA reviewers can verify a handoff directly in the Jira issue where the team discussed it. |
| Forge app ID | `ari:cloud:ecosystem::app/60fb820c-42f0-4d80-81e2-486a7f08744f` |
| Project repository | [Docket for Jira](https://github.com/usechan0528-max/docket-for-jira) |
| Reviewer build | Production 4.2.0, Git tag `v0.1.0-rc.1`. Recheck the version if a fix ships. |
| Installation | [PENDING: Confirm independent installation and a live response from each provider. Paste the signed distribution link directly into the reviewer field.] |
| Video | [PENDING: Add the public, under-five-minute recording of the installed app.] |
| Project start | [PENDING: Confirm the exact start date with the entrant.] |

### Prior work and AI development tools

An earlier standalone concept is documented in [PRODUCT_PLAN.md](../../PRODUCT_PLAN.md) and [the v0.2 plan](../PRD_v0.2.md). For Codegeist 2026, we rebuilt the experience as a Jira Cloud app on Forge, including the Jira entry points, evidence checks, permission handling, and shared analysis.

We used OpenAI Codex, Anthropic Claude, and Gemini under human direction for architecture review, TypeScript and React implementation, regression tests, and browser verification. The runtime model choices are separate from these development tools.

### Technical disclosure and verification notes

- The reviewer build requests `read:jira-work`, `storage:app`, and `write:jira-work`. Project administrators must confirm each Jira change with their own permissions. The signed installation link belongs in the submission form only.
- Forge stores the operator’s `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` as encrypted variables. Model traffic goes to `https://api.openai.com` or `https://api.anthropic.com` with no silent provider fallback. The Forge budget service receives accounting metadata. External processing makes the app ineligible for Runs on Atlassian.
- Development build 3.19.0 predates this reviewer package. Its results cannot establish that a fresh installation works. The five-person usability study (T09) is excluded. Do not claim measured time savings.
- **Forge feedback.** During development, a rejected queue push was difficult to diagnose without exposing issue content. A stable error code and the name of the invalid field would make it easier to diagnose delivery failures safely.
- [Candidate test record](../qa/results/submission-rc-20261220.md) · [Release checklist](RELEASE_CHECKLIST.md)
