import React, { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { boundedRead, useVisibleRead } from "./access";
import { callStudio } from "./StudioRoutes";

const inbox = z.array(z.object({
  incidentId: z.string().min(1).max(255),
  version: z.number().int().nonnegative(),
  severity: z.enum(["Critical", "High", "Normal", "Low", "Info"]),
  at: z.number().int().min(0).max(8640000000000000),
  summary: z.string().min(1).max(4000),
  acknowledged: z.boolean()
})).max(50);
type Report = z.infer<typeof inbox>[number];
const digest=z.object({
  version:z.number().int().nonnegative(),cadence:z.enum(["off","daily","weekly"]),
  generatedAt:z.number().nullable(),nextAt:z.number().nullable(),items:z.array(z.string().max(4000)).max(10)
});
type Digest=z.infer<typeof digest>;

export default function ReportInbox() {
  const [items, setItems] = useState<Report[]>();
  const [summary,setSummary]=useState<Digest>();
  const [error, setError] = useState("");
  const serial = useRef(0);
  const writing = useRef(false);
  const refresh = useCallback(async (report?: Report,change?:{cadence:Digest["cadence"];expectedVersion:number}) => {
    if (writing.current) return;
    const ticket = ++serial.current;
    setItems(undefined);
    setSummary(undefined);
    setError("");
    try {
      if (report) {
        writing.current = true;
        const reply = await boundedRead(callStudio("reports.acknowledge", {
          incidentId: report.incidentId, expectedVersion: report.version
        }));
        z.object({ acknowledged: z.literal(true) }).parse(reply);
        if (ticket !== serial.current) return;
      }
      if(change) writing.current=true;
      const [rows,snapshot]=await Promise.all([
        boundedRead(callStudio("reports.inbox")).then(data=>inbox.parse(data)),
        boundedRead(callStudio("reports.digest",change)).then(data=>digest.parse(data)).catch(()=>undefined)
      ]);
      if (ticket !== serial.current) return;
      setSummary(snapshot);
      if(change && !snapshot) setError("Digest settings could not be confirmed. Refresh before trying again.");
      // Reminders and escalation may deliver the same incident more than once.
      const latest = new Map<string, Report>();
      for (const row of rows) {
        const prior = latest.get(row.incidentId);
        if (!prior || row.version > prior.version) latest.set(row.incidentId, row);
      }
      if (ticket === serial.current) setItems([...latest.values()].sort((a,b) => b.at - a.at));
    } catch {
      if (ticket === serial.current) setError(report
        ? "Acknowledgement could not be confirmed. Refresh to check the current report."
        : "Reports unavailable. Refresh to check access again.");
    } finally {
      if (ticket === serial.current) writing.current = false;
    }
  }, []);
  useEffect(() => {
    void refresh();
    return () => { serial.current++; };
  }, [refresh]);
  useVisibleRead(refresh);

  return <section aria-label="Report inbox" style={{overflowWrap:"anywhere"}}>
    <h2>Report inbox</h2>
    <button type="button" disabled={!items && !error} onClick={() => void refresh()}>Refresh</button>
    {summary && <section aria-label="Private review digest">
      <h3>PM + QA digest</h3>
      {summary.cadence==="off"?<>
        <p>Group up to 10 recent unacknowledged private reviews for yourself. The first digest runs on the next
          five-minute check. No new AI calls or Jira changes.</p>
        <div className="docket-tools">
          {(["daily","weekly"] as const).map(cadence=><button key={cadence} type="button"
            onClick={()=>void refresh(undefined,{cadence,expectedVersion:summary.version})}>Start {cadence} digest</button>)}
        </div>
      </>:<>
        <p>{summary.cadence==="daily"?"Daily":"Weekly"} · {summary.generatedAt===null?"Waiting for the first check":
          "Last checked "+new Date(summary.generatedAt).toLocaleString("en-US")}</p>
        {!!summary.items.length && <ul>{summary.items.map((text,i)=><li key={i} style={{whiteSpace:"pre-wrap"}}>
          {text.split("\n").filter(line=>/^(PM|QA) · /.test(line)).slice(0,2).join("\n") || text}
        </li>)}</ul>}
        {summary.generatedAt!==null && !summary.items.length && <p>No pending reviews in this digest.</p>}
        <button type="button" onClick={()=>void refresh(undefined,{cadence:"off",expectedVersion:summary.version})}>
          Stop and clear digest
        </button>
        <small> Original reports stay in your inbox.</small>
      </>}
    </section>}
    {error ? <p role="alert">{error}</p> : !items ? <p role="status">Checking reports…</p> :
      !items.length ? <p role="status">No reports available.</p> :
      <ul className="report-inbox">{items.map(row => <li key={row.incidentId}>
        <strong>{row.severity}</strong> · <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleString("en-US")}</time>
        <p style={{whiteSpace:"pre-wrap"}}>{row.summary}</p>
        {row.acknowledged ? <span>Acknowledged</span> :
          <button type="button" onClick={() => void refresh(row)}>Acknowledge</button>}
      </li>)}</ul>}
  </section>;
}
