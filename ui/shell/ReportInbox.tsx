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

export default function ReportInbox() {
  const [items, setItems] = useState<Report[]>();
  const [error, setError] = useState("");
  const serial = useRef(0);
  const writing = useRef(false);
  const refresh = useCallback(async (report?: Report) => {
    if (writing.current) return;
    const ticket = ++serial.current;
    setItems(undefined);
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
      const rows = inbox.parse(await boundedRead(callStudio("reports.inbox")));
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
    {error ? <p role="alert">{error}</p> : !items ? <p role="status">Checking reports…</p> :
      !items.length ? <p role="status">No reports available.</p> :
      <ul className="report-inbox">{items.map(row => <li key={row.incidentId}>
        <strong>{row.severity}</strong> · <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleString()}</time>
        <p>{row.summary}</p>
        {row.acknowledged ? <span>Acknowledged</span> :
          <button type="button" onClick={() => void refresh(row)}>Acknowledge</button>}
      </li>)}</ul>}
  </section>;
}
