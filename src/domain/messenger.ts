import { z } from "zod";

export const MESSENGER_COMMANDS = [
  "/task", "/assign", "/status", "/schedule", "/stop", "/meeting", "/review",
  "/report", "/summary", "/skill", "/remember", "/approval", "/help"
] as const;
export type MessengerCommand = typeof MESSENGER_COMMANDS[number];

/** Room permissions are checked separately. Scheduled slash text is never executed. */
export function validCommandInput(text:string,threadId?:string,scheduled=false){
  if(!text.startsWith("/")) return true;
  const [command,...args]=text.trim().split(/\s+/);
  if(command==="/schedule") return scheduled && args.length>0 && !args[0]!.startsWith("/");
  if(scheduled) return true;
  switch(command){
    case "/help": case "/summary": case "/skill": case "/remember": case "/approval":
      return args.length===0;
    case "/status": case "/stop":
      return args.length===(threadId?0:1);
    case "/task": case "/assign": case "/meeting": case "/review": case "/report":
      return args.length>0;
    default: return false;
  }
}

const id = z.string().min(1).max(255);
const draft = z.strictObject({
  text: z.string().trim().min(1).max(12000),
  threadId: id.optional(), quoteId: id.optional(),
  sendAt: z.number().int().positive().optional(),
  refs: z.array(z.strictObject({ kind: z.enum(["attachment", "task", "issue"]), id })).max(30).default([])
});
type Reference = z.infer<typeof draft>["refs"][number];
type Member = { id: string; kind: "human" | "agent"; name: string };
export interface Room {
  id: string;
  teamId: string;
  installationId: string;
  kind: "dm" | "team" | "project" | "meeting";
  members: readonly Member[];
  leaderId?: string;
  groups: Readonly<Record<string, readonly string[]>>;
  messages: readonly Message[];
}

interface Message extends z.infer<typeof draft> {
  sentAt?: number;
  replyScope?: string;
  relayConsent?: string;
  replyDetails?: { uncertainty:string; nextAction:string; sourceMessages:string[] };
  id: string;
  sender: string;
  audience: string[];
  targets: string[];
  command?: MessengerCommand;
  pinned: boolean;
  // Access dependencies are server-only. A forwarded excerpt carries no original attachment.
  dependencies: Reference[];
}

/** Server-issued caller, fresh room membership and source checks for this invocation. */
export interface MessengerContext {
  installationId: string;
  actorId: string;
  roomIds: readonly string[];
  now: number;
  messageId: string;
  allowedCommands: readonly MessengerCommand[];
  canRead: (memberId: string, ref: Reference) => boolean;
}

function member(room: Room, ctx: MessengerContext) {
  if (room.installationId !== ctx.installationId || !ctx.roomIds.includes(room.id)) return;
  if (room.kind === "dm" && (room.members.length !== 2 ||
    room.members.filter(m => m.kind === "agent").length !== 1)) return;
  return room.members.find(m => m.id === ctx.actorId);
}

function route(room: Room, ctx: MessengerContext, text: string) {
  const command = text.startsWith("/") ? text.split(/\s/, 1)[0] as MessengerCommand : undefined;
  if (command && (!MESSENGER_COMMANDS.includes(command) || !ctx.allowedCommands.includes(command))) return null;
  const agents = room.members.filter(m => m.kind === "agent").map(m => m.id);
  const names: [string, readonly string[]][] = [
    ["everyone", agents], ["leader", room.leaderId ? [room.leaderId] : []],
    ...room.members.map((m): [string, string[]] => [m.name, [m.id]]),
    ...Object.entries(room.groups)
  ];
  names.sort(([a], [b]) => b.length - a.length);
  const targets = new Set<string>();
  for (const mention of text.matchAll(/(?:^|\s)@/g)) {
    const tail = text.slice(mention.index + mention[0].length).toLowerCase();
    const match = names.find(([name]) => tail.startsWith(name.toLowerCase()) &&
      /^(?:$|[\s,.:;!?])/.test(tail.slice(name.length)));
    if (!match?.[1].length || match[1].some(target => !room.members.some(m => m.id === target))) return null;
    for (const target of match[1]) targets.add(target);
  }
  if (room.kind === "dm") for (const m of room.members) targets.add(m.id);
  targets.delete(ctx.actorId);
  return { command, targets: [...targets] };
}

