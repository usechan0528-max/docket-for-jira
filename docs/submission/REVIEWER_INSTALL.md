# Docket for Jira — Reviewer Installation Guide

> **Guide version**: R5A-1 (draft, not frozen). **Build**: `[PENDING: frozen build number and source revision]`.
> **Installation link**: `[PENDING: reviewer installation link verified on an uninstalled Jira site]`.
> This guide has not yet been followed end to end by an independent reviewer. Until that run is recorded in
> `docs/qa/results/round-5-live-a/`, treat every step as unverified.

You need about 15 minutes, a Jira Cloud **test** site where you are a site administrator, and nothing else.
Do not use the Forge CLI, the source code or a site that holds real work. Use made-up data only.

## 1. Before you start

1. Sign in to your Jira Cloud test site as a site administrator.
2. Open **Apps → Manage your apps** and confirm that **Docket** is *not* listed. If it is, this is not a clean
   installation: stop and use another site, or record that the run is an upgrade.
3. Note the site address and the UTC time.

## 2. Install

1. Open the installation link above in the same browser.
2. Atlassian shows an install page naming the app (**Docket**) and asking which site to install it on.
   Choose your test site. Stop if the app name differs or no site you administer is offered.
3. Review the permissions. The app asks for exactly these and no others:
   - **View Jira issue data** (`read:jira-work`) — read issues and comments. The app does not ask to create,
     edit or delete Jira content.
   - **App storage** (`storage:app`) — keep the app's own results.
   - One external address for model calls, shown by Atlassian on the same page.
   Stop if a write permission is listed.
4. Select **Get app** (or **Install**) and wait for the confirmation.
5. Back in Jira, open **Apps → Manage your apps** and confirm **Docket** is now listed.

## 3. First use with any project name and key

1. Create a new Jira project. Use any name and any key of your own, for example `Orbit Launch` / `ORB`.
   Nothing in the app depends on a particular key.
2. Create one issue in it, for example summary `Release 4.2 sign-off`, and add this comment:
   `Please share the QA results for build 4.2 before Friday.`
3. Open the issue. In the right-hand column or under the description, open **Completion Check**.
4. The first time, Jira shows **Allow access**. Select it, review the same permissions as in step 2.3 and
   select **Accept**.
5. The panel shows the current issue key (yours, for example `ORB-1`) and a state. Before analysis is turned
   on it says analysis is off or not yet checked. It must not show another project's key or sample data.
6. Open **Project settings → Apps → Docket**. As project administrator you see **Project analysis · Off**.
   Select **Enable analysis**, then **Allow background reads**.
7. Return to the issue and select **Analyze now** in **Completion Check**. The comment above appears as an
   open request. Without a configured model the result may say that it is waiting for model access; that is
   an expected state, not an error.
8. Open the project sidebar entry **Docket** and confirm the issue appears with your key.

## 4. If you decline the permission prompt

1. On a second issue, open **Completion Check** and select **Cancel** on the **Allow access** prompt.
2. Expected: the panel stays on the Atlassian access prompt. No issue data, counts or summaries are shown,
   and other parts of Jira keep working.
3. To recover, select **Allow access** again and **Accept**. The panel loads without reinstalling the app.
4. If you accepted earlier and want to repeat this check, remove the grant at
   **Account settings → Connected apps → Docket → Remove access**, then reload the issue.

## 5. Troubleshooting

| What you see | Likely cause | What to do |
| --- | --- | --- |
| The install page offers no site | You are not an administrator of a Jira Cloud site in this account | Switch account or ask the site administrator to install |
| "This app is not available" on the link | The link is for another build or was withdrawn | Stop and report the link and the UTC time |
| **Completion Check** is missing on the issue | The panel is collapsed, or the install did not finish | Open the issue's app list (the apps button under the summary); check **Manage your apps** |
| The panel keeps asking for access | The prompt was cancelled, or third-party cookies are blocked | Select **Allow access** and **Accept**; allow cookies for `atlassian.net` and `atlassian.com` |
| **Project settings → Apps → Docket** shows no controls | You are not an administrator of this project | Use a project you administer; members see no admin controls by design |
| "Project analysis is off." | Analysis has not been enabled for the project | Step 3.6 |
| "Waiting for a model budget or authorization." | No model access has been granted for this site | Expected on a reviewer site; rule-based states still work |
| "Settings changed. Refresh before trying again." | Two changes overlapped | Select **Refresh settings** and repeat |
| "Execution is stopped." | An administrator used the emergency stop | Resume it from the Docket global page, then allow background reads again |
| A newly created issue is missing from **Docket** | Background reads were not allowed after the last pause, stop or rule change | **Allow background reads** again; the hourly check picks up missed issues |

## 6. What to record

- Your role on the site and that you had no part in building the app or writing this guide.
- UTC start and end times, this guide's version and the build shown on the install page.
- That **Docket** was absent before step 2.
- Each step's result, including the declined prompt and the recovery.
- Your new project key and the key shown in the panel and on the project page.
- Any step where you needed help that this guide did not give, and the exact point of failure.

Remove names, email addresses, account ids and tokens from anything you share.

## 7. Uninstall

**Apps → Manage your apps → Docket → Uninstall.** This removes the app and its stored results from the site.
Jira issues and comments are unchanged, because the app never wrote to them.
