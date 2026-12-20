# Docket for Jira — Reviewer Installation Guide

> **Guide version**: R5A-2. **Build**: Forge Production, major version 4. Atlassian shows only the major
> version on the install page and in **Manage your apps**.
> **Installation link**: use the link given with the submission. It is not printed here.
> An independent run of this flow on a clean Jira site is recorded in
> `docs/qa/results/judge-install-verification/`. Steps 2 and 3 below follow what that run saw.

You need about 15 minutes, a Jira Cloud **test** site where you are a site administrator, and nothing else.
Do not use the Forge CLI, the source code or a site that holds real work. Use made-up data only.

## 1. Before you start

1. Sign in to your Jira Cloud test site as a site administrator. If you are signed in to more than one
   Atlassian account, switch to the one that administers the test site first, or the site will not be offered.
2. Open **Apps → Manage your apps** and confirm that **Docket** is *not* listed. If it is, this is not a clean
   installation: stop and use another site, or record that the run is an upgrade.
3. Note the site address and the UTC time.

## 2. Install

1. Open the installation link in the same browser.
2. Atlassian shows an install page for **Docket Review Desk**. Inside Jira the same app appears as **Docket**.
   Select **Get app** and choose your test site. Stop if no site you administer is offered.
3. Review the permissions. The app asks for exactly these and no others:
   - **View Jira issue data** (`read:jira-work`) — read issues and comments. The app does not ask to create,
     edit or delete Jira content.
   - **App storage** (`storage:app`) — keep the app's own results.
   - **Share data with 3 domains outside of Atlassian** — `api.openai.com`, `api.anthropic.com` and the
     app's own budget service.
   Stop if a write permission is listed.
4. Select **Install** and wait for "Success, this app was installed" (about 40 seconds).
5. Back in Jira, open **Apps → Manage your apps** and confirm **Docket** is now listed.

## 3. First use with any project name and key

No API key, CLI step or extra access prompt is needed.

1. Create a new Jira project. Use any name and any key of your own, for example `Orbit Launch` / `ORB`.
   Nothing in the app depends on a particular key.
2. Create one issue in it, for example summary `Release 4.2 sign-off`. Add a comment that mentions a
   teammate and asks for something, for example `@teammate Please share the QA results for build 4.2.`
   Have that teammate (or a second test account) reply.
3. Open the issue. Select the apps button under the summary and choose **Completion Check**. The panel has
   to be opened this way on each issue unless you pin it.
4. The panel shows the Jira status and two buttons, **Analyze with OpenAI** and
   **Analyze with Claude (Anthropic)**, under a sentence that says which text is sent to the provider.
   Choosing a button is your consent to that transfer. Only unrestricted comments and the issue text are sent.
5. Choose one model. A result appears in about 10 to 25 seconds: each request, its state, the people asked
   and the quoted evidence.
6. Run the other model on the same issue if you want to compare. The newer result replaces the older one.
7. Open the project tab **Docket** to see **Waiting On**, **Overview** and **Agent Activity** for the project.

Each model run uses part of a shared reviewer allowance (US$3 per site). A run that does not finish still
uses its share. If that happens, reload the panel and run it again or choose the other model.

## 4. Troubleshooting

| What you see | Likely cause | What to do |
| --- | --- | --- |
| The install page offers no site | You are not an administrator of a Jira Cloud site in this account | Switch account or ask the site administrator to install |
| "This app is not available" on the link | The link is for another build or was withdrawn | Stop and report the link and the UTC time |
| **Completion Check** is missing on the issue | The panel is collapsed, or the install did not finish | Open the issue's app list (the apps button under the summary); check **Manage your apps** |
| "Docket took too long to respond. Try again." or "Docket is unavailable." on an issue you can read | A slow Jira read | Select **Try again** or reload the issue |
| "The analysis did not finish…" or "No current result is available." right after choosing a model | The model call failed or returned an unusable answer | Reload the panel, then run it again or choose the other model |
| **Project settings → Apps → Docket** shows no controls | You are not an administrator of this project | Use a project you administer; members see no admin controls by design |
| "Project analysis is off." | A project administrator turned analysis off | **Project settings → Apps → Docket** |
| "Waiting for a model budget or authorization." | The reviewer allowance for this site or model is used up | Expected once the allowance is spent; earlier results stay readable |
| "Settings changed. Refresh before trying again." | Two changes overlapped | Select **Refresh settings** and repeat |
| "Execution is stopped." | An administrator used the emergency stop | Resume it from the Docket global page, then allow background reads again |
| A newly created issue is missing from **Docket** | Background reads were not allowed after the last pause, stop or rule change | **Allow background reads** again; the hourly check picks up missed issues |

## 5. What to record

- Your role on the site and that you had no part in building the app or writing this guide.
- UTC start and end times, this guide's version and the build shown on the install page.
- That **Docket** was absent before step 2.
- Each step's result.
- Your new project key and the key shown in the panel and on the project page.
- Any step where you needed help that this guide did not give, and the exact point of failure.

Remove names, email addresses, account ids and tokens from anything you share.

## 6. Uninstall

**Apps → Manage your apps → Docket → Uninstall.** This removes the app and its stored results from the site.
Jira issues and comments are unchanged, because the app never wrote to them.