function visible(room: Room, ctx: MessengerContext) {
  if (!member(room, ctx)) return [];
  return room.messages.filter(message => message.sendAt === undefined && message.audience.includes(ctx.actorId)
    && message.dependencies.every(ref => ctx.canRead(ctx.actorId, ref)));
}

export function readMessages(room: Room, ctx: MessengerContext, query = "") {
  return visible(room, ctx).filter(m => m.text.toLowerCase().includes(query.toLowerCase()))
    .map(({ dependencies, audience, ...item }) => item);
}

function allowed(room: Room, ctx: MessengerContext, dependencies: Reference[]) {
  return room.members.every(m => dependencies.every(ref => ctx.canRead(m.id, ref)));
}

// Commands and mentions describe routing only. A separate authorized operation starts a run.
export function sendMessage(room: Room, ctx: MessengerContext, input: unknown): Room {
  const parsed = draft.safeParse(input);
  if (!parsed.success || !member(room, ctx) || room.messages.some(m => m.id === ctx.messageId)) return room;
  const data = parsed.data;
  if (data.sendAt !== undefined && data.sendAt <= ctx.now) return room;
  const routing = route(room, ctx, data.text);
  if (!routing) return room;

  const dependencies = new Set(data.refs);
  for (const parentId of [data.threadId, data.quoteId]) {
    if (!parentId) continue;
    const parent = visible(room, ctx).find(m => m.id === parentId);
    if (!parent || room.members.some(m => !parent.audience.includes(m.id))) return room;
    for (const ref of parent.dependencies) dependencies.add(ref);
  }
  if (!allowed(room, ctx, [...dependencies])) return room;
  const message = {
    ...data, ...routing, id: ctx.messageId, sender: ctx.actorId, audience: room.members.map(m => m.id),
    sentAt:data.sendAt ? undefined : ctx.now, pinned: false, dependencies: [...dependencies]
  };
  return { ...room, messages: [...room.messages, message] };
}

function sameAudience(room: Room, ids: readonly string[]) {
  return room.members.length === ids.length && room.members.every(m => ids.includes(m.id));
}

export function deliverScheduled(room: Room, ctx: MessengerContext, messageId: string): Room {
  const item = room.messages.find(m => m.id === messageId);
  if (!item?.sendAt || item.sendAt > ctx.now || item.sender !== ctx.actorId || !member(room, ctx)
    || !sameAudience(room, item.audience) || !allowed(room, ctx, item.dependencies)) return room;
  const current = route(room, ctx, item.text);
  if (!current || item.targets.length !== current.targets.length ||
    current.targets.some(target => !item.targets.includes(target))) return room;
  return { ...room, messages: room.messages.map(m => m === item ? { ...item, sendAt: undefined, sentAt:ctx.now, command: undefined } : m) };
}

export function pinMessage(room: Room, ctx: MessengerContext, messageId: string, pinned: boolean): Room {
  if (!visible(room, ctx).some(m => m.id === messageId)) return room;
  return { ...room, messages: room.messages.map(m => m.id === messageId ? { ...m, pinned } : m) };
}

const confirmation = z.strictObject({
  messageId: id, excerpt: z.string().trim().min(1).max(12000),
  destinationId: id, recipients: z.array(id).min(1)
});

export function forwardMessage(source: Room, destination: Room, ctx: MessengerContext, input: unknown): Room {
  const parsed = confirmation.safeParse(input);
  if (!parsed.success || member(source, ctx)?.kind !== "human" || member(destination, ctx)?.kind !== "human")
    return destination;
  const { messageId, excerpt, destinationId, recipients } = parsed.data;
  const item = visible(source, ctx).find(m => m.id === messageId);
  if (!item?.text.includes(excerpt) || destinationId !== destination.id || !sameAudience(destination, recipients)
    || !allowed(destination, ctx, item.dependencies) || destination.messages.some(m => m.id === ctx.messageId))
    return destination;

  // A forwarded slash command or mention is inert text.
  const forwarded: Message = {
    id: ctx.messageId, sender: ctx.actorId, sentAt:ctx.now, text: excerpt, pinned: false, refs: [], targets: [],
    audience: recipients, dependencies: item.dependencies
  };
  return { ...destination, messages: [...destination.messages, forwarded] };
}
