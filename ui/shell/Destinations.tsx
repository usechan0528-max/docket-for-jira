import React from "react";
import Board from "@atlaskit/icon/core/board";
import Agent from "@atlaskit/icon/core/ai-agent";
import Book from "@atlaskit/icon/core/book-with-bookmark";
import Automation from "@atlaskit/icon/core/automation";
import Chat from "@atlaskit/icon/core/ai-chat";
import Check from "@atlaskit/icon/core/check-circle";
import Tasks from "@atlaskit/icon/core/checkbox-checked";
import Clock from "@atlaskit/icon/core/clock";
import Coach from "@atlaskit/icon/core/ai-sparkle";
import History from "@atlaskit/icon/core/timeline";
import Release from "@atlaskit/icon/core/briefcase";
import Next from "@atlaskit/icon/core/chevron-right";

type Action = () => void;
type Props = {
  personal: boolean;
  open: (page: "Overview" | "Studio" | "Skills" | "Knowledge" | "Coach") => void;
  onReports: Action;
  onRelease: Action;
  onMessenger: Action;
  onTasks: Action;
  onWaiting: Action;
  onActivity: Action;
  onRisks: Action;
  onApprovals: Action;
};

function LinkRow({icon: Icon, title, hint, go}: {
  icon: typeof Board; title: string; hint: string; go: Action;
}) {
  return <button type="button" aria-label={title} onClick={go}>
    <span className="destination-icon"><Icon label="" /></span>
    <span><strong>{title}</strong><small>{hint}</small></span>
    <Next label="" />
  </button>;
}

export function Destinations({personal, open, onReports, onTasks, onWaiting, onActivity, onRisks, onRelease, onApprovals, onMessenger}: Props) {
  return <nav aria-label="Workspace sections" className="destinations">
    <section>
      <h3>{personal ? "Plan your day" : "Track project work"}</h3>
      <LinkRow icon={Board} title="Overview" hint={personal ? "Today's work, teams and risks" : "Coverage, risks and reports"} go={() => open("Overview")} />
      {personal
        ? <LinkRow icon={Tasks} title="My Tasks" hint="Capture tasks and track time" go={onTasks} />
        : <LinkRow icon={Clock} title="Waiting On" hint="Find open requests and responders" go={onWaiting} />}
      {!personal && <LinkRow icon={Board} title="Risks" hint="Review unresolved requests and deadlines" go={onRisks} />}
      <LinkRow icon={Check} title="Approval Inbox" hint="Review proposed changes" go={onApprovals} />
      {personal && <LinkRow icon={History} title="Report inbox" hint="Read and acknowledge team updates" go={onReports} />}
      <LinkRow icon={Chat} title="Open Messenger" hint="Continue a conversation or run a command" go={onMessenger} />
    </section>
    <section>
      <h3>{personal ? "Build and learn" : "Manage AI teams"}</h3>
      <LinkRow icon={Agent} title="Studio" hint="Configure agents and teams" go={() => open("Studio")} />
      {personal ? <>
        <LinkRow icon={Automation} title="Skills" hint="Browse skills and build workflows" go={() => open("Skills")} />
        <LinkRow icon={Book} title="Knowledge" hint="Connect sources and review memory" go={() => open("Knowledge")} />
        <LinkRow icon={Coach} title="Coach" hint="Manage consent and explore work insights" go={() => open("Coach")} />
      </> : <>
        <LinkRow icon={History} title="Agent Activity" hint="Review project changes" go={onActivity} />
        <LinkRow icon={Release} title="Private release team" hint="Start a private PM and QA review" go={onRelease} />
      </>}
    </section>
  </nav>;
}
