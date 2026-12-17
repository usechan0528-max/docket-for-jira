import React from "react";
import type { SurfaceState } from "../../src/surface-contract";
import "./styles.css";

type Props = {
  state: SurfaceState;
  canGoBack?: boolean;
  onLookup: (issueKey: string) => void;
  onSettings: () => void;
  onRetry: () => void;
};

function CompletionCheck({ issueKey }: { issueKey: string }) {
  return (
    <section className="docket-check" aria-label="Completion Check">
      <header>
        <h2>Completion Check</h2>
        <strong>{issueKey}</strong>
      </header>
      <div className="docket-note">
        <strong>Not configured</strong>
        <p>Ask a project admin to set up analysis before checking this issue.</p>
      </div>
    </section>
  );
}

function IssueLookup({ onLookup }: Pick<Props, "onLookup">) {
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      const key = new FormData(event.currentTarget).get("key");
      if (typeof key === "string" && key.trim()) onLookup(key.trim().toUpperCase());
    }}>
      <label htmlFor="issue-key">Issue key</label>
      <div className="docket-fields">
        <input id="issue-key" name="key" type="text" required autoComplete="off"
          pattern=".*\S.*" aria-describedby="issue-hint" />
        <button className="docket-primary" type="submit">Open issue check</button>
      </div>
      <p id="issue-hint">Use the full key of an issue in this project.</p>
    </form>
  );
}

export function App({ state, onLookup, onSettings, onRetry, canGoBack }: Props) {
  if (state.status === "loading") {
    return <main className="docket"><p role="status">Checking access…</p></main>;
  }

  if (state.status !== "ready" ||
      (state.surface === "settings" && !state.canManage) ||
      (state.surface === "issue" && !state.issueKey)) {
    return (
      <main className="docket">
        <p role="alert">Docket is unavailable. Check your access and try again.</p>
        <button type="button" onClick={onRetry}>Try again</button>
      </main>
    );
  }

  const { surface, projectKey, issueKey, canManage } = state;
  const back = canGoBack && <button type="button" onClick={onRetry}>Back to project</button>;
  if (surface === "issue" && issueKey) {
    return <main className="docket">{back}<CompletionCheck issueKey={issueKey} /></main>;
  }

  return (
    <main className="docket">
      {back}
      <header>
        <h2>{surface === "global" ? "My Workspace" :
          surface === "project" ? "Project AI Team" : "Agent Settings"}</h2>
        <span className="docket-scope">
          {surface === "global" ? "Personal" : projectKey ? "Project · " + projectKey : "Project"}
        </span>
        {surface === "project" && canManage &&
          <button type="button" onClick={onSettings}>Agent Settings</button>}
      </header>
      {surface === "global" && (
        <div className="docket-note">
          <strong>No workspace configured</strong>
          <p>Open Docket in a Jira project to look up an issue.</p>
        </div>
      )}
      {surface === "settings" && (
        <div className="docket-note">
          <strong>Project analysis is off</strong>
          <p>Project setup is not available in this build. No issues are being analyzed.</p>
        </div>
      )}
      {surface === "project" && (
        <>
          <IssueLookup onLookup={onLookup} />
          {issueKey && <CompletionCheck issueKey={issueKey} />}
        </>
      )}
    </main>
  );
}
