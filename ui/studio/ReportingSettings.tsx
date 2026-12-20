import { SaveButton } from "./SaveDock";
import React, { useEffect, useState } from "react";
import {
  REPORT_DESTINATIONS, REPORT_EVENTS, REPORT_SEVERITIES, REPORT_TIMINGS,
  type ReportDecision, type ReportDestination, type ReportEventType, type ReportingSettings
} from "../../src/domain/reports";
import type { ReportingSettingsView } from "../../src/forge/studio-reporting";
import { StatusNote } from "../components/Workspace";
import { failureText } from "./errors";
import type { TrackCBridgeClient } from "./trackCClient";

const EVENT_TEXT: Record<ReportEventType, string> = {
  waiting_overdue: "A request is waiting past its expected reply", reply_received: "A reply arrived on a request",
  completion_check: "A completion check needs a decision", approval_needed: "An approval is waiting",
  approval_withdrawn: "An approval was withdrawn", analysis_failed: "Analysis failed or was interrupted",
  risk_detected: "A risk was found", task_completed: "A task finished"
};
const DESTINATION_TEXT: Record<ReportDestination, string> = {
  personal: "Me (direct message)", leader: "Team leader", team_channel: "Team channel", activity_only: "Activity record only"
};
const TIMING_TEXT = { immediate: "Right away", batch_15m: "Grouped every 15 minutes", daily_digest: "Once a day" } as const;
const SEVERITY_OPTIONS = REPORT_SEVERITIES;
type Severity = typeof REPORT_SEVERITIES[number];

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const minutesOf = (value: string) => { const [h, m] = value.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };

/** One sentence saying what happens to a report, including any fallback. */
export function describeDecision(decision: ReportDecision): string {
  const where = DESTINATION_TEXT[decision.destination];
  const fallback = decision.fallback
    ? ` It was meant for ${DESTINATION_TEXT[decision.fallback.wanted].toLowerCase()}, but ${
      decision.fallback.reason === "leader_unavailable" ? "the team has no available leader"
        : decision.fallback.reason === "no_channel" ? "the team has no channel" : "that recipient cannot open the evidence"}.`
    : "";
  const why: Partial<Record<ReportDecision["reason"], string>> = {
    watched: " because the issue is on your watch list", escalated: " because nobody responded in time", reminder: " as a reminder"
  };
  if (decision.action === "deliver") return `Sent now to: ${where}${why[decision.reason] ?? ""}.${fallback}`;
  if (decision.action === "hold") return `Held for: ${where}. ${decision.reason === "quiet_hours" ? "Quiet hours are on"
    : decision.reason === "snoozed" ? "Reports are snoozed" : "It is grouped with other reports"}.${fallback}`;
  if (decision.action === "activity_only") return `Written to the activity record only. ${decision.reason === "event_off" ? "This event is turned off."
    : decision.reason === "not_watched" ? "The issue is not on your watch list." : "No message is sent."}${fallback}`;
  return decision.reason === "no_permitted_recipient" ? "Not sent. Nobody who would receive it can open the evidence."
    : "Not sent again. It was already delivered or acknowledged.";
}

export interface ReportingSettingsFormProps {
  readonly view: ReportingSettingsView;
  readonly busy?: boolean;
  readonly onSave: (settings: ReportingSettings) => void;
  readonly onSnooze: (minutes: number) => void;
  readonly now?: number;
}

