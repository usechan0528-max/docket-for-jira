import {
  areaKey, type Area, type EffectiveGuardianPolicy, type GuardianDecision, type GuardianHealth, type GuardianOverride,
  type GuardianRecord, type GuardianStore, type InstallationGuardianPolicy
} from "./types.js";
import { resolvePolicy } from "./policy.js";

interface AreaMemory {
  decisions: Map<string, GuardianDecision>;
  attempts: Map<string, number>;
  records: GuardianRecord[];
}

/** In-memory Guardian store for tests and local runs. Every area has its own memory. */
export class InMemoryGuardianStore implements GuardianStore {
  private readonly areas = new Map<string, AreaMemory>();
  private state: GuardianHealth = { consecutiveFailures: 0, isolated: false, isolatedAt: null };

  private area(area: Area): AreaMemory {
    const key = areaKey(area);
    let memory = this.areas.get(key);
    if (!memory) {
      memory = { decisions: new Map(), attempts: new Map(), records: [] };
      this.areas.set(key, memory);
    }
    return memory;
  }

  async getDecision(area: Area, key: string) {
    const found = this.area(area).decisions.get(key);
    return found ? structuredClone(found) : undefined;
  }
  async putDecision(area: Area, key: string, decision: GuardianDecision) {
    this.area(area).decisions.set(key, structuredClone(decision));
  }
  async attempts(area: Area, incidentId: string, version: number, trigger: "auto" | "explicit") {
    return this.area(area).attempts.get(JSON.stringify([incidentId, version, trigger])) ?? 0;
  }
  async addAttempt(area: Area, incidentId: string, version: number, trigger: "auto" | "explicit") {
    const key = JSON.stringify([incidentId, version, trigger]);
    const memory = this.area(area);
    memory.attempts.set(key, (memory.attempts.get(key) ?? 0) + 1);
  }
  async appendRecord(record: GuardianRecord) {
    this.area(record.area).records.push(structuredClone(record));
  }
  async listRecords(area: Area) {
    return this.area(area).records.map(r => structuredClone(r));
  }
  async health() {
    return { ...this.state };
  }
  async setHealth(health: GuardianHealth) {
    this.state = { ...health };
  }
}

/** Policy storage port with compare-and-set writes and idempotent replays. */
export interface GuardianPolicyStore {
  getInstallation(installationId: string): Promise<InstallationGuardianPolicy>;
  putInstallation(installationId: string, policy: InstallationGuardianPolicy, expectedVersion: number): Promise<boolean>;
  getOverride(area: Area): Promise<GuardianOverride | null>;
  /** expectedVersion 0 creates the override. */
  putOverride(area: Area, override: GuardianOverride, expectedVersion: number): Promise<boolean>;
  getReplay(key: string): Promise<{ signature: string; data: unknown } | undefined>;
  putReplay(key: string, value: { signature: string; data: unknown }): Promise<void>;
  effective(area: Area): Promise<EffectiveGuardianPolicy>;
}

export class InMemoryGuardianPolicyStore implements GuardianPolicyStore {
  private readonly installations = new Map<string, InstallationGuardianPolicy>();
  private readonly overrides = new Map<string, GuardianOverride>();
  private readonly replays = new Map<string, { signature: string; data: unknown }>();

  /** Every installation starts from the given default policy. */
  constructor(private readonly defaults: InstallationGuardianPolicy) {}

  async getInstallation(installationId: string) {
    return structuredClone(this.installations.get(installationId) ?? this.defaults);
  }
  async putInstallation(installationId: string, policy: InstallationGuardianPolicy, expectedVersion: number) {
    const current = await this.getInstallation(installationId);
    if (current.version !== expectedVersion) return false;
    this.installations.set(installationId, structuredClone(policy));
    return true;
  }
  async getOverride(area: Area) {
    const found = this.overrides.get(areaKey(area));
    return found ? structuredClone(found) : null;
  }
  async putOverride(area: Area, override: GuardianOverride, expectedVersion: number) {
    const current = this.overrides.get(areaKey(area));
    if ((current?.version ?? 0) !== expectedVersion) return false;
    this.overrides.set(areaKey(area), structuredClone(override));
    return true;
  }
  async getReplay(key: string) {
    const found = this.replays.get(key);
    return found ? structuredClone(found) : undefined;
  }
  async putReplay(key: string, value: { signature: string; data: unknown }) {
    this.replays.set(key, structuredClone(value));
  }
  async effective(area: Area) {
    return resolvePolicy(await this.getInstallation(area.installationId), await this.getOverride(area), area);
  }
}
