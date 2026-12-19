import { z } from "zod";
import {
  REPORT_EVENTS, REPORT_SEVERITIES, decideReport, defaultReportingSettings, validateReportingSettings,
  type ReportDecision, type ReportingSettings
} from "../domain/reports.js";
import type { LibraryScope } from "../domain/library/types.js";
import type { RevisionStore, Scope } from "./storage.js";

const RESOURCE = "studio:reporting:v1";
const DAY = 86_400_000;

interface Stored { version: number; settings: ReportingSettings; updatedAt: string | null }
export interface ReportingSettingsView extends Stored {}

/**
 * One person's reporting settings (P08), kept in their personal area. A project library has none:
 * who is told about what is always a personal choice, and a report still needs the recipient's own
 * access to the evidence when it is delivered.
 */
export class StudioReportingStore {
  constructor(private readonly revisions: RevisionStore, private readonly nowMs: () => number = () => Date.now()) {}

  private scope(scope: LibraryScope): Scope {
    if (scope.scopeType !== "personal") throw Error("NOT_AVAILABLE");
    return { installationId: scope.installationId, area: "personal", ownerId: scope.ownerAccountId };
  }

  async get(scope: LibraryScope): Promise<ReportingSettingsView> {
    const row = await this.revisions.read<Stored>(this.scope(scope), RESOURCE);
    return row?.value ?? { version: 0, settings: defaultReportingSettings(), updatedAt: null };
  }

  /** Replaces the settings when the caller saw the current version. */
  async save(scope: LibraryScope, expectedVersion: number, input: unknown): Promise<ReportingSettingsView> {
    const settings = validateReportingSettings(input);
    const updatedAt = new Date(this.nowMs()).toISOString();
    return this.revisions.transition<Stored, Stored>(this.scope(scope), RESOURCE,
      { version: 0, settings: defaultReportingSettings(), updatedAt: null }, current => {
        if (current.version !== expectedVersion) throw Error("VERSION_CONFLICT");
        // Snoozes that have already ended are not kept.
        const now = this.nowMs();
        const next: Stored = { version: current.version + 1, updatedAt, settings: { ...settings,
          snoozeUntil: settings.snoozeUntil !== null && settings.snoozeUntil > now ? settings.snoozeUntil : null,
          snoozedIncidents: Object.fromEntries(Object.entries(settings.snoozedIncidents).filter(([, until]) => until > now)) } };
        return { state: next, result: next };
      });
  }

  /** Snoozes everything except critical reports for some minutes, or one incident. Zero minutes ends the snooze. */
  async snooze(scope: LibraryScope, expectedVersion: number, minutes: number, incidentId?: string): Promise<ReportingSettingsView> {
    const current = await this.get(scope);
    const until = minutes > 0 ? this.nowMs() + minutes * 60_000 : null;
    const snoozedIncidents = { ...current.settings.snoozedIncidents };
    if (incidentId) {
      if (until) snoozedIncidents[incidentId] = until;
      else delete snoozedIncidents[incidentId];
    }
    return this.save(scope, expectedVersion, incidentId ? { ...current.settings, snoozedIncidents }
      : { ...current.settings, snoozeUntil: until });
  }

  /**
   * Where a sample report would go under the saved settings. Recipients are placeholders, no evidence
   * is read and nothing is sent. Snoozes are left out so the answer shows the standing rules.
   */
  async preview(scope: LibraryScope, input: unknown): Promise<ReportDecision & { snoozedUntil: number | null }> {
    const sample = z.strictObject({
      eventType: z.enum(REPORT_EVENTS), severity: z.enum(REPORT_SEVERITIES), issueKey: z.string().trim().min(1).max(64).optional(),
      leaderAvailable: z.boolean(), hasChannel: z.boolean(), localMinute: z.number().int().min(0).max(1439)
    }).parse(input);
    const { settings } = await this.get(scope);
    const now = Math.floor(this.nowMs() / DAY) * DAY + sample.localMinute * 60_000;
    const decision = decideReport({ ...settings, snoozeUntil: null, snoozedIncidents: {} },
      { incidentId: "preview", version: 1, eventType: sample.eventType, severity: sample.severity,
        sourceRefs: sample.issueKey ? [sample.issueKey] : ["preview"], createdAt: now },
      { owner: "you", leader: sample.leaderAvailable ? { id: "leader", kind: "user", available: true } : null,
        channel: sample.hasChannel ? "team-channel" : null, permitted: () => true },
      { now, offsetMinutes: 0 });
    return { ...decision, snoozedUntil: settings.snoozeUntil };
  }
}
