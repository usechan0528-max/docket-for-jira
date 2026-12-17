import { createHash } from "node:crypto";
import api, { route } from "@forge/api";
import { z } from "zod";
import { parseIdentity } from "../domain/access.js";
import type { RevisionStore, Scope } from "./storage.js";
import { StudioResolverService, type ApiErrorCode, type ResolverResponse } from "./studio-resolvers.js";

const id = z.string().trim().min(1).max(255);
const kind = z.enum(["agent", "team"]);
const save = z.strictObject({
  kind, roleId: id.optional(), templateId: id.optional(), name: id, goal: z.string().max(4000).optional()
});
const publish = z.strictObject({ definitionId: id, expectedVersion: z.number().int().positive() });
const mutation = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("studio.save"), payload: save }),
  z.strictObject({ name: z.literal("studio.publish"), payload: publish })
]);
const envelope = z.strictObject({
  name: id,
  payload: z.object({ requestId: id, idempotencyKey: id.optional() }).catchall(z.unknown())
});
const project = z.object({ extension: z.object({ project: z.object({ id: z.string().regex(/^[1-9]\d*$/) }) }) });
const key = "studio:library-events:v1";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Entry = { nonce: string; at: number; event: z.infer<typeof mutation>; digest: string };

function error(requestId: string, code: ApiErrorCode = "NOT_AVAILABLE"): ResolverResponse<never> {
  return {
    ok: false, requestId, code, retryable: code === "VERSION_CONFLICT",
    safeMessage: code === "VERSION_CONFLICT" ? "Refresh and try again." :
      code === "INVALID_INPUT" ? "Check the submitted fields." : "This operation is unavailable."
  };
}

async function authorized(projectId: string | undefined, admin: boolean) {
  if (!projectId) return true;
  const response = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS`
  );
  if (!response.ok) return false;
  const grants = (await response.json())?.permissions;
  return grants?.BROWSE_PROJECTS?.havePermission === true &&
    (!admin || grants?.ADMINISTER_PROJECTS?.havePermission === true);
}

// Request IDs and idempotency keys are never persisted. Reject credential-like free text.
const credential = /(?:\b(?:authorization|password|passwd|api[-_ ]?key|secret|token)\s*[:=]|\bbearer\s+\S+|-----BEGIN .*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|ATATT3xFfGF0)|https?:\/\/[^/\s]+:[^/\s]+@)/i;

/** Only replay pure library operations. No deployment, model, personal sample or grant is synthesized. */
export async function studioCall(revisions: RevisionStore, context: unknown,
  scopeType: "personal" | "shared", payload: unknown): Promise<ResolverResponse<unknown>> {
  const input = envelope.safeParse(payload);
  if (!input.success) return error("req-unknown", "INVALID_INPUT");
  const { name, payload: { requestId, idempotencyKey, ...fields } } = input.data;
  const identity = parseIdentity(context);
  if (!identity || (scopeType !== "personal" && scopeType !== "shared")) return error(requestId);
  const { installationId, accountId } = identity;
  const projectId = scopeType === "shared" ? project.safeParse(context).data?.extension.project.id : undefined;
  if (scopeType === "shared" && !projectId) return error(requestId);
  const scope: Scope = projectId ? { area:"project", projectId, installationId }
    : { area:"personal", ownerId:accountId, installationId };

  const writing = name === "studio.save" || name === "studio.publish";
  if (!writing && !["studio.list","studio.preview","skills.validate"].includes(name)) return error(requestId);
  const parsed = mutation.safeParse({name, payload:fields});
  if (writing && (!idempotencyKey || !parsed.success ||
      Object.values(parsed.data.payload).some(v => typeof v === "string" && credential.test(v)))) {
    return error(requestId, "INVALID_INPUT");
  }

  try {
    if (!await authorized(projectId, writing)) return error(requestId);
    let at = Date.now();
    const bound = async (actor: string, target: string) => actor === accountId && target === projectId;
    const service = new StudioResolverService({
      nowMs: () => at,
      // Historical mutations have already passed admin checks. Incoming writes are checked separately.
      ports: { isProjectMember: bound, isProjectAdmin: bound }
    });
    const call = async (method: string, args: Record<string, unknown>) => {
      const response = await service.invoke(method, context, { ...args, requestId, scopeType, projectId });
      return response.ok ? response : error(requestId, response.code);
    };
    if (name === "skills.validate") {
      const skill = z.strictObject({ definition:z.record(z.string(),z.unknown()) }).safeParse(fields);
      if (!skill.success) return error(requestId,"INVALID_INPUT");
      return await call(name,skill.data);
    }

    const row = await revisions.read<Entry[]>(scope,key);
    const log = row?.value ?? [];
    if (!Array.isArray(log) || log.length !== (row?.version ?? 0)) return error(requestId);
    const nonce = hash([accountId, idempotencyKey]);
    for (const entry of log) {
      const event = mutation.parse(entry.event);
      at = entry.at;
      const previous = await call(event.name,event.payload);
      // Fail closed on incompatible template, sequence or catalog changes.
      if (!previous.ok || hash(previous.data) !== entry.digest) return error(requestId);
      if (writing && nonce === entry.nonce) {
        if (!parsed.success || hash(parsed.data) !== hash(event)) return error(requestId,"IDEMPOTENCY_CONFLICT");
        return await authorized(projectId,true) ? previous : error(requestId);
      }
    }
    at = Date.now();
    if (!parsed.success) {
      const query = name === "studio.list" ? z.strictObject({ kind:kind.optional() }) :
        z.strictObject({ definitionId:id, prompt:z.string().trim().min(1).max(4000) });
      const args = query.safeParse(fields);
      if (!args.success) return error(requestId,"INVALID_INPUT");
      const response = await call(name,args.data);
      return await authorized(projectId,false) ? response : error(requestId);
    }

    const response = await call(name, parsed.data.payload);
    if (!response.ok) return response;
    const entry: Entry = { nonce, at, event:parsed.data, digest:hash(response.data) };
    if (!await authorized(projectId,true)) return error(requestId);
    await revisions.transition<Entry[],void>(scope,key,[],events => {
      if (events.length !== log.length) throw Error("VERSION_CONFLICT");
      return {state:[...events, entry],result:undefined};
    });
    return response;
  } catch (cause) {
    if (cause instanceof Error && (cause.message === "VERSION_CONFLICT" ||
        cause.message === "UNIQUE constraint failed: docket_state.record_key" ||
        ("code" in cause && cause.code === "ER_DUP_ENTRY"))) return error(requestId,"VERSION_CONFLICT");
    return error(requestId);
  }
}
