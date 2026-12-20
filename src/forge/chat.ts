import {replyAccess} from "./reply-access";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  deliverScheduled, forwardMessage, pinMessage, readMessages, sendMessage,
  type MessengerCommand, type MessengerContext, type Room
} from "../domain/messenger.js";
import { type RevisionStore, type Scope } from "./storage.js";

type Actor = { installationId: string; accountId: string };
type Reference = Parameters<MessengerContext["canRead"]>[1];

/** A short-lived server snapshot. current() must invalidate stale grants, including on CAS retries. */
export interface RoomGrant {
  scope: Exclude<Scope, { area: "execution" }>;
  room: Omit<Room, "messages">;
  scopeKey: string;
  guard?: {resource:string;version:number;executionVersion?:number};
  deliveryEpoch?: string;
  production?:import("./reply-access").ProductionChat;
  roles?: Record<string,string>;
  title: string;
  canSend: boolean;
  canPin: boolean;
  allowedCommands: readonly MessengerCommand[];
  references: (Reference & { label: string })[];
  forwardTargets?: { id: string; label: string; recipients: { id: string; name: string }[] }[];
  canRead: MessengerContext["canRead"];
  current: () => boolean;
}

export type RoomProvider = (actor: Actor, roomId: string) => Promise<RoomGrant | null>;

/** An explicit review uses exactly two consenting roles from one private team. */
export function reviewPair(grant:RoomGrant) {
  const {scope,room,roles}=grant;
  if(scope.area!=="personal" || room.kind!=="team" || !grant.production || !replyAccess(grant).enabled ||
    room.members.filter(m=>m.kind==="human").length!==1 ||
    !room.members.some(m=>m.kind==="human" && m.id===scope.ownerId)) return null;
  const agent=(role:string)=>room.members.filter(m=>m.kind==="agent" && roles?.[m.id]===role);
  const pm=agent("PM"),qa=agent("QA Engineer");
  return pm.length===1 && qa.length===1 ? {pm:pm[0]!.id,qa:qa[0]!.id} : null;
}
export type Stored = { messages: Room["messages"]; requests: string[]; schedules?: Record<string,{epoch:string;scopeKey:string}> };
type Result = { ok: true; intent?: MessengerCommand } | { ok: false; code: "NOT_AVAILABLE" };
const denied = { ok: false, code: "NOT_AVAILABLE" } as const;
const id = z.string().min(1).max(255);
export const chatRequest = z.strictObject({
  roomId: id, scopeKey: id, requestId: id,
  action: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("send"), message: z.unknown(), consent:id.optional(),relayCode:id.optional(),teamReport:z.literal(true).optional() }),
    z.strictObject({ type: z.literal("pin"), messageId: id, pinned: z.boolean() }),
    z.strictObject({ type: z.literal("save-skill"), messageId: id }),
    z.strictObject({ type: z.literal("forward"), messageId: id, destinationId: id,
      recipients: z.array(id).min(1), excerpt: z.string().min(1).max(12000) })
  ])
});

export function resource(grant: RoomGrant) {
  const { teamId, kind, id } = grant.room;
  return JSON.stringify(["messenger", teamId, kind, id]);
}

function context(actor: Actor, grant: RoomGrant, messageId: string, now: number): MessengerContext {
  return {
    actorId: actor.accountId, installationId: actor.installationId, roomIds: [grant.room.id],
    allowedCommands: grant.allowedCommands, messageId, now, canRead: grant.canRead
  };
}

export class ChatStore {
  constructor(private readonly store: RevisionStore, private readonly provider?: RoomProvider) {}

  private async grant(actor: Actor, roomId: string) {
    if (!actor.installationId || !actor.accountId || !id.safeParse(roomId).success) return null;
    const grant = await this.provider?.(actor, roomId);
    if (!grant?.current()) return null;
    const { room, scope } = grant;
    if (room.id !== roomId || scope.installationId !== actor.installationId ||
        room.installationId !== actor.installationId || !room.teamId ||
        (scope.area === "personal" && scope.ownerId !== actor.accountId) ||
        !room.members.some(m => m.id === actor.accountId && m.kind === "human")) return null;
    if (room.kind === "dm" && (room.members.length !== 2 ||
        room.members.filter(m => m.kind === "agent").length !== 1)) return null;
    return grant;
  }

  private async load(grant: RoomGrant): Promise<Room> {
    const data = await this.store.read<Stored>(grant.scope, resource(grant));
    return { ...grant.room, messages: data?.value.messages ?? [] };
  }

