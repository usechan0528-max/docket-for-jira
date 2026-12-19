import React from "react";
import type { TrackCWorkspaceProps } from "../studio/TrackCWorkspace";
import "./skeleton.css";

type Layout = TrackCWorkspaceProps["page"] | "Messenger" | "tasks" | "panel" | "list" | "inline";

function Skeleton({ shape = "line" }: { shape?: "line" | "short" | "avatar" | "badge" | "control" | "chart" }) {
  return <span className={"skeleton-block skeleton-" + shape} />;
}

function SkeletonCard({ chart = false }: { chart?: boolean }) {
  return <div className="skeleton-card">
    <Skeleton shape="short" />
    {chart ? <Skeleton shape="chart" /> : <><Skeleton /><Skeleton /></>}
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

function SkeletonList() {
  return <div className="skeleton-list">
    {[0, 1, 2, 3].map(index => <div className="skeleton-row" key={index}>
      <Skeleton shape="avatar" /><Skeleton /><Skeleton shape="badge" />
    </div>)}
  </div>;
}

function Content({ layout, shared }: { layout: Layout; shared: boolean }) {
  switch (layout) {
    case "inline": return <Skeleton />;
    case "panel": return <SkeletonCard />;
    case "list": return <SkeletonList />;
    case "Messenger": return <MessengerPlaceholder />;
    case "Overview": return <OverviewPlaceholder shared={shared} />;
    case "tasks": return <TaskPlaceholder />;
    default: return <>
      <Skeleton shape="short" />
      <div className="skeleton-grid">
        <SkeletonCard chart={layout === "Coach"} />
        {layout === "Knowledge" ? <SkeletonList /> : <SkeletonCard />}
        {layout === "Studio" && <SkeletonCard />}
      </div>
    </>;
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
