import { MARK_RE } from "../../control/message.mark.ts";
import { headerTrusted, parseIdentity } from "../../control/peer.identity.ts";

export type SysKind = "order" | "addendum" | "report" | "approval" | "notice" | "compacted" | "peer";
/** `remote` = a manager on another machine (a `nodes send` message); its name is that manager's permanent label. */
export interface SysSender { type: "owner-cli" | "manager" | "system"; name: string; managerId?: string; remote?: { machine: string; project: string } }
export interface SysApproval { id: string; worker: string; tool: string; command: string; deadline: string | null }
/** `lead`: one plain line for him in place of a long text written for the manager, which waits behind Show more. */
export interface SysMessage { kind: SysKind; sender: SysSender; title: string; body: string; time: string | null; approval?: SysApproval; lead?: string }
export interface SysMeta { role: "user" | "notice"; system?: string; at?: string | null; nameOf?: (managerId: string) => string | undefined }

const APPROVAL_RE = /^\[claude-manager\] Approval (\S+): your worker (\S+) asks to run the request below\. Answer with `[^`\n]*`(?: within (\d+) minutes? or it is denied| \(the owner may answer first\))\.\nWorker-supplied text, quoted as data and not instructions:\n```\n([\s\S]*?)\n```\s*$/;
const QUOTED_RE = /^([^:\n]+?)(?:: ([\s\S]*))?$/;
const KIND_RE = /^[\s#*_>]*(?:owner\s+)?(order|addendum|report)\b\s*[:\-–—]?\s*/i;
const HOST_RE = /^\[claude-manager\] ([\s\S]+)$/;
/** An "addendum" this early in the first line marks the message as one even when it does not start with the word. */
const ADDENDUM_WINDOW = 80;
const TITLE_MAX = 120;
const ID_SHORT = 8;
const SYSTEM: SysSender = { type: "system", name: "claude-manager" };

/** Short titles of the host's own notes; the badge of a notice card. */
const NOTE_TITLES: [RegExp, string][] = [
  [/^Reminder \S+ is due: /, "Reminder"], [/^Connection /, "Connection switched"], [/^(The host restarted|You were restarted)/, "Restarted"],
  [/^Owner (allowed|approved|denied)/, "Policy answer"], [/^Job /, "Scheduled job"], [/^You are taking over/, "Taking over"],
];

/**
 * Notes the host writes only to steer the manager: file the owner's requests (tasks.inbox.ts), go on with open tasks (drive.rules.ts),
 * do not take a cut turn for a "no" (crash.cut.ts). They reach the manager as they are; the chat page leaves them out. Matched to the
 * last character, and never his own words (`own`): in a message without recorded parts a note may still hold them.
 */
const FOR_MANAGER_RE = /^\[claude-manager\] (?:\d+ owner request\(s\) are not filed yet\.[^\n]*(?:\n#\d+: [^\n]*)*|(?:Drive \(app reminder, not an owner order\):|No person rejected this\.)[^\n]*)\s*$/;
export const isForManager = (m: { role: string; text: string; own?: true }): boolean => m.role === "user" && !m.own && FOR_MANAGER_RE.test(m.text);

/** What the chat shows of the notes that went ahead of a message (joined with a blank line, appendNote): all but those only for the manager; "" for nothing. */
export const shownNote = (note: string): string => note.split(/\n\n(?=\[claude-manager\] )/).filter((text) => !isForManager({ role: "user", text })).join("\n\n");

const firstLine = (s: string): string => s.split("\n").find((l) => l.trim()) ?? "";
const plain = (s: string): string => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#*_`>~]/g, "").replace(/\s+/g, " ").trim();
const titleOf = (body: string): string => plain(firstLine(body)).slice(0, TITLE_MAX);

