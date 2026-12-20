import { LoadingSkeleton } from "../components/Skeleton";
import React, { useEffect, useState } from "react";
import type {
  SharedSkillOffer, SkillMountView, SkillSubscriptionView, SkillSuggestionView, StoredSkillDefinition
} from "../../src/domain/skills/types";
import { Confirmation, ItemList, StatusNote } from "../components/Workspace";
import type { TrackCBridgeClient } from "../studio/trackCClient";

export interface SkillJourneysProps {
  readonly client: TrackCBridgeClient;
  readonly skills: readonly StoredSkillDefinition[];
  readonly onSkillSaved: (skill: StoredSkillDefinition) => void;
  readonly onSkillRemoved: (skillId: string) => void;
  readonly announce: (message: string) => void;
}

type Loaded<T> = { state: "loading" } | { state: "error" } | { state: "ready"; items: readonly T[] };
const loading = { state: "loading" } as const;
const failed = { state: "error" } as const;
const ready = <T,>(items: readonly T[]): Loaded<T> => ({ state: "ready", items });
const split = (value: string) => [...new Set(value.split(/[\s,]+/).map(part => part.trim()).filter(Boolean))];
const isProject = (value: string) => /^[1-9]\d*$/.test(value);

function Section<T>({ label, title, data, empty, onRetry, children }: {
  label: string; title: string; data: Loaded<T>; empty: string; onRetry: () => void;
  children: (items: readonly T[]) => React.ReactNode;
}) {
  return (
    <section className="skills-panel" aria-label={label}>
      <h3>{title}</h3>
      {data.state === "loading" && <LoadingSkeleton layout="inline">Loading {title}…</LoadingSkeleton>}
      {data.state === "error" && <div className="docket-error" role="alert">
        <p>This list is unavailable. Check your access and try again.</p>
        <button type="button" onClick={onRetry}>Retry</button>
      </div>}
      {data.state === "ready" && (data.items.length === 0 ? <p className="skills-muted">{empty}</p> : children(data.items))}
    </section>
  );
}

/**
 * Skill Library journeys after a skill exists (P09): equip on agents, share, subscribe or
 * clone, extract from completed work and approve repeated-procedure suggestions.
 * Nothing here grants a permission. Lists are reloaded after every change.
 */
