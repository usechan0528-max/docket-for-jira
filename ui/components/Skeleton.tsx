import React from "react";
import type { TrackCWorkspaceProps } from "../studio/TrackCWorkspace";
import "./skeleton.css";

export type ProjectLayout = "activity" | "settings" | "issue" | "waitingOn" | "reports" | "risks";
type Layout = ProjectLayout | TrackCWorkspaceProps["page"] | "Messenger" | "tasks" | "access" | "release" | "approvals" | "inline";

function Skeleton({ shape = "line" }: { shape?: "line" | "short" | "avatar" | "badge" | "control" }) {
  return <span className={"skeleton-block skeleton-" + shape} />;
}

function SkeletonCard() {
  return <div className="skeleton-card">
    <Skeleton shape="short" />
    <Skeleton /><Skeleton />
  </div>;
}

function Toolbar() {
  return <div className="skeleton-toolbar">
    <Skeleton shape="control" /><Skeleton shape="control" />
  </div>;
}

function OverviewPlaceholder({ shared }: { shared: boolean }) {
  return <>
    <div className="skeleton-heading"><Skeleton shape="short" /><Toolbar /></div>
    <div className="skeleton-tabs">
      {[0, 1, 2, 3, 4, 5].map(i => <Skeleton key={i} />)}
    </div>
    <div className="skeleton-grid">
      {Array.from({length: shared ? 5 : 6}, (_, i) => <SkeletonCard key={i} />)}
    </div>
    <div className="skeleton-commands"><Skeleton /></div>
  </>;
}

function MessengerPlaceholder() {
  return <>
    <Skeleton shape="control" />
    <div className="skeleton-chat">
      <div className="skeleton-rooms"><Skeleton shape="short" /><Skeleton shape="control" /></div>
      <div className="skeleton-thread">
        <Skeleton shape="short" />
        <Toolbar />
        {[0, 1].map(i => <div className="skeleton-message" key={i}>
          <Skeleton shape="short" /><Skeleton /><Skeleton shape="badge" />
        </div>)}
        <div className="skeleton-composer" />
        <Toolbar />
      </div>
      <SkeletonCard />
    </div>
  </>;
}

function TaskPlaceholder() {
  return <>
    <Toolbar /><Toolbar />
    <Skeleton shape="short" />
    <div className="skeleton-task">
      <div className="skeleton-heading"><Skeleton shape="short" /><Toolbar /></div>
      <Skeleton shape="badge" />
      <Skeleton /><Skeleton /><Skeleton />
    </div>
    <Skeleton shape="short" /><Skeleton shape="control" />
  </>;
}

function Lines({ count }: { count: number }) {
  return <div className="skeleton-lines">
    {Array.from({ length: count }, (_, i) => <Skeleton key={i} />)}
  </div>;
}

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="skeleton-panel"><Skeleton shape="short" />{children}</div>;
}

function Catalog() {
  return <Panel>
    <Skeleton shape="control" />
    {[0, 1, 2, 3, 4].map(i => <div key={i} className="skeleton-entry">
      <Skeleton shape="short" /><Lines count={2} />
    </div>)}
  </Panel>;
}

function FormPanel({ fields }: { fields: number }) {
  return <Panel>
    {Array.from({ length: fields }, (_, i) => <div key={i} className="skeleton-field">
      <Skeleton shape="short" /><Skeleton shape="control" />
    </div>)}
    <div className="skeleton-composer" /><Toolbar />
  </Panel>;
}

function AccessPlaceholder() {
  return <>
    <Skeleton shape="short" />
    <div className="skeleton-destinations">
      {[0, 1].map(column => <div key={column}>
        <Skeleton shape="short" />
        {[0, 1, 2, 3].map(i => <div className="skeleton-row" key={i}>
          <Skeleton shape="avatar" /><Lines count={2} /><Skeleton shape="badge" />
        </div>)}
      </div>)}
    </div>
    <Toolbar />
  </>;
}

function Content({ layout, shared }: { layout: Layout; shared: boolean }) {
  switch (layout) {
    case "inline": return <Skeleton />;
    case "access": return <AccessPlaceholder />;
    case "Messenger": return <MessengerPlaceholder />;
    case "Overview": return <OverviewPlaceholder shared={shared} />;
    case "tasks": return <TaskPlaceholder />;
    case "Studio": return <>
      <Toolbar />
      <div className="skeleton-heading"><Skeleton shape="short" /><Toolbar /></div>
      <div className="skeleton-tabs"><Skeleton /><Skeleton /><Skeleton /></div>
      <div className="skeleton-grid">
        <Catalog /><FormPanel fields={5} />
        <Panel><Lines count={2} /><div className="skeleton-composer" /><Toolbar /></Panel>
      </div>
      <Panel><Toolbar /><Lines count={2} /></Panel>
    </>;
    case "Skills": return <>
      <div className="skeleton-heading"><Skeleton shape="short" /><Toolbar /></div>
      <div className="skeleton-grid"><Catalog /><FormPanel fields={5} /></div>
      <Panel><Toolbar /><Lines count={3} /><div className="skeleton-composer" /><Toolbar /></Panel>
      {[0, 1, 2, 3, 4].map(i => <Panel key={i}>{i === 1 && <Toolbar />}<Skeleton /></Panel>)}
    </>;
    case "Knowledge": return <>
      <div className="skeleton-grid skeleton-forms"><FormPanel fields={4} /><FormPanel fields={3} /></div>
      <div className="skeleton-heading"><Skeleton shape="short" /><Toolbar /></div>
      <div className="skeleton-grid"><Panel><Lines count={4} /></Panel><Panel><Lines count={4} /></Panel></div>
    </>;
    case "Coach": return <>
      <div className="skeleton-heading"><Skeleton shape="short" /><Skeleton shape="control" /></div>
      <Panel><Skeleton /></Panel>
    </>;
    case "release": return <>
      <Skeleton shape="short" /><Lines count={3} /><div className="skeleton-field"><Skeleton shape="short" /><Toolbar /></div>
    </>;
    case "issue": return <div className="skeleton-summary"><Lines count={2} /><Lines count={2} /></div>;
    case "settings": return <>
      {[1, 2, 0].map(count => <div className="skeleton-setting" key={count}>
        <Skeleton shape="short" />{count > 0 && <Lines count={count} />}<Toolbar />
      </div>)}
      <Skeleton shape="control" />
    </>;
    case "approvals": return <>
      <Skeleton shape="badge" />
      <div className="skeleton-entry"><Skeleton shape="short" /><Lines count={2} /><Skeleton shape="control" /></div>
    </>;
    case "reports": return <div className="skeleton-entry"><Skeleton shape="short" /></div>;
    case "activity":
    case "waitingOn":
    case "risks": return <div className="skeleton-entry">
      <Skeleton shape="short" /><Lines count={layout === "activity" ? 2 : 3} />
      {layout === "waitingOn" && <Skeleton shape="control" />}
    </div>;
  }
}

export function LoadingSkeleton({ layout, children, shared = false }: {
  layout: Layout; children: React.ReactNode; shared?: boolean;
}) {
  return <div className="docket-loading" data-skeleton={layout}>
    <p role="status">{children}</p>
    <div aria-busy="true" className="skeleton-region">
      <div aria-hidden="true" className="skeleton-content"><Content layout={layout} shared={shared} /></div>
    </div>
  </div>;
}

export function BusySpinner() {
  return <span className="docket-spinner" aria-hidden="true" />;
}
