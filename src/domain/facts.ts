/** visibilityKey must encode the current ACL, consent and deployment versions. */
export interface Snapshot {
  installationId:string;
  area:"personal"|"project";
  scopeId:string;
  projectId:string;
  visibilityKey:string;
  issueId:string;
  revision:string;
  dueAt?:number;
  complete:boolean;
}
export interface RoleVersion {
  role:string;
  rules:string;
  instructions:string;
  model:string;
}
interface Ports<F,V> {
  /** Revalidate the current revision, source ACL and grants, including before delivery. */
  allow(snapshot:Snapshot):Promise<boolean>;
  preprocess(snapshot:Snapshot):Promise<F>;
  decide(facts:F,role:RoleVersion,overdue:boolean):V|null;
  /** Only the guarded run engine may implement this port. */
  infer(facts:F,role:RoleVersion,snapshot:Snapshot):Promise<V>;
}
interface Entry<F,V> {
  readers:number;
  revision:string;
  facts:Promise<F>;
  decisions:Map<string,Promise<V>>;
}

function partition(s:Snapshot) {
  return JSON.stringify([s.installationId,s.area,s.scopeId,s.projectId,s.visibilityKey,s.issueId]);
}

/** Bounded, process-local coalescing cache. Persist only verified decisions outside it. */
export class SharedAnalysis<F,V> {
  private readonly entries = new Map<string, Entry<F,V>>();
  // Only completed entries count toward retention. Eviction must never revoke a pending read.
  private readonly idle = new Set<string>();
  constructor(private readonly ports:Ports<F,V>) {}

  invalidate(snapshot:Snapshot) {
    const key = partition(snapshot);
    this.entries.delete(key);
    this.idle.delete(key);
  }

  async evaluate(s:Snapshot, roles:readonly RoleVersion[], now:number) {
    const key = partition(s);
    if (!s.complete || ![s.installationId,s.scopeId,s.projectId,s.visibilityKey,s.issueId,s.revision].every(Boolean)
      || (s.area==="project" && s.scopeId!==s.projectId) || !Number.isFinite(now)
      || (s.dueAt!==undefined && !Number.isFinite(s.dueAt))) {
      this.invalidate(s);
      return null;
    }
    let entry:Entry<F,V>|undefined;
    try {
      if (!await this.ports.allow(s)) { this.invalidate(s); return null; }
      entry = this.entries.get(key);
      if (entry?.revision !== s.revision) {
        entry = {readers:0,revision:s.revision, facts:Promise.resolve().then(()=>this.ports.preprocess(s)), decisions:new Map()};
        this.entries.set(key,entry);
      }
      this.idle.delete(key);
      entry.readers++;
      const current = entry;
      const valid = async () => await this.ports.allow(s) && this.entries.get(key)===current;
      const facts = await current.facts;
      if (!await valid()) throw Error("STALE");
      const overdue = s.dueAt!==undefined && now>=s.dueAt;
      const results = await Promise.all(roles.map(async role=>{
        const id = JSON.stringify([role.role,role.rules,role.instructions,role.model,s.dueAt,overdue]);
        let job = current.decisions.get(id);
        if (!job) {
          job = Promise.resolve().then(async()=>{
            const value = this.ports.decide(structuredClone(facts),role,overdue);
            if (value!==null) return value;
            if (!await valid()) throw Error("STALE");
            return this.ports.infer(structuredClone(facts),role,s);
          });
          current.decisions.set(id,job);
          if (current.decisions.size > 128) current.decisions.delete(current.decisions.keys().next().value!);
        }
        return {role:role.role, value:structuredClone(await job)};
      }));
      if (!await valid()) throw Error("STALE");
      return results;
    } catch {
      if (!entry || this.entries.get(key)===entry) this.invalidate(s);
      return null;
    } finally {
      if (entry && --entry.readers===0 && this.entries.get(key)===entry) {
        this.idle.add(key);
        if (this.idle.size>2048) {
          const oldest = this.idle.values().next().value!;
          this.idle.delete(oldest);
          this.entries.delete(oldest);
        }
      }
    }
  }
}
