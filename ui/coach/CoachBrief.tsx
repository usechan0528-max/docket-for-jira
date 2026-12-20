import React, { useState } from "react";
import { COACHING_MODES, type CoachBrief, type CoachingMode, type QuietHoursWindow } from "../../src/domain/coach/index";
import { StatusNote } from "../components/Workspace";

export type CoachBriefData =
  | ({ readonly status: "ok"; readonly settings?: { readonly mode: CoachingMode; readonly customWeeklyCap: number | null;
      readonly quietHoursUtc: QuietHoursWindow | null } } & CoachBrief)
  | { readonly status: "consent_required" };
export interface CoachSettingsInput {
  readonly mode?: CoachingMode;
  readonly customWeeklyCap?: number | null;
  readonly quietHoursUtc?: QuietHoursWindow | null;
}

const KIND_LABEL = { scheduling: "Scheduling", priority: "Priority", follow_up: "Follow-up", focus: "Focus time" } as const;

/** Shows what was counted apart from what is guessed from it, each with the sample it rests on. */
export function CoachBriefView({ brief }: { readonly brief: CoachBriefData }) {
  if (brief.status !== "ok") return null;
  const source = (ids: readonly string[]) => ids
    .map(id => brief.observations.find(o => o.id === id)).filter(o => !!o)
    .map(o => `${o!.statement} (${o!.sampleSize} in sample)`).join(" ");
  return (
    <section className="coach-panel" aria-label="Coach brief">
      <h3>{brief.period.days === 1 ? "What the last day shows" : `What the last ${brief.period.days} days show`}</h3>
      <p className="coach-muted">Based on {brief.period.sampleSize} of your own items. Only you can see this. It is never compared with other people or sent to a manager.</p>
      <h4>Observed</h4>
      <ul aria-label="Observations">
        {brief.observations.map(o => <li key={o.id}>{o.statement} <span className="coach-muted">Sample: {o.sampleSize}</span></li>)}
      </ul>
      {!brief.sufficient ? (
        <StatusNote title="Not enough data yet">{brief.notes.join(" ")}</StatusNote>
      ) : (
        <>
          {brief.notes.length > 0 && <p className="coach-muted">{brief.notes.join(" ")}</p>}
          <h4>Possible reading</h4>
          {brief.inferences.length ? (
            <ul aria-label="Inferences">
              {brief.inferences.map(i => (
                <li key={i.id}>{i.statement} <span className="coach-muted">Inference · {i.confidence} confidence · from: {source(i.basedOn)}</span></li>
              ))}
            </ul>
          ) : <p className="coach-muted">Nothing stands out in this period.</p>}
          {brief.recommendations.length > 0 && (
            <>
              <h4>You could try</h4>
              <ul aria-label="Recommendations">
                {brief.recommendations.map(r => <li key={r.id}><strong>{KIND_LABEL[r.kind]}</strong> · {r.statement}</li>)}
              </ul>
              <p className="coach-muted">These are suggestions. Docket does not change your schedule, memory or permissions.</p>
            </>
          )}
        </>
      )}
    </section>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00 UTC`;

/** How often the coach may speak up, and when it stays quiet. */
export function CoachSettingsForm({ mode, weeklyCap, quietHoursUtc, onSave }: {
  readonly mode: CoachingMode;
  readonly weeklyCap: number;
  readonly quietHoursUtc?: QuietHoursWindow | null;
  readonly onSave: (settings: CoachSettingsInput) => Promise<void> | void;
}) {
  const [nextMode, setNextMode] = useState<CoachingMode>(mode);
  const [cap, setCap] = useState(weeklyCap);
  const [quiet, setQuiet] = useState(!!quietHoursUtc);
  const [start, setStart] = useState(quietHoursUtc?.startHour ?? 22);
  const [end, setEnd] = useState(quietHoursUtc?.endHour ?? 7);
  const invalid = quiet && start === end;
  return (
    <form className="docket-fields" aria-label="Coach frequency and quiet hours" onSubmit={e => {
      e.preventDefault();
      if (invalid) return;
      void onSave({ mode: nextMode, customWeeklyCap: nextMode === "Custom" ? cap : null,
        quietHoursUtc: quiet ? { startHour: start, endHour: end } : null });
    }}>
      <div className="select-field"><label htmlFor="coach-frequency">How often the coach may suggest something</label>
      <select id="coach-frequency" value={nextMode} onChange={e => setNextMode(e.currentTarget.value as CoachingMode)}>
        {COACHING_MODES.map(m => <option key={m} value={m}>{m}</option>)}
      </select></div>
      {nextMode === "Custom" && (
        <div className="select-field">
          <label htmlFor="coach-cap">Suggestions per week</label>
          <input id="coach-cap" type="number" min={0} max={14} value={cap}
            onChange={e => setCap(Math.max(0, Math.min(14, Math.trunc(Number(e.currentTarget.value)) || 0)))} />
        </div>
      )}
      <label><input type="checkbox" checked={quiet} onChange={e => setQuiet(e.currentTarget.checked)} /> Stay quiet during set hours</label>
      {quiet && (
        <>
          <div className="select-field"><label htmlFor="coach-quiet-start">Quiet from</label>
          <select id="coach-quiet-start" value={start} onChange={e => setStart(Number(e.currentTarget.value))}>
            {HOURS.map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select></div>
          <div className="select-field"><label htmlFor="coach-quiet-end">Until</label>
          <select id="coach-quiet-end" value={end} onChange={e => setEnd(Number(e.currentTarget.value))}>
            {HOURS.map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select></div>
          {invalid && <p role="alert" className="docket-error">Choose different start and end hours.</p>}
        </>
      )}
      <button type="submit" disabled={invalid}>Save coach settings</button>
    </form>
  );
}
