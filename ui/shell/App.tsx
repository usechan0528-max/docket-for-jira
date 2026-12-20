import ArrowLeftIcon from "@atlaskit/icon/core/arrow-left";
import { overviewDestination } from "./overviewDestination";
import { LoadingSkeleton } from "../components/Skeleton";
import { Destinations } from "./Destinations";
import React, { useState } from "react";
import { AccessError, AiBadge, DetailPanel, ItemList, WorkspaceShell } from "../components/Workspace";
import type { SurfaceState } from "../../src/surface-contract";
import { ExecutionControl } from "./ExecutionControl";
import {IssueResult,WaitingOn,WaitingOnDetail,Activity,ProjectSettings,ReviewItems} from "./ProjectPages";
import {MyTasks,ApprovalInbox,TaskDetail} from "./PersonalPages";
import {SafetyCenter} from "./SafetyCenter";
import "./styles.css";

const pages = ["Overview","Studio","Skills","Knowledge","Coach"] as const;
const StudioRoutes = React.lazy(async () => ({default:(await import("./StudioRoutes")).StudioRoutes}));
const ReportInbox = React.lazy(() => import("./ReportInbox"));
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
    <form className="issue-lookup" onSubmit={(event) => {
      event.preventDefault();
      const key = new FormData(event.currentTarget).get("key");
      if (typeof key === "string" && key.trim()) onLookup(key.trim().toUpperCase());
    }}>
      <label htmlFor="issue-key">Issue key</label>
      <div className="docket-fields">
        <input id="issue-key" name="key" placeholder="e.g. PAY-42" type="text" required autoComplete="off"
          pattern=".*\S.*" aria-describedby="issue-hint" />
        <button className="docket-primary" type="submit">Open issue check</button>
      </div>
      <p id="issue-hint">Use the full key of an issue in this project.</p>
    </form>
  );
}