export function SkillJourneys({ client, skills, onSkillSaved, onSkillRemoved, announce }: SkillJourneysProps) {
  const [agents, setAgents] = useState<Loaded<SkillMountView>>(loading);
  const [offers, setOffers] = useState<Loaded<SharedSkillOffer>>(loading);
  const [subscriptions, setSubscriptions] = useState<Loaded<SkillSubscriptionView>>(loading);
  const [completed, setCompleted] = useState<Loaded<{ taskId: string; title: string }>>(loading);
  const [suggestions, setSuggestions] = useState<Loaded<SkillSuggestionView>>(loading);
  const [managedId, setManagedId] = useState("");
  const [equipRef, setEquipRef] = useState("");
  const [checked, setChecked] = useState<readonly string[] | null>(null);
  const [visibility, setVisibility] = useState<"private" | "specific_users" | "project">("specific_users");
  const [recipients, setRecipients] = useState("");
  const [allowClone, setAllowClone] = useState(false);
  const [offerProject, setOfferProject] = useState("");
  const [taskId, setTaskId] = useState("");
  const [busy, setBusy] = useState(false);

  const fetch = <T,>(call: (() => Promise<{ readonly items: readonly T[] }>) | undefined, set: (value: Loaded<T>) => void) => {
    if (!call) return set(failed);
    set(loading);
    call().then(result => set(ready(result.items)), () => set(failed));
  };
  const loadAgents = () => {
    if (!client.listSkillAgents) return setAgents(failed);
    setAgents(loading);
    client.listSkillAgents().then(result => setAgents(ready(result.agents)), () => setAgents(failed));
  };
  const loadOffers = (projectId = offerProject) => fetch(client.listSharedSkills &&
    (() => client.listSharedSkills!(isProject(projectId) ? projectId : undefined)), setOffers);
  const loadSubscriptions = () => fetch(client.listSkillSubscriptions && (() => client.listSkillSubscriptions!()), setSubscriptions);
  const loadCompleted = () => fetch(client.listCompletedTasks && (() => client.listCompletedTasks!()), setCompleted);
  const loadSuggestions = () => fetch(client.listSkillSuggestions && (() => client.listSkillSuggestions!()), setSuggestions);

  useEffect(() => {
    loadAgents(); loadOffers(); loadSubscriptions(); loadCompleted(); loadSuggestions();
  }, []);

  // One request at a time. A failure never leaves optimistic state behind: lists are reloaded instead.
  async function run(action: () => Promise<string>, failure: string, reload: () => void) {
    if (busy) return;
    setBusy(true);
    try { announce(await action()); } catch { announce(failure); }
    setBusy(false);
    reload();
  }

  const managed = skills.find(skill => skill.skillId === managedId) ?? skills[0];
  const publishedSkills = skills.filter(skill => skill.publishedVersion !== null);
  const activeSubscriptions = subscriptions.state === "ready" ? subscriptions.items.filter(sub => sub.state !== "revoked") : [];
  const equipOptions = [
    ...publishedSkills.map(skill => ({ ref: skill.skillId, label: skill.name })),
    ...activeSubscriptions.map(sub => ({ ref: sub.subscriptionId, label: `${sub.name} (subscribed v${sub.pinnedVersion})` }))
  ];
  const equip = equipOptions.find(option => option.ref === equipRef) ?? equipOptions[0];
  const selectedAgents = (items: readonly SkillMountView[]) =>
    checked ?? items.filter(agent => equip && agent.mounted.includes(equip.ref)).map(agent => agent.agentId);

  return (
    <div className="skills-layout">
      {skills.length > 0 && managed && (
        <section className="skills-panel" aria-label="Share or delete a skill">
          <h3>Share or delete</h3>
          <label htmlFor="skill-manage">Skill</label>
          <select id="skill-manage" value={managed.skillId} onChange={e => setManagedId(e.currentTarget.value)}>
            {skills.map(skill => <option key={skill.skillId} value={skill.skillId}>{skill.name} · v{skill.version} · {skill.status}</option>)}
          </select>
          {client.shareSkill && <form className="skills-form" onSubmit={e => {
            e.preventDefault();
            const list = split(recipients);
            if (visibility === "project" && !list.every(isProject)) return announce("Enter numeric Jira project IDs.");
            void run(async () => {
              await client.shareSkill!({ skillId: managed.skillId, visibility,
                ...(visibility === "specific_users" ? { accountIds: list } : visibility === "project" ? { projectIds: list } : {}),
                permissions: visibility === "private" ? [] : allowClone ? ["use", "clone"] : ["use"] });
              return visibility === "private" ? `Stopped sharing "${managed.name}". Subscribers lose access now.`
                : `Shared "${managed.name}". Recipients get the skill only, never your permissions.`;
            }, "Could not update sharing. Publish the skill first and check the recipients.", () => undefined);
          }}>
            <div className="select-field"><label htmlFor="skill-visibility">Share with</label>
            <select id="skill-visibility" value={visibility}
              onChange={e => { setVisibility(e.currentTarget.value as typeof visibility); setRecipients(""); }}>
              <option value="private">Only me</option>
              <option value="specific_users">Selected members</option>
              <option value="project">A project</option>
            </select></div>
            {visibility !== "private" && <>
              <label htmlFor="skill-recipients">{visibility === "project" ? "Jira project IDs" : "Atlassian account IDs"}</label>
              <input id="skill-recipients" required value={recipients} onChange={e => setRecipients(e.currentTarget.value)}
                aria-describedby="skill-recipients-help" />
              <small id="skill-recipients-help" className="skills-muted">
                Separate several with commas. {visibility === "project"
                  ? "Members see it only while they can browse the project." : "Only these members can see it."}
              </small>
              <label><input type="checkbox" checked={allowClone} onChange={e => setAllowClone(e.currentTarget.checked)} />
                {" "}Allow an independent copy</label>
            </>}
            <div className="skills-actions">
              <button type="submit" disabled={busy || managed.publishedVersion === null}>Update sharing</button>
              {managed.publishedVersion === null && <span className="skills-muted">Publish this skill before sharing it.</span>}
            </div>
          </form>}
          {client.deleteSkill && <Confirmation title={`Delete "${managed.name}"?`} trigger="Delete skill" confirm="Delete skill"
            onConfirm={() => void run(async () => {
              await client.deleteSkill!(managed.skillId, managed.version);
              onSkillRemoved(managed.skillId);
              setManagedId("");
              return `Deleted "${managed.name}". It was removed from every agent and is no longer shared.`;
            }, "Could not delete this skill. Reload and check that no other skill runs it.", () => { loadAgents(); })}>
            The skill is removed from every agent and subscribers lose it immediately. Independent copies made by others remain.
          </Confirmation>}
        </section>
      )}

      {client.listSkillAgents && <Section label="Equip a skill on agents" title="Equip on agents" data={agents} onRetry={loadAgents}
        empty="Create an agent in Studio to equip skills on it.">
        {items => !equip ? <p className="skills-muted">Publish a skill or subscribe to one to equip it.</p> : (
          <form className="skills-form" onSubmit={e => {
            e.preventDefault();
            const next = selectedAgents(items);
            void run(async () => {
              await client.mountSkill!(equip.ref, next);
              return `"${equip.label}" is equipped on ${next.length} agent(s). Equipping does not change any agent permission.`;
            }, "Could not update agents. An agent can carry at most 20 skills including deployment additions.",
            () => { setChecked(null); loadAgents(); });
          }}>
            <div className="select-field"><label htmlFor="skill-equip">Skill</label>
            <select id="skill-equip" value={equip.ref} onChange={e => { setEquipRef(e.currentTarget.value); setChecked(null); }}>
              {equipOptions.map(option => <option key={option.ref} value={option.ref}>{option.label}</option>)}
            </select></div>
            <fieldset>
              <legend>Agents</legend>
              {items.map(agent => {
                const on = selectedAgents(items).includes(agent.agentId);
                const full = !agent.mounted.includes(equip.ref) && agent.effectiveCount >= agent.limit;
                return <label key={agent.agentId} className="skills-row">
                  <span><input type="checkbox" checked={on} disabled={full && !on} onChange={e => {
                    const current = selectedAgents(items);
                    setChecked(e.currentTarget.checked ? [...current, agent.agentId] : current.filter(id => id !== agent.agentId));
                  }} /> {agent.name}</span>
                  <span className="skills-muted">{agent.effectiveCount} of {agent.limit} skills{full ? " · Full" : ""}</span>
                </label>;
              })}
            </fieldset>
            <button type="submit" disabled={busy || !client.mountSkill}>Save agents</button>
          </form>
        )}
      </Section>}

      {client.listSharedSkills && <section className="skills-panel" aria-label="Skills shared with you">
        <h3>Shared with you</h3>
        <form className="skills-actions" onSubmit={e => { e.preventDefault(); loadOffers(); }}>
          <label htmlFor="skill-offer-project">Project ID (optional)</label>
          <input id="skill-offer-project" inputMode="numeric" value={offerProject} onChange={e => setOfferProject(e.currentTarget.value)} />
          <button type="submit">Check</button>
        </form>
        {offers.state === "loading" && <LoadingSkeleton layout="inline">Loading shared skills…</LoadingSkeleton>}
        {offers.state === "error" && <p className="docket-error" role="alert">Nothing is available here. Check your access to the project.</p>}
        {offers.state === "ready" && (offers.items.length === 0
          ? <p className="skills-muted">No skills are shared with you{isProject(offerProject) ? " through this project" : " directly"}.</p>
          : <ItemList label="Shared skills">
            {offers.items.map(offer => (
              <li key={offer.shareId} className="skills-row">
                <div className="skills-header">
                  <strong>{offer.name}</strong>
                  <span className="docket-scope">{offer.kind} · v{offer.latestVersion} · {offer.via === "project" ? `Project ${offer.projectId}` : "Shared with you"}</span>
                </div>
                <div className="skills-actions">
                  {offer.permissions.includes("use") && client.subscribeSkill && <button type="button" disabled={busy}
                    onClick={() => void run(async () => {
                      await client.subscribeSkill!(offer.shareId, offer.latestVersion, offer.projectId);
                      return `Subscribed to "${offer.name}" at v${offer.latestVersion}. Later versions wait for your review.`;
                    }, "Could not subscribe. The skill may no longer be shared.", () => { loadSubscriptions(); loadOffers(); })}>
                    Subscribe to v{offer.latestVersion}
                  </button>}
                  {offer.permissions.includes("clone") && client.cloneSharedSkill && <button type="button" disabled={busy}
                    onClick={() => void run(async () => {
                      const copy = await client.cloneSharedSkill!(offer.shareId, `${offer.name} (copy)`, offer.projectId);
                      onSkillSaved(copy);
                      return `Saved "${copy.name}" as your own inactive draft. It will not follow the original.`;
                    }, "Could not copy this skill. It may no longer be shared.", () => loadOffers())}>
                    Make an independent copy
                  </button>}
                </div>
              </li>
            ))}
          </ItemList>)}
      </section>}

      {client.listSkillSubscriptions && <Section label="Skill subscriptions" title="Subscriptions" data={subscriptions} onRetry={loadSubscriptions}
        empty="You have no subscriptions.">
        {items => <ItemList label="Subscriptions">
          {items.map(sub => (
            <li key={sub.subscriptionId} className="skills-row">
              <div className="skills-header">
                <strong>{sub.name ?? "Unavailable skill"}</strong>
                <span className="docket-scope">{sub.state === "revoked" ? "No longer shared"
                  : sub.state === "update_available" ? `Using v${sub.pinnedVersion} · v${sub.latestVersion} available` : `Using v${sub.pinnedVersion} · Current`}</span>
              </div>
              <div className="skills-actions">
                {sub.state === "update_available" && client.repinSkillSubscription && <button type="button" disabled={busy}
                  onClick={() => void run(async () => {
                    await client.repinSkillSubscription!(sub.subscriptionId, sub.latestVersion!);
                    return `Now using v${sub.latestVersion}. Run a preview to review it.`;
                  }, "Could not switch versions. The skill may no longer be shared.", loadSubscriptions)}>
                  Use v{sub.latestVersion}
                </button>}
                {client.unsubscribeSkill && <button type="button" disabled={busy}
                  onClick={() => void run(async () => {
                    await client.unsubscribeSkill!(sub.subscriptionId);
                    return "Subscription removed. It was also removed from your agents.";
                  }, "Could not remove this subscription.", () => { loadSubscriptions(); loadAgents(); })}>
                  Unsubscribe
                </button>}
              </div>
            </li>
          ))}
        </ItemList>}
      </Section>}

      {client.listCompletedTasks && <Section label="Extract a skill from completed work" title="From completed work" data={completed} onRetry={loadCompleted}
        empty="No completed tasks are available to your AI team.">
        {items => <form className="skills-form" onSubmit={e => {
          e.preventDefault();
          const chosen = taskId || items[0]!.taskId;
          void run(async () => {
            const draft = await client.extractSkill!(chosen);
            onSkillSaved(draft);
            return `Saved "${draft.name}" as an inactive draft. Review its inputs before publishing.`;
          }, "Could not extract a skill from this task.", loadCompleted);
        }}>
          <div className="select-field"><label htmlFor="skill-extract-task">Completed task</label>
          <select id="skill-extract-task" value={taskId || items[0]!.taskId} onChange={e => setTaskId(e.currentTarget.value)}>
            {items.map(task => <option key={task.taskId} value={task.taskId}>{task.title}</option>)}
          </select></div>
          <small className="skills-muted">The project, period and priority become inputs. Task notes are never copied.</small>
          <button type="submit" disabled={busy || !client.extractSkill}>Extract draft</button>
        </form>}
      </Section>}

      {client.listSkillSuggestions && <Section label="Repeated procedure suggestions" title="Suggested from repeated work" data={suggestions} onRetry={loadSuggestions}
        empty="No procedure was repeated three times in the last 30 days.">
        {items => <ItemList label="Suggestions">
          {items.map(suggestion => (
            <li key={suggestion.key} className="skills-row">
              <strong>{suggestion.title}</strong>
              <span className="skills-muted">Completed {suggestion.occurrences} times in {suggestion.windowDays} days. Nothing is saved unless you approve.</span>
              <div className="skills-actions">
                <button type="button" disabled={busy || !client.decideSkillSuggestion} onClick={() => void run(async () => {
                  const draft = await client.decideSkillSuggestion!(suggestion.key, "accept");
                  if (draft) onSkillSaved(draft);
                  return "Saved as an inactive draft. Review and publish it when ready.";
                }, "Could not save this suggestion.", loadSuggestions)}>Save as draft</button>
                <button type="button" disabled={busy || !client.decideSkillSuggestion} onClick={() => void run(async () => {
                  await client.decideSkillSuggestion!(suggestion.key, "dismiss");
                  return "Dismissed. It will not be suggested again for 30 days.";
                }, "Could not dismiss this suggestion.", loadSuggestions)}>Dismiss</button>
              </div>
            </li>
          ))}
        </ItemList>}
      </Section>}
    </div>
  );
}
