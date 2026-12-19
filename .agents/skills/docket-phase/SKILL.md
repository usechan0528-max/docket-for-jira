---
name: docket-phase
description: Implement, review or hand off a Docket for Jira phase step shared with Codex and Claude Code.
---

Read AGENTS.md, docs/DELIVERY.md, .claude/commands/harness.md and phases/index.json.
Check the branch, working tree, phase index and matching step brief. Use the
requested step or identify the first pending step with completed prerequisites.
Report blocked prerequisites before attempting implementation.

For review, follow .claude/commands/review.md and the security-audit skill.
Keep the checkout and phase status unchanged. Report the base commit, scope,
findings with file references, checks and remaining gaps in Korean.

For implementation, confirm exclusive ownership from the assignment and handoff.
If .harness.lock exists or another agent owns the step, stop before editing.
Direct edits do not acquire the executor lock. Never start a nested executor.
Use a codex/ branch containing the preceding changes. Write a failing test first,
implement only the assigned step, then run only tests directly relevant to the change.
Replace routine npm run check instructions in step briefs with targeted tests.
Run the full suite only on explicit request or during the full regression step.
Use fake Jira and model data. Do not expose credentials or bypass approval gates.
Only mark a step completed with an English summary after all checks pass.
Commit only the assigned changes with a Conventional Commit.

Hand off the branch, commit, phase and step, last verified command, and blockers.
Do not push or start another step without an assignment.