export function App({ state, onLookup, onSettings, onRetry, canGoBack }: Props) {
  const [page,setPage] = useState<typeof pages[number] | "Safety Center" | "Approval Inbox" | "My Tasks" | "Waiting On" | "Agent Activity" | "Risks" | "Reports" | null>(null);
  const [detail,setDetail]=useState<{kind:"tasks"|"approvals"|"waiting";id:string;project:string}>();
  const [showRelease, setShowRelease] = useState(false);
  const [showMessenger, setShowMessenger] = useState(false);

  const density = "comfortable";
  if (state.status === "loading") {
    return <WorkspaceShell density={density}><LoadingSkeleton layout="access">Checking access…</LoadingSkeleton></WorkspaceShell>;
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
    return <div className="docket" data-density={density} data-page={page}>
      <header>
        <button type="button" className={personal?"workspace-back":undefined} onClick={() => {setDetail(undefined);setPage(null); onRetry();}}>
          {personal && <ArrowLeftIcon label=""/>}
          {personal ? "Back to workspace" : "Back to project"}
        </button>
        <span className="docket-scope">{personal ? (detail?.project?"Project · "+detail.project:"Personal") : "Project · "+projectKey}</span>
      </header>
      <React.Suspense key={page} fallback={<LoadingSkeleton shared={!personal} layout={pages.find(name => name === page) ?? "inline"}>Opening {page}…</LoadingSkeleton>}>
        {page==="Overview" && detail?.kind==="waiting" ? <>
          <button type="button" onClick={()=>setDetail(undefined)}>Back to overview</button>
          <WaitingOnDetail key={detail.project+":"+detail.id} requestId={detail.id} overviewProject={personal?detail.project:undefined}/>
        </> : personal && page==="Overview" && detail ?
          (detail.kind==="tasks"?<TaskDetail taskId={detail.id}/>:<ApprovalInbox initialRequestId={detail.id} project={detail.project}/>) :
          page==="Safety Center" ? <SafetyCenter key={personal?"personal":projectKey}/> : page==="Approval Inbox" ? <ApprovalInbox personal={personal}/> : page==="My Tasks" ? <MyTasks/> :
          page==="Waiting On" ? <WaitingOn/> : page==="Agent Activity" ? <Activity/> :
          personal && page==="Reports" ? <ReportInbox/> :
          page==="Risks" || page==="Reports" ? <ReviewItems reports={page==="Reports"}/> :
          <StudioRoutes scope={personal ? "personal" : "shared"} density={density} page={page}
            onNavigate={route=>{
              if(route.endsWith("/messenger")) {setPage(null);setShowMessenger(true);return;}
              const waiting=/^(?:\/project\/([1-9]\d{0,254}))?\/waiting\/([^/]+)$/.exec(route);
              if(waiting && page==="Overview" && (!personal || waiting[1])){
                try{
                  const id=decodeURIComponent(waiting[2]!);
                  if(id.trim() && id.length<=256) setDetail({kind:"waiting",id,project:waiting[1]??""});
                }catch{ /* Ignore malformed links. */ }
                return;
              }
              if(personal) {
                const match=/^(?:\/project\/([1-9]\d{0,254}))?\/(tasks|approvals)\/([^/]+)$/.exec(route);
                if(match && page==="Overview"){
                  try{
                    const id=decodeURIComponent(match[3]!);
                    if(id.trim() && id.length<=128) setDetail({kind:match[2]==="tasks"?"tasks":"approvals",id,project:match[1]??""});
                  }catch{ /* Ignore malformed links. */ }
                  return;
                }
              }
              const destination=overviewDestination(route,personal,canManage);
              if(destination!==undefined) setPage(destination);
            }}/> }
      </React.Suspense>
    </div>;
  }
  if (surface === "project" && showRelease) {
    return <WorkspaceShell density={density}>
      <header><button type="button" onClick={() => {setShowRelease(false); onRetry();}}>Back to project</button>
      <span className="docket-scope">Personal · {projectKey}</span></header>
      <React.Suspense fallback={<LoadingSkeleton layout="release">Opening release team…</LoadingSkeleton>}>
        <ReleaseRoom />
      </React.Suspense>
    </WorkspaceShell>;
  }
  if (supportsMessenger && showMessenger) {
    return (
      <main className="docket" data-density={density} style={{ maxWidth: "none" }}>
        <header>
          <button type="button" className={surface==="global"?"workspace-back":undefined} onClick={() => { setShowMessenger(false); onRetry(); }}>
            {surface==="global" && <ArrowLeftIcon label=""/>}
            {surface === "global" ? "Back to workspace" : "Back to project"}
          </button>
          <span className="docket-scope">{surface === "global" ? "Personal" : "Project · " + projectKey}</span>
        </header>
        <React.Suspense fallback={<LoadingSkeleton layout="Messenger">Opening Messenger…</LoadingSkeleton>}>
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
      {surface === "project" && (
        <>
          <IssueLookup onLookup={onLookup} />
          {issueKey && <CompletionCheck issueKey={issueKey} />}
        </>
      )}
      {supportsMessenger && <Destinations personal={surface === "global"} open={setPage}
        onReports={() => setPage("Reports")} onMessenger={() => setShowMessenger(true)} onRelease={() => setShowRelease(true)} onTasks={() => setPage("My Tasks")}
        onWaiting={() => setPage("Waiting On")} onActivity={() => setPage("Agent Activity")} onRisks={() => setPage("Risks")}
        onApprovals={() => setPage("Approval Inbox")} />}
      {surface==="settings" && <ProjectSettings/>}
      <footer className="docket-tools workspace-footer">
        {(surface==="global" || (surface==="project" && canManage)) &&
          <button type="button" onClick={()=>setPage("Safety Center")}>Safety Center</button>}
        <DetailPanel title="About this view">
          <ItemList label="Access and scope">
            <li><strong>Where to start</strong><p>{surface==="global"
              ? "Open My Tasks to plan today alongside your Jira work. In Studio, pick an agent or team and save a draft."
              : surface==="project" ? "Enter an issue key to check what still needs a reply or evidence. Open Waiting On to see who was asked and read the original request."
              : "Review the project’s analysis mode, excluded labels and review rules before changing settings."}</p></li>
            <li><strong>Who can see this</strong><p>{surface==="global"
              ? "Your personal workspace is private. Check the AI access shown when you add a task. Changing the default only affects new tasks."
              : "Project views respect your Jira permissions. Shared analysis excludes restricted comments. Results and counts can differ between viewers."}</p></li>
            <li><strong>What changes in Jira</strong><p>{surface==="settings"
              ? "Saving project settings can change how shared issues are analyzed. It does not post a comment or change issue status."
              : "Opening an issue check does not change its Jira status. A Done issue can still have unanswered requests. Previewing a follow-up leaves it unsent until you confirm posting."}</p></li>
            <li><AiBadge /> identifies an AI team member. Check the quoted evidence before acting on its assessment.</li>
          </ItemList>
        </DetailPanel>
        {surface==="global" && <ExecutionControl />}
      </footer>
    </WorkspaceShell>
  );
}