  async getRoom(actor: Actor, roomId: string) {
    try {
      const grant = await this.grant(actor, roomId);
      if (!grant) return null;
      const room = await this.load(grant);
      if (!grant.current()) return null;
      const references = grant.references.filter(ref => grant.canRead(actor.accountId, ref))
        .map(({ id, label, kind }) => ({ id, label, kind }));
      const visible = readMessages(room, context(actor, grant, "", Date.now()));
      const excerpts = new Map(visible.map(m => [m.id, m.text.slice(0, 240)]));
      const messages = visible.map(m => {
        const sender = room.members.find(user => user.id === m.sender);
        const legacy=sender?.kind==="agent" && m.replyScope && !m.replyDetails ? m.text.split("\n") : [];
        const details=sender?.kind==="agent" && m.replyDetails ? {
          uncertainty:m.replyDetails.uncertainty,nextAction:m.replyDetails.nextAction,
          sources:m.replyDetails.sourceMessages.flatMap(id=>excerpts.has(id)?[excerpts.get(id)!]:[])
        } : legacy.length===3 ? {uncertainty:legacy[1]!,nextAction:legacy[2]!,sources:[]} : undefined;
        return {
          id:m.id,sentAt:m.sentAt,details,text:legacy.length===3?legacy[0]!:m.text,command: m.sender === actor.accountId ? m.command : undefined, pinned: m.pinned, parentId: m.threadId,
          quote: m.quoteId ? excerpts.get(m.quoteId) : undefined,
          author: sender?.name ?? "Former member", ai: sender?.kind === "agent",
          level: m.pinned ? "Summary" as const : m.threadId ? "Detailed" as const : "Progress" as const,
          references: m.refs.flatMap(ref => references.filter(r => r.id === ref.id && r.kind === ref.kind).map(r => r.label))
        };
      });
      return {
        id: room.id, scopeKey: grant.scopeKey, title: grant.title, kind: room.kind,
        ...(reviewPair(grant)?{teamReport:true}:{}),
        replyAccess: grant.scope.area==="personal" ? replyAccess(grant) : undefined, messages, canSend: grant.canSend, canPin: grant.canPin, commands: grant.allowedCommands,
        mentions: [...room.members.filter(m=>m.kind==="agent").map(m => m.name), ...Object.keys(room.groups), "everyone",
          ...(room.leaderId ? ["leader"] : [])].map(name => "@" + name),
        references, forwardTargets: grant.forwardTargets
      };
    } catch {
      return null;
    }
  }

  /** Server clock only. Publish app-local messages, never invoke commands or tools. */
  async deliverDue(actor: Actor, roomId: string, now = Date.now()): Promise<number | null> {
    if (!Number.isSafeInteger(now) || now < 0) return null;
    const unchanged = Symbol("no delivery");
    try {
      const grant = await this.grant(actor, roomId);
      if (!grant?.canSend) return null;
      return await this.store.transition<Stored, number>(grant.scope, resource(grant),
        { messages: [], requests: [] }, state => {
          if (!grant.current() || !grant.canSend) throw Error("NOT_AVAILABLE");
          let room: Room = { ...grant.room, messages: state.messages };
          let count = 0;
          for (const item of state.messages) {
            if (item.sender !== actor.accountId || !item.sendAt || item.sendAt > now) continue;
            const binding = state.schedules?.[item.id];
            if (grant.deliveryEpoch !== undefined && (binding?.epoch !== grant.deliveryEpoch ||
                binding.scopeKey !== grant.scopeKey)) continue;
            const next = deliverScheduled(room, context(actor, grant, item.id, now), item.id);
            if (next !== room) count++;
            room = next;
          }
          // Abort the reducer before writing an empty row or incrementing a version on a no-op.
          if (!count) throw unchanged;
          if (!grant.current()) throw Error("NOT_AVAILABLE");
          return { state: { ...state, messages: room.messages }, result: count };
        },grant.guard);
    } catch (error) {
      return error === unchanged ? 0 : null;
    }
  }

  async apply(actor: Actor, input: unknown): Promise<Result> {
    const parsed = chatRequest.safeParse(input);
    if (!parsed.success) return denied;
    const { roomId, scopeKey, requestId, action } = parsed.data;
    try {
      const source = await this.grant(actor, roomId);
      if (!source || source.scopeKey !== scopeKey) return denied;
      const target = action.type === "forward" ? await this.grant(actor, action.destinationId) : source;
      if (!target || (action.type === "pin" ? !source.canPin : !source.canSend || !target.canSend)) return denied;
      const original = action.type === "forward" ? await this.load(source) : null;
      const key = createHash("sha256").update(JSON.stringify([actor.accountId, requestId])).digest("hex");
      const ctx = context(actor, target, key, Date.now());
      return await this.store.transition<Stored, Result>(target.scope, resource(target),
        { messages: [], requests: [] }, state => {
          if (!source.current() || !target.current() || state.requests.includes(key)) throw Error("NOT_AVAILABLE");
          const room = { ...target.room, messages: state.messages };
          let next = room;
          let intent: MessengerCommand | undefined;
          let schedules = state.schedules;
          switch (action.type) {
            case "send": {
              next = sendMessage(room, ctx, action.message);
              const sent = next.messages.at(-1);
              if (sent?.sendAt && target.deliveryEpoch !== undefined) {
                schedules = { ...schedules, [key]: { epoch: target.deliveryEpoch, scopeKey } };
              }
              if (sent && !sent.sendAt) {
                intent = sent.command;
                if (next!==room && intent==="/assign" && action.relayCode) sent.relayConsent=action.relayCode;
                const access=replyAccess(target);
                if (next!==room && !intent && !sent.dependencies.length && !sent.quoteId && access.enabled &&
                    (!access.consentRequired || action.consent===access.code))
                  sent.replyScope=access.code;
              }
              break;
            }
            case "pin":
              next = pinMessage(room, ctx, action.messageId, action.pinned);
              break;
            case "save-skill":
              if (!source.allowedCommands.includes("/skill") ||
                  !readMessages(room, ctx).some(m => m.id === action.messageId)) throw Error("NOT_AVAILABLE");
              intent = "/skill";
              break;
            case "forward": {
              const { type, ...confirmation } = action;
              if (!original || original.id === room.id) throw Error("NOT_AVAILABLE");
              next = forwardMessage(original, room, {
                ...ctx, roomIds: [original.id, room.id],
                canRead: (user, ref) => source.canRead(actor.accountId, ref) && target.canRead(user, ref)
              }, confirmation);
              break;
            }
          }
          if (next === room && action.type !== "save-skill") throw Error("NOT_AVAILABLE");
          return {
            state: { schedules, messages: next.messages, requests: [...state.requests, key] },
            result: intent ? { ok: true, intent } : { ok: true }
          };
        },target.guard);
    } catch {
      return denied;
    }
  }
}
