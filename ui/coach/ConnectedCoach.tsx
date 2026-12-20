import { LoadingSkeleton } from "../components/Skeleton";
import React, { useEffect, useState } from "react";
import type { InsightsResult } from "../../src/domain/insights/index";
import {
  COACHING_MODES,
  planCoaching,
  type CoachingGoal,
  type CoachingMode,
  type CoachingPlanResult,
  type QuietHoursWindow
} from "../../src/domain/coach/index";
import { CoachBriefView, CoachSettingsForm, type CoachBriefData } from "./CoachBrief";
import { AccessError, StatusNote, type Density } from "../components/Workspace";
import { CoachView } from "./CoachView";
import type { TrackCBridgeClient } from "../studio/trackCClient";

export interface ConnectedCoachProps {
  readonly density: Density;
  readonly client: TrackCBridgeClient;
  readonly initialState?: {
    readonly consentActive: boolean;
    readonly insights: InsightsResult;
    readonly coachingPlan: CoachingPlanResult;
    readonly goals: readonly CoachingGoal[];
    readonly brief?: CoachBriefData;
  };
}

export function ConnectedCoach({ density, client, initialState }: ConnectedCoachProps) {
  const [consentActive, setConsentActive] = useState(initialState?.consentActive ?? false);
  const [insights, setInsights] = useState<InsightsResult>(
    initialState?.insights ?? { status: "consent_required", consentVersion: 0, metrics: null }
  );
  const [coachingPlan, setCoachingPlan] = useState<CoachingPlanResult>(
    initialState?.coachingPlan ??
      planCoaching({ ownerAccountId: "", active: false, consentVersion: 0 }, { sampleIds: [] }, [])
  );
  const [goals, setGoals] = useState<readonly CoachingGoal[]>(initialState?.goals ?? []);
  const [evidence,setEvidence]=useState<{waiting:number;approvals:number;risks:number}|null>();
  const [brief, setBrief] = useState<CoachBriefData | undefined>(initialState?.brief);
  const [quietHours, setQuietHours] = useState<QuietHoursWindow | null>(
    initialState?.brief?.status === "ok" ? initialState.brief.settings?.quietHoursUtc ?? null : null);
  const [exported, setExported] = useState<string>("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">(initialState ? "ready" : "loading");
  const [notice, setNotice] = useState<string>("");

  async function refresh() {
    setStatus("loading");
    try {
      const data = await client.getInsightsAndCoach();
      setConsentActive(data.consentActive);
      setInsights(data.insights);
      setCoachingPlan(data.coachingPlan);
      setGoals(data.goals);
      setEvidence(data.evidenceSummary);
      // The live host returns both views from one permission-checked snapshot.
      const nextBrief = data.consentActive ? data.brief ?? await client.getCoachBrief?.().catch(() => undefined) : undefined;
      setBrief(nextBrief);
      setQuietHours(nextBrief?.status === "ok" ? nextBrief.settings?.quietHoursUtc ?? null : null);
      setStatus("ready");
    } catch {
      setConsentActive(false);
      setInsights({ status: "consent_required", consentVersion: 0, metrics: null });
      setGoals([]);
      setEvidence(undefined);
      setBrief(undefined);
      setExported("");
      setStatus("error");
    }
  }

  useEffect(() => {
    if (!initialState) void refresh();
  }, []);

  if (status === "loading") return <LoadingSkeleton layout="Coach">Loading Work Insights &amp; Coach…</LoadingSkeleton>;
  if (status === "error") return <AccessError onRetry={() => void refresh()} />;

  return (
    <div className="coach-connected">
      {consentActive && evidence!==undefined && <StatusNote title="Current Jira context">
        {evidence ? `${evidence.waiting} waiting · ${evidence.approvals} approvals · ${evidence.risks} risks`
                  : "Jira evidence unavailable."}
      </StatusNote>}
      {notice && <StatusNote title="Work Coach">{notice}</StatusNote>}

      {consentActive && !client.saveCoachSettings && (
        <div className="docket-fields">
          <label htmlFor="coach-mode-select">Coaching mode</label>
          <select
            id="coach-mode-select"
            value={coachingPlan.mode}
            onChange={async (e) => {
              const mode = e.currentTarget.value as CoachingMode;
              const nextPlan = await client.setCoachingMode(mode);
              setCoachingPlan(nextPlan);
              setNotice(`Coaching mode updated to ${mode}.`);
            }}
          >
            {COACHING_MODES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
      )}
      {consentActive && client.saveCoachSettings && (
        <CoachSettingsForm key={`${coachingPlan.mode}:${coachingPlan.weeklyCap}:${quietHours?.startHour}:${quietHours?.endHour}`}
          mode={coachingPlan.mode} weeklyCap={coachingPlan.weeklyCap} quietHoursUtc={quietHours}
          onSave={async settings => {
            try {
              const saved = await client.saveCoachSettings!(settings);
              setQuietHours(saved.quietHoursUtc);
              setNotice("Coach settings saved.");
              await refresh();
            } catch { setNotice("Coach settings were not saved. Reload and try again."); }
          }} />
      )}
      {consentActive && brief && <CoachBriefView brief={brief} />}

      <CoachView
        scopeLabel="Personal · Work Insights & Coach"
        density={density}
        consentActive={consentActive}
        insights={insights}
        coachingPlan={coachingPlan}
        goals={goals}
        onToggleConsent={async (nextActive) => {
          if (!nextActive) {
            setBrief(undefined);
            setQuietHours(null);
            setEvidence(undefined);
            setGoals([]);
            setExported("");
          }
          await client.setInsightsConsent(nextActive);
          setNotice(
            nextActive
              ? "Consent granted. Loading personal 30-day work insights."
              : "Consent revoked. Coaching stopped, and your goals, coach settings, feedback and pending coach proposals were removed."
          );
          await refresh();
        }}
        onFeedback={async (suggestionId, decision) => {
          const result = await client.recordCoachFeedback(suggestionId, decision);
          setNotice(result && result.memoryProposal
            ? `Recorded "${decision}" feedback. Work Coach proposed a memory. Nothing is saved until you approve it in Knowledge & Memory.`
            : `Recorded "${decision}" feedback (no automatic schedule, skill, permission, or memory changes).`);
        }}
        onExport={async (format) => {
          const out = await client.exportCoachReport(format);
          setExported(out);
          setNotice(`Exported Work Coach report (${format.toUpperCase()}).`);
        }}
      />

      {exported && <pre aria-label="Exported Work Coach report">{exported}</pre>}
    </div>
  );
}