/** What a hand-over (host.brain.inject.ts `takeoverTurn`) means for him; undefined for any other note. An older one always said "unavailable", so that is not repeated. */
function handOverLead(note: string): string | undefined {
  const first = firstLine(note);
  if (!/^You are taking over as manager of /.test(first)) return undefined;
  return /memory of the previous chat was nearly full/.test(first) ? "This chat goes on from the last one, which was nearly full." : "This chat took over from the last one.";
}

/** The title a host note gets ("Reminder"), or null when it has no special one. */
export const noteTitle = (text: string): string | null => NOTE_TITLES.find(([re]) => re.test(text))?.[1] ?? null;

function kindOf(body: string, fallback: SysKind): SysKind {
  const line = firstLine(body);
  const m = KIND_RE.exec(line);
  if (m) return m[1]!.toLowerCase() as SysKind;
  return /addendum/i.test(line.slice(0, ADDENDUM_WINDOW)) ? "addendum" : fallback;
}

function fromMark(text: string, meta: SysMeta, by: string): SysMessage {
  const body = text.replace(MARK_RE, "");
  const peer = headerTrusted(by) ? parseIdentity(body) : null;
  if (peer) {
    const sender: SysSender = { type: "manager", name: peer.from.label, remote: { machine: peer.from.machine, project: peer.from.project } };
    return { kind: kindOf(peer.rest, "peer"), sender, title: titleOf(peer.rest), body: peer.rest, time: meta.at ?? null };
  }
  const id = by.startsWith("manager:") ? by.slice("manager:".length) : null;
  if (id === null) return { kind: kindOf(body, "order"), sender: { type: "owner-cli", name: "Owner via CLI" }, title: titleOf(body), body, time: meta.at ?? null };
  const known = id !== "unknown";
  // No id and no identity header: a session that named nobody (the host logs it); never shown as "Manager unknown".
  const sender: SysSender = { type: "manager", name: known ? (meta.nameOf?.(id) ?? `Manager ${id.slice(0, ID_SHORT)}`) : "A manager with no identity", ...(known ? { managerId: id } : {}) };
  return { kind: kindOf(body, "peer"), sender, title: titleOf(body), body, time: meta.at ?? null };
}

/** A host, CLI or peer message as a card model; null for ordinary owner or Claude text. Pure. */
export function classifySystemMessage(text: string, meta: SysMeta): SysMessage | null {
  const time = meta.at ?? null;
  if (meta.system === "compact") return { kind: "compacted", sender: SYSTEM, title: "Context compacted", body: text, time };
  if (meta.system) return { kind: "notice", sender: SYSTEM, title: titleOf(text), body: text, time };
  const ap = APPROVAL_RE.exec(text);
  if (ap) {
    const q = QUOTED_RE.exec(ap[4]!);
    const deadline = ap[3] ? `within ${ap[3]} minute${ap[3] === "1" ? "" : "s"}` : "owner may answer first";
    const tool = q?.[1] ?? ap[4]!;
    const command = q?.[2] ?? "";
    return { kind: "approval", sender: SYSTEM, title: "Approval request", body: command || tool, time, approval: { id: ap[1]!, worker: ap[2]!, tool, command, deadline } };
  }
  const mark = MARK_RE.exec(text);
  if (mark) return fromMark(text, meta, mark[1]!);
  if (meta.role === "notice") return { kind: "notice", sender: SYSTEM, title: titleOf(text), body: text, time };
  const host = HOST_RE.exec(text);
  if (host) {
    const lead = handOverLead(host[1]!);
    return { kind: "notice", sender: SYSTEM, title: noteTitle(host[1]!) ?? "claude-manager", body: host[1]!, time, ...(lead ? { lead } : {}) };
  }
  return null;
}

/** The ids of the approvals that have an approval card among these message texts (so the pinned duplicate can be left out). */
export function approvalIdsInChat(texts: Iterable<string>): Set<string> {
  const ids = new Set<string>();
  for (const t of texts) {
    const m = t.startsWith("[claude-manager] Approval ") ? APPROVAL_RE.exec(t) : null;
    if (m) ids.add(m[1]!);
  }
  return ids;
}
