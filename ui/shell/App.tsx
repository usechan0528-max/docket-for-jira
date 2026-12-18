import React, { useState } from "react";
import { AccessError, AiBadge, DetailPanel, ItemList, WorkspaceShell } from "../components/Workspace";
import type { SurfaceState } from "../../src/surface-contract";
import { ExecutionControl } from "./ExecutionControl";
import {IssueResult,WaitingOn,Activity,ProjectSettings,ReviewItems} from "./ProjectPages";
import {MyTasks,ApprovalInbox} from "./PersonalPages";
import "./styles.css";

const pages = ["Overview","Studio","Skills","Knowledge","Coach"] as const;
const StudioRoutes = React.lazy(async () => ({default:(await import("./StudioRoutes")).StudioRoutes}));
const ReleaseRoom = React.lazy(async () => ({default:(await import("../messenger/ReleaseRoom")).ReleaseRoom}));
const ConnectedMessenger = React.lazy(() => import("../messenger/ConnectedMessenger"));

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
      <IssueResult key={issueKey} issueKey={issueKey}/>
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
  const [page,setPage] = useState<typeof pages[number] | "Approval Inbox" | "My Tasks" | "Waiting On" | "Agent Activity" | "Risks" | "Reports" | null>(null);
  const [showRelease, setShowRelease] = useState(false);
  const [showMessenger, setShowMessenger] = useState(false);
  const [compact, setCompact] = useState(false);
  const density = compact ? "compact" : "comfortable";
  if (state.status === "loading") {
    return <WorkspaceShell density={density}><p role="status">Checking access…</p></WorkspaceShell>;
  }

  if (state.status !== "ready" ||
      (state.surface === "settings" && !state.canManage) ||
      (state.surface === "issue" && !state.issueKey)) {
    return (
      <WorkspaceShell density={density}>
        <AccessError onRetry={onRetry} />
      </WorkspaceShell>
    );
  }

  const { surface, projectKey, issueKey, canManage } = state;
  const supportsMessenger = surface === "project" || surface === "global";
  if (page && supportsMessenger && (page !== "Coach" || surface === "global")) {
    const personal = surface === "global";
    return <div className="docket" data-density={density}>
      <header>
        <button type="button" onClick={() => {setPage(null); onRetry();}}>
          {personal ? "Back to workspace" : "Back to project"}
        </button>
        <span className="docket-scope">{personal ? "Personal" : "Project · "+projectKey}</span>
      </header>
      <React.Suspense fallback={<p role="status">Opening {page}…</p>}>
        {page==="Approval Inbox" ? <ApprovalInbox/> : page==="My Tasks" ? <MyTasks/> :
          page==="Waiting On" ? <WaitingOn/> : page==="Agent Activity" ? <Activity/> :
          page==="Risks" || page==="Reports" ? <ReviewItems reports={page==="Reports"}/> :
          <StudioRoutes scope={personal ? "personal" : "shared"} density={density} page={page}
            onNavigate={route=>{
              if(route.endsWith("/messenger")) {setPage(null);setShowMessenger(true);return;}
              if(personal) {
                if(route==="/tasks") setPage("My Tasks");
                if(route==="/approvals") setPage("Approval Inbox");
                if(route==="/insights") setPage("Coach");
                if(route==="/studio") setPage("Studio");
                if(route==="/workspace") setPage(null);
              } else if(route.endsWith("/waiting")) setPage("Waiting On");
              else if(route.endsWith("/activity")) setPage("Agent Activity");
              else if(route.endsWith("/risks")) setPage("Risks");
              else if(route.endsWith("/reports")) setPage("Reports");
            }}/> }
      </React.Suspense>
    </div>;
  }
  if (surface === "project" && showRelease) {
    return <WorkspaceShell density={density}>
      <button type="button" onClick={() => {setShowRelease(false); onRetry();}}>Back to project</button>
      <span className="docket-scope">Personal · {projectKey}</span>
      <React.Suspense fallback={<p role="status">Opening release team…</p>}>
        <ReleaseRoom />
      </React.Suspense>
    </WorkspaceShell>;
  }
  if (supportsMessenger && showMessenger) {
    return (
      <main className="docket" data-density={density} style={{ maxWidth: "none" }}>
        <header>
          <button type="button" onClick={() => { setShowMessenger(false); onRetry(); }}>
            {surface === "global" ? "Back to workspace" : "Back to project"}
          </button>
          <span className="docket-scope">{surface === "global" ? "Personal" : "Project · " + projectKey}</span>
        </header>
        <React.Suspense fallback={<p role="status">Opening Messenger…</p>}>
          <ConnectedMessenger open={setPage} />
        </React.Suspense>
      </main>
    );
  }
  const back = canGoBack && <button type="button" onClick={onRetry}>Back to project</button>;
  if (surface === "issue" && issueKey) {
    return <WorkspaceShell density={density}>{back}<CompletionCheck issueKey={issueKey} /></WorkspaceShell>;
  }

  return (
    <WorkspaceShell density={density}>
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
      {surface==="global" && <ExecutionControl />}
      {supportsMessenger && <nav aria-label="Workspace sections" className="docket-tools">
        {pages.filter(item => item === "Studio" || item === "Overview" || surface === "global").map(item =>
          <button type="button" key={item} onClick={() => setPage(item)}>{item}</button>)}
        {surface === "global" && <button type="button" onClick={() => setPage("My Tasks")}>My Tasks</button>}
        {surface === "project" && <>
          <button type="button" onClick={() => setPage("Waiting On")}>Waiting On</button>
          <button type="button" onClick={() => setPage("Agent Activity")}>Agent Activity</button>
          <button type="button" onClick={() => setShowRelease(true)}>Private release team</button>
        </>}
        <button type="button" onClick={() => setPage("Approval Inbox")}>Approval Inbox</button>
        <button type="button" onClick={() => setShowMessenger(true)}>Open Messenger</button>
      </nav>}
      <div className="docket-tools">
        <button type="button" aria-pressed={compact} onClick={() => setCompact(!compact)}>
          Compact view
        </button>
        <DetailPanel title="About this view">
          <ItemList label="Access and scope">
            <li>{surface === "global" ? "Your personal workspace is private." :
              "Project views respect your Jira permissions."}</li>
            <li><AiBadge /> identifies an AI team member.</li>
            <li>Opening an issue check does not change its Jira status.</li>
          </ItemList>
        </DetailPanel>
      </div>
      {surface==="settings" && <ProjectSettings/>}
      {surface === "project" && (
        <>
          <IssueLookup onLookup={onLookup} />
          {issueKey && <CompletionCheck issueKey={issueKey} />}
        </>
      )}
    </WorkspaceShell>
  );
}