/** The editable settings. Everything is local until Save; nothing here sends a report. */
export function ReportingSettingsForm({ view, busy = false, onSave, onSnooze, now = Date.now() }: ReportingSettingsFormProps) {
  const [draft, setDraft] = useState<ReportingSettings>(view.settings);
  const [watched, setWatched] = useState(view.settings.watchedIssues.join(", "));
  const [condition, setCondition] = useState<{ eventType: string; severity: string; watchedOnly: boolean; destination: ReportDestination }>(
    { eventType: "", severity: "", watchedOnly: false, destination: "personal" });
  const [dirty,setDirty]=useState(false);
  const set = (patch: Partial<ReportingSettings>) => {setDirty(true);setDraft(current => ({ ...current, ...patch }));};
  const snoozed = view.settings.snoozeUntil !== null && view.settings.snoozeUntil > now;

  return (
    <form className="studio-panel docket-fields" aria-label="Reporting settings" onChange={()=>setDirty(true)} aria-busy={busy}
      onSubmit={e => {
        e.preventDefault();
        onSave({ ...draft, watchedIssues: [...new Set(watched.split(",").map(key => key.trim()).filter(Boolean))] });
      }}>
      <h3>Reporting</h3>
      <p className="studio-muted">
        Team leader reports go to the direct manager shown in Team Playground when one is assigned. A report is only delivered to someone who can open its
        evidence at that moment. Everything is also written to the activity record.
      </p>

      <fieldset>
        <legend>Report these events</legend>
        {REPORT_EVENTS.map(event => (
          <label key={event}>
            <input type="checkbox" checked={draft.events[event]}
              onChange={e => set({ events: { ...draft.events, [event]: e.currentTarget.checked } })} />
            {EVENT_TEXT[event]}
          </label>
        ))}
      </fieldset>

      <table className="report-severity" aria-label="Destination and timing by severity">
        <thead><tr><th scope="col">Severity</th><th scope="col">Send to</th><th scope="col">When</th></tr></thead>
        <tbody>
          {SEVERITY_OPTIONS.map(severity => (
            <tr key={severity}>
              <th scope="row">{severity}</th>
              <td>
                <select aria-label={`${severity} destination`} value={draft.severity[severity].destination}
                  onChange={e => set({ severity: { ...draft.severity, [severity]: { ...draft.severity[severity], destination: e.currentTarget.value as ReportDestination } } })}>
                  {REPORT_DESTINATIONS.map(d => <option key={d} value={d}>{DESTINATION_TEXT[d]}</option>)}
                </select>
              </td>
              <td>
                <select aria-label={`${severity} timing`} value={draft.severity[severity].timing}
                  onChange={e => set({ severity: { ...draft.severity, [severity]: { ...draft.severity[severity], timing: e.currentTarget.value as keyof typeof TIMING_TEXT } } })}>
                  {REPORT_TIMINGS.map(t => <option key={t} value={t}>{TIMING_TEXT[t]}</option>)}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <details><summary>Conditions ({draft.conditions.length}) and leader fallback</summary>
      <fieldset>
        <legend>Check these rules in order before applying severity settings</legend>
        {draft.conditions.map((item, index) => (
          <p key={item.id}>
            {index + 1}. {item.when.eventType ? EVENT_TEXT[item.when.eventType] : "Any event"}
            {item.when.severity ? ` · ${item.when.severity}` : ""}{item.when.watchedOnly ? " · watched issues only" : ""}
            {" → "}{DESTINATION_TEXT[item.destination]}{" "}
            <button type="button" aria-label={`Remove condition ${index + 1}`}
              onClick={() => set({ conditions: draft.conditions.filter(c => c.id !== item.id) })}>Remove</button>
          </p>
        ))}
        <label htmlFor="report-condition-event">When the event is</label>
        <select id="report-condition-event" value={condition.eventType} onChange={e => setCondition({ ...condition, eventType: e.currentTarget.value })}>
          <option value="">Any event</option>
          {REPORT_EVENTS.map(event => <option key={event} value={event}>{EVENT_TEXT[event]}</option>)}
        </select>
        <label htmlFor="report-condition-severity">and the severity is</label>
        <select id="report-condition-severity" value={condition.severity} onChange={e => setCondition({ ...condition, severity: e.currentTarget.value })}>
          <option value="">Any severity</option>
          {SEVERITY_OPTIONS.map(severity => <option key={severity} value={severity}>{severity}</option>)}
        </select>
        <label>
          <input type="checkbox" checked={condition.watchedOnly} onChange={e => setCondition({ ...condition, watchedOnly: e.currentTarget.checked })} />
          only for watched issues
        </label>
        <label htmlFor="report-condition-destination">send to</label>
        <select id="report-condition-destination" value={condition.destination}
          onChange={e => setCondition({ ...condition, destination: e.currentTarget.value as ReportDestination })}>
          {REPORT_DESTINATIONS.map(d => <option key={d} value={d}>{DESTINATION_TEXT[d]}</option>)}
        </select>
        <button type="button" disabled={draft.conditions.length >= 20}
          onClick={() => set({ conditions: [...draft.conditions, {
            id: `c${Math.max(0, ...draft.conditions.map(c => Number(c.id.slice(1)) || 0)) + 1}`,
            when: { ...(condition.eventType ? { eventType: condition.eventType as ReportEventType } : {}),
              ...(condition.severity ? { severity: condition.severity as Severity } : {}),
              ...(condition.watchedOnly ? { watchedOnly: true } : {}) },
            destination: condition.destination }] })}>
          Add condition
        </button>
      </fieldset>

      <fieldset>
        <legend>If the team leader is not available</legend>
        <select aria-label="Leader fallback" value={draft.leaderFallback}
          onChange={e => set({ leaderFallback: e.currentTarget.value as ReportingSettings["leaderFallback"] })}>
          <option value="personal">Send it to me and say that it was redirected</option>
          <option value="activity_only">Do not send it; write it to the activity record</option>
        </select>
        <p className="studio-muted">This applies when a team has no leader, its AI leader is paused, or the leader cannot open the evidence. A redirected report always says so.</p>
      </fieldset>

      </details>
      <details><summary>Quiet hours and reminders</summary>
      <fieldset>
        <legend>Quiet hours</legend>
        <label>
          <input type="checkbox" checked={draft.quietHours.enabled}
            onChange={e => set({ quietHours: { ...draft.quietHours, enabled: e.currentTarget.checked } })} />
          Hold reports during quiet hours
        </label>
        <div hidden={!draft.quietHours.enabled}>
        <label htmlFor="report-quiet-start">From (24-hour)</label>
        <input id="report-quiet-start" type="text" inputMode="text" placeholder="HH:MM" required pattern="([01][0-9]|2[0-3]):[0-5][0-9]" maxLength={5} defaultValue={clock(draft.quietHours.startMinute)}
          disabled={!draft.quietHours.enabled} onChange={e => e.currentTarget.validity.valid && set({ quietHours: { ...draft.quietHours, startMinute: minutesOf(e.currentTarget.value) } })} />
        <label htmlFor="report-quiet-end">Until</label>
        <input id="report-quiet-end" type="text" inputMode="text" placeholder="HH:MM" required pattern="([01][0-9]|2[0-3]):[0-5][0-9]" maxLength={5} defaultValue={clock(draft.quietHours.endMinute)}
          disabled={!draft.quietHours.enabled} onChange={e => e.currentTarget.validity.valid && set({ quietHours: { ...draft.quietHours, endMinute: minutesOf(e.currentTarget.value) } })} />
        <label>
          <input type="checkbox" checked={draft.quietHours.allowCritical}
            onChange={e => set({ quietHours: { ...draft.quietHours, allowCritical: e.currentTarget.checked } })} />
          Critical reports still come through
        </label></div>
      </fieldset>

      <fieldset>
        <legend>Repeats</legend>
        <label htmlFor="report-duplicate">Do not repeat the same report within (minutes)</label>
        <input id="report-duplicate" type="number" min={0} max={10080} value={draft.duplicateWindowMinutes}
          onChange={e => set({ duplicateWindowMinutes: Number(e.currentTarget.value) })} />
        <label>
          <input type="checkbox" checked={draft.reminder.enabled}
            onChange={e => set({ reminder: { ...draft.reminder, enabled: e.currentTarget.checked } })} />
          Remind when nobody responded
        </label>
        <div hidden={!draft.reminder.enabled}>
        <label htmlFor="report-reminder-after">Remind after (minutes)</label>
        <input disabled={!draft.reminder.enabled} id="report-reminder-after" type="number" min={1} max={10080} value={draft.reminder.afterMinutes}
          onChange={e => set({ reminder: { ...draft.reminder, afterMinutes: Number(e.currentTarget.value) } })} />
        <label htmlFor="report-reminder-max">Reminders at most</label>
        <input disabled={!draft.reminder.enabled} id="report-reminder-max" type="number" min={0} max={10} value={draft.reminder.max}
          onChange={e => set({ reminder: { ...draft.reminder, max: Number(e.currentTarget.value) } })} /></div>
        <label>
          <input type="checkbox" checked={draft.escalation.enabled}
            onChange={e => set({ escalation: { ...draft.escalation, enabled: e.currentTarget.checked } })} />
          Bring it to me when nobody responded
        </label>
        <div hidden={!draft.escalation.enabled}>
        <label htmlFor="report-escalate-after">Escalate after (minutes)</label>
        <input disabled={!draft.escalation.enabled} id="report-escalate-after" type="number" min={1} max={10080} value={draft.escalation.afterMinutes}
          onChange={e => set({ escalation: { ...draft.escalation, afterMinutes: Number(e.currentTarget.value) } })} />
        </div>
      </fieldset>
      </details>
      <details><summary>Watched issues ({watched.split(",").filter(k=>k.trim()).length})</summary>
      <fieldset>
        <legend>Watch list</legend>
        <label htmlFor="report-watched">Issue keys, comma-separated</label>
        <input id="report-watched" value={watched} maxLength={4000} onChange={e => setWatched(e.currentTarget.value)} />
        <label htmlFor="report-watch-mode">Use the watch list to</label>
        <select id="report-watch-mode" value={draft.watchMode} onChange={e => set({ watchMode: e.currentTarget.value as ReportingSettings["watchMode"] })}>
          <option value="all">Report every issue the same way</option>
          <option value="watched_first">Send watched issues to me right away</option>
          <option value="watched_only">Report watched issues only</option>
        </select>
      </fieldset>

      </details>
      <SaveButton active={dirty} disabled={busy} label="Save report preferences">Save reporting settings</SaveButton>
      <span className="studio-muted">{view.version ? `Saved version ${view.version}` : "Using the defaults"}</span>

      <fieldset>
        <legend>Snooze</legend>
        <p className="studio-muted">
          {snoozed ? `Snoozed until ${new Date(view.settings.snoozeUntil!).toISOString().slice(0, 16).replace("T", " ")} UTC.` : "Reports are not snoozed."}
          {" "}Critical reports are never snoozed. Held reports are delivered when the snooze ends.
        </p>
        <button type="button" disabled={busy} onClick={() => onSnooze(60)}>Snooze 1 hour</button>
        <button type="button" disabled={busy} onClick={() => onSnooze(480)}>Snooze 8 hours</button>
        {snoozed && <button type="button" disabled={busy} onClick={() => onSnooze(0)}>End snooze</button>}
      </fieldset>
    </form>
  );
}

/** Loads, saves and previews the caller's own reporting settings. */
export function ReportingSettingsPanel({ client, initial }: { readonly client: TrackCBridgeClient; readonly initial?: ReportingSettingsView }) {
  const [view, setView] = useState<ReportingSettingsView | undefined>(initial);
  const [state, setState] = useState<"loading" | "ready" | "busy" | "error">(initial ? "ready" : "loading");
  const [notice, setNotice] = useState("");
  const [sample, setSample] = useState({ eventType: "waiting_overdue" as ReportEventType, severity: "High" as Severity,
    issueKey: "", leaderAvailable: true, hasChannel: true, localMinute: 600 });
  const [preview, setPreview] = useState("");
  const available = !!client.getReportingSettings && !!client.saveReportingSettings;

  useEffect(() => {
    if (initial || !client.getReportingSettings) return;
    let live = true;
    client.getReportingSettings().then(loaded => { if (live) { setView(loaded); setState("ready"); } })
      .catch(() => { if (live) setState("error"); });
    return () => { live = false; };
  }, []);

  if (!available) return null;
  if (state === "loading") return <StatusNote title="Reporting">Loading your reporting settings…</StatusNote>;
  if (state === "error" || !view) return <StatusNote title="Reporting">Reporting settings are unavailable. Refresh and check your access.</StatusNote>;

  async function run(action: () => Promise<ReportingSettingsView>, message: string) {
    setState("busy");
    setNotice("");
    try { setView(await action()); setNotice(message); }
    catch (cause) { setNotice(failureText(cause)); }
    finally { setState("ready"); }
  }

  return (
    <section aria-label="Reporting" className="report-settings">
      <details className="studio-fold"><summary>Reporting preferences</summary>
      {notice && <p role="status">{notice}</p>}
      <ReportingSettingsForm key={view.version} view={view} busy={state === "busy"}
        onSave={settings => void run(() => client.saveReportingSettings!(view.version, settings), "Reporting settings saved.")}
        onSnooze={minutes => void run(() => client.snoozeReports!(view.version, minutes),
          minutes ? "Reports are snoozed. Critical reports still come through." : "Snooze ended.")} />
      {client.previewReport && (
        <details><summary>Preview a report</summary>
        <form className="studio-panel docket-fields" aria-label="Try a report"
          onSubmit={async e => {
            e.preventDefault();
            try {
              const { issueKey, ...rest } = sample;
              setPreview(describeDecision(await client.previewReport!(issueKey.trim() ? { ...rest, issueKey: issueKey.trim() } : rest)));
            } catch { setPreview("Preview unavailable. Check the fields."); }
          }}>
          <h4>Try a report</h4>
          <p className="studio-muted">Shows where a report would go under the saved settings. Nothing is sent.</p>
          <div className="select-field"><label htmlFor="report-try-event">Event</label>
          <select id="report-try-event" value={sample.eventType} onChange={e => setSample({ ...sample, eventType: e.currentTarget.value as ReportEventType })}>
            {REPORT_EVENTS.map(event => <option key={event} value={event}>{EVENT_TEXT[event]}</option>)}
          </select></div>
          <div className="select-field"><label htmlFor="report-try-severity">Severity</label>
          <select id="report-try-severity" value={sample.severity} onChange={e => setSample({ ...sample, severity: e.currentTarget.value as Severity })}>
            {SEVERITY_OPTIONS.map(severity => <option key={severity} value={severity}>{severity}</option>)}
          </select></div>
          <label htmlFor="report-try-issue">Issue key (optional)</label>
          <input id="report-try-issue" value={sample.issueKey} maxLength={64} onChange={e => setSample({ ...sample, issueKey: e.currentTarget.value })} />
          <label htmlFor="report-try-time">Local time</label>
          <input id="report-try-time" type="text" inputMode="text" placeholder="HH:MM" required pattern="([01][0-9]|2[0-3]):[0-5][0-9]" maxLength={5} defaultValue={clock(sample.localMinute)}
            onChange={e => e.currentTarget.validity.valid && setSample({ ...sample, localMinute: minutesOf(e.currentTarget.value) })} />
          <label>
            <input type="checkbox" checked={sample.leaderAvailable} onChange={e => setSample({ ...sample, leaderAvailable: e.currentTarget.checked })} />
            The team has an available leader
          </label>
          <label>
            <input type="checkbox" checked={sample.hasChannel} onChange={e => setSample({ ...sample, hasChannel: e.currentTarget.checked })} />
            The team has a channel
          </label>
          <button type="submit">Show where it goes</button>
          {preview && <p role="status">{preview}</p>}
        </form></details>
      )}
      </details>
    </section>
  );
}
