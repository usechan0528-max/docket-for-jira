# Docket for Jira

**Which requests are still open on a Jira issue marked Done?**

A release manager asks for the checkout test results. The QA engineer replies, “I’ll send them tomorrow.” The issue moves to Done. At the release meeting, someone still has to ask where the results are.

Docket brings that question into Jira Cloud. **Completion Check** shows the Jira status beside a separate assessment of each request. Expand **Evidence** to read the words behind a decision. Open **Waiting On** to see which requests need a follow-up across the project.

[Try it in Jira](#try-it-in-jira) · [How it works](#how-it-works) · [Run locally](#run-locally) · [Submission notes](docs/submission/DEVPOST_SUBMISSION.md)

## Try it in Jira

The Codegeist reviewer build appears as **Docket Review Desk** on the Atlassian installation page. Use a test site and synthetic issues. The reviewer build reads Jira data and stores assessments in Forge. During the judging window, project administrators can preview and confirm Jira changes. Each change runs with the administrator's own Jira permissions.

1. **Install the app.** As a Jira Cloud site admin, open the installation link supplied with the submission. Choose **Get app**, select the test site, and review the requested permissions and external domains before installing. The reviewer build uses operator-managed model credentials. Reviewers do not need the Forge CLI or an API key.
2. **Create a test issue.** Give it the summary `Verify checkout retries for release 2.8`. In a comment, use Jira’s mention picker to select a teammate and ask, “Please share the QA results for checkout retries in 2.8.”
3. **Add a promise.** Have the mentioned teammate reply, “I’ll send them tomorrow.” Move the issue to **Done** using Jira’s own controls.
4. **Run the check.** Open **Completion Check** on the issue. Read the transfer notice, then choose **Analyze with OpenAI** or **Analyze with Claude (Anthropic)**. Selecting a provider sends content for analysis. See [Data and permissions](#data-and-permissions) before continuing.
5. **Inspect the result.** Compare **Jira status** with **Docket assessment**. Expand **Evidence** under the request. Look for **Reply linked** alongside **waiting**. The teammate answered, but the results are still due.
6. **Change the evidence.** Have the same teammate add “Checkout retries for 2.8 passed all 12 tests, with no duplicate charges.” Analyze again. Check whether Docket now identifies the results as delivered. Jira should still say Done.

### What to look for

| What the teammate says | What the reviewer should check |
| --- | --- |
| “I’ll send them tomorrow.” | The reply is a promise. The results are still outstanding. |
| “No QA results are provided.” | The teammate explicitly says the requested item is missing. The request should stay open. |
| “Checkout retries for 2.8 passed all 12 tests, with no duplicate charges.” | The reply supplies the requested result. It does not grant release approval. |

For a separate approval request, try an explicit approval followed by “I withdraw my approval.” Look for a request to review the decision again. These are expected outcomes for the exercise. Model interpretations can vary, so compare the quoted evidence with the original thread.

### Where to go next

| In Jira | Use Docket to |
| --- | --- |
| Issue → **Completion Check** | Inspect one request, its responder, and the supporting quotes. |
| Project → **Docket** | Find outstanding requests in **Waiting On** and review changes in **Agent Activity**. |
| Apps → **Docket** | Review personal work in **My Tasks** and **Approval Inbox**. Explore team roles in **Studio**. |
| Project settings → **Docket** | As a project admin, review analysis scope, pause processing, or withdraw background access. |

New reviewer projects start with manual analysis. If the model buttons are missing, check the installed build and the operator’s review window. If analysis is unavailable, check issue access, project settings, and the remaining review budget. A missing assessment is never evidence of approval.

## How it works

Docket tracks three questions independently. What is the Jira workflow status? Did someone reply to this request? Does the reply actually supply what was requested?

The React Custom UI calls TypeScript resolvers through Forge Bridge. The server reads authorized Jira content and asks the selected model to identify requests and candidate evidence. Domain code checks the cited source, revision, and responder before applying the request rules. A withdrawn approval or conflicting evidence can send an item back for review.

Project analysis shares a versioned result across team views. Forge SQL stores state. Async Events and scheduled triggers support background work where authorized. Each view checks the reader’s access before returning evidence, summaries, or counts.

- [Request assessment rules](src/domain/requests/) and [regression cases](test/request-engine.test.mjs)
- [Forge modules and permissions](manifest.yml) and [reviewer packaging](scripts/forge-package.mjs)
- [Architecture](docs/ARCHITECTURE.md), [product specification](docs/SPEC.md), and [acceptance criteria](docs/ACCEPTANCE.md)

## Data and permissions

- Choosing a model authorizes sending shared issue text, unrestricted comments, and project instructions to that provider. Authorized project members can see the resulting assessment. Restricted comments are excluded from shared analysis.
- The reviewer package supports OpenAI GPT-6.2 Sol and Anthropic Claude Opus 5.5. A Forge budget service checks usage across installations. It receives accounting metadata, not the issue text.
- The review window and spending limits can stop new calls. Docket does not silently switch providers. This build uses external processing and is ineligible for Runs on Atlassian.
- Personal work and project work have separate access boundaries. A model cannot publish a reply. In **Approval Inbox → Prepare a Jira change**, an administrator can confirm a comment, assignee, priority, due date, or workflow transition. **My Tasks → Convert to Jira** previews the public fields before creating an issue. The reviewer limit is six changes per project per hour.

## Run locally

Use Node.js [26.13.0](.nvmrc), Python 3.10 or newer, and Chrome for the browser checks. On Windows, use `npm.cmd` if PowerShell blocks `npm`.

```sh
python -m pip install -r requirements-dev.txt
npm ci
npm run check
```

For the full local suite, run `npm run test:integration`. It includes `npm run check` and the browser scenarios. For a shorter check of the four Jira surfaces, run `npm run test:surfaces`. These tests use fixtures and a simulated Forge Bridge. They do not install the app or call paid models.

For live setup, see [Forge setup](docs/FORGE_SETUP.md). The checked-in manifest is the base configuration. The reviewer package adds the provider and budget-service domains during packaging.

<details>
<summary>Contributor workflow and project history</summary>

Read the [repository rules](AGENTS.md), [delivery plan](docs/DELIVERY.md), [track dependencies](docs/TRACKS.md), and [phase index](phases/index.json). The [full PRD](docs/PRD.md) covers P01–P19. The [first integration plan](docs/MVP_PRD.md), [earlier concept](PRODUCT_PLAN.md), and [wireframes](wireframes/index.html) document earlier design decisions.

Run `npm run setup:skills` if you need local design and security skills for Codex or Antigravity. Claude reads `.claude/skills` directly. Configure authentication and memory hooks locally. Check the [review guide](.claude/commands/review.md) before handing off changes.

Start a phase from a clean worktree using one of the commands below. Coordinate across worktrees first. The local `.harness.lock` only protects one directory. Check the recorded process before recovering a stale lock.

```sh
python scripts/execute.py 01-foundation --agent codex
# Alternatively, use Claude as the phase runner.
python scripts/execute.py 01-foundation --agent claude
```

The postinstall script applies pinned dependency fixes to the Forge CLI. Review those pins when upgrading the CLI. See the [Codegeist checklist](docs/CODEGEIST.md) for submission requirements.

</details>
