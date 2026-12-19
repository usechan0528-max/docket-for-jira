import React from "react";
import type { TrackCWorkspaceProps } from "../studio/TrackCWorkspace";
import "./skeleton.css";

type Layout = TrackCWorkspaceProps["page"] | "Messenger" | "panel" | "list" | "inline";

function Skeleton({ shape = "line" }: { shape?: "line" | "short" | "avatar" | "badge" | "chart" }) {
  return <span className={"skeleton-block skeleton-" + shape} />;
}

function SkeletonCard({ chart = false }: { chart?: boolean }) {
  return <div className="skeleton-card">
    <Skeleton shape="short" />
    {chart ? <Skeleton shape="chart" /> : <><Skeleton /><Skeleton /></>}
  </div>;
}

function SkeletonList({ messages = false }: { messages?: boolean }) {
  return <div className="skeleton-list">
    {[0, 1, 2, 3].map(index => <div className="skeleton-row" key={index}>
      <Skeleton shape="avatar" />
      <div className="skeleton-copy">
        {messages && <Skeleton shape="short" />}
        <Skeleton />
      </div>
      {!messages && <Skeleton shape="badge" />}
    </div>)}
  </div>;
}

function Content({ layout }: { layout: Layout }) {
  switch (layout) {
    case "inline": return <Skeleton />;
    case "panel": return <SkeletonCard />;
    case "list": return <SkeletonList />;
    case "Messenger": return <div className="skeleton-chat">
      <SkeletonCard /><SkeletonList messages /><SkeletonCard />
    </div>;
    default: return <>
      <Skeleton shape="short" />
      <div className="skeleton-grid">
        <SkeletonCard chart={layout === "Coach"} />
        {layout === "Knowledge" ? <SkeletonList /> : <SkeletonCard />}
        {(layout === "Overview" || layout === "Studio") && <SkeletonCard />}
        {layout === "Overview" && <SkeletonCard chart />}
      </div>
    </>;
  }
}

export function LoadingSkeleton({ layout, children }: { layout: Layout; children: React.ReactNode }) {
  return <div className="docket-loading" data-skeleton={layout}>
    <p role="status">{children}</p>
    <div aria-busy="true" className="skeleton-region">
      <div aria-hidden="true" className="skeleton-content"><Content layout={layout} /></div>
    </div>
  </div>;
}

export function BusySpinner() {
  return <span className="docket-spinner" aria-hidden="true" />;
}
