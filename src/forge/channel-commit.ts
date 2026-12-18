import type { StudioDeploymentState } from "./studio-deployments";
import { scopeKey, type RevisionStore, type Scope } from "./storage";

const directory = "messenger:deployments";
const deployments = "studio:deployments:v1";
type Directory = { version: number; rooms: readonly {deploymentId: string}[] };
const conflict = (): never => { throw Error("VERSION_CONFLICT"); };

/** A directory projection becomes readable only after Studio commits that exact revision. */
export async function directoryCommitted(store: RevisionStore, scope: Scope,
  record: {version:number; value:Directory} | null) {
  if (!record) return true;
  if (record.version !== record.value.version) return false;
  const source = await store.read<StudioDeploymentState>(scope, deployments);
  if (source) return source.value.channelDirectoryVersion === record.version;
  // Legacy Studio could fail before its first deployment row. Standalone channels
  // use their own assignment IDs and do not require a Studio deployment.
  return !record.value.rooms.some(r => /^asgn-[ps]-[a-f0-9]{8}-[0-9]+$/.test(r.deploymentId));
}

/**
 * One adapter per resolver invocation. Publish a complete projection guarded by
 * the source row, then fence the source commit by that projection's SQL version.
 * A retry replaces an abandoned projection without ever reusing its version.
 */
export function studioChannelStore(store: RevisionStore, recheck: () => Promise<boolean>,
  mode: "normal" | "reconcile" = "normal"): RevisionStore {
  let pending: {key:string; version:number} | undefined;
  const adapter: RevisionStore = Object.create(store);
  adapter.transition = async function<T,R>(scope: Scope, resource: string, initial: T,
    reduce: (state:T) => {state:T; result:R}, guard?: Parameters<RevisionStore["transition"]>[4]): Promise<R> {
    if (resource !== directory && resource !== deployments)
      return store.transition(scope, resource, initial, reduce, guard);
    if (guard || scope.area === "execution" || !await recheck()) throw Error("NOT_AVAILABLE");
    const key = scopeKey(scope, deployments);
    if (resource === deployments) {
      const publication = pending;
      if (publication && publication.key !== key) return conflict();
      return store.transition(scope, deployments, initial, current => {
        const next = reduce(current);
        const version = (next.state as StudioDeploymentState).channelDirectoryVersion;
        if (version !== (publication?.version ?? (current as StudioDeploymentState).channelDirectoryVersion))
          return conflict();
        return next;
      }, publication && {resource:directory, version:publication.version});
    }
    if (pending) return conflict();
    // Seed a version-zero logical state to give even the first projection a SQL guard.
    let source = await store.read<StudioDeploymentState>(scope, deployments);
    if (!source) {
      const empty: StudioDeploymentState = { stateVersion:0, channelDirectoryVersion:0,
        assignmentEpoch:0, revocationEpoch:0, usedAssignmentIds:[], deployments:[] };
      await store.transition(scope, deployments, empty, state => {
        if (state.stateVersion !== 0) return conflict();
        return {state,result:undefined};
      });
      source = await store.read<StudioDeploymentState>(scope, deployments);
      if (!source) return conflict();
    }
    const committed = source.value.channelDirectoryVersion;
    const version = await store.transition(scope, directory, initial, old => {
      const actual = (old as Directory).version;
      if (!Number.isSafeInteger(actual) || actual < committed) return conflict();
      // Recovery must match the observed physical revision. Normal retries match
      // the last committed logical version and replace an abandoned projection.
      const predecessor = mode === "reconcile" ? actual : committed;
      const proposal = reduce({...old, version:predecessor});
      if (proposal.result !== predecessor + 1) return conflict();
      return {state:{...proposal.state, version:actual + 1},result:actual + 1};
    }, {resource:deployments,version:source.version});
    pending = {key, version};
    return version as R;
  };
  return adapter;
}
