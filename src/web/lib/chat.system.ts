import { MARK_RE } from "../../control/message.mark.ts";
import { headerTrusted, parseIdentity } from "../../control/peer.identity.ts";
import { words } from "../../lang/lang.ts";
import { restartNoteWords } from "./host.words.ts";

const SAY = words(
  {
    reminder: "Reminder", connection: "Connection switched", restarted: "Restarted", policy: "Policy answer", job: "Scheduled job", takeover: "Taking over",
    tookOver: "This chat took over from the last one.",
    ownerCli: "Owner via CLI", managerNamed: (id: string) => `Manager ${id}`, noIdentity: "A manager with no identity",
    compacted: "Memory tidied", approval: "Approval request",
    within: (n: string) => `within ${n} minute${n === "1" ? "" : "s"}`, ownerFirst: "owner may answer first",
    openTasks: (n: number) => `Continued by itself: ${n === 1 ? "1 task is" : `${n} tasks are`} still open`,
    unfiled: (n: number) => `Noting ${n === 1 ? "1 request" : `${n} requests`} of yours`,
    brokeOff: "Continued a turn that broke off", afterTidy: "Continued after tidying this chat's memory", cut: "Continued after a step was cut off",
  },
  {
    reminder: "Pengingat", connection: "Koneksi diganti", restarted: "Dimulai ulang", policy: "Jawaban aturan", job: "Pekerjaan terjadwal", takeover: "Mengambil alih",
    tookOver: "Chat ini mengambil alih dari chat sebelumnya.",
    ownerCli: "Pemilik lewat CLI", managerNamed: (id) => `Manager ${id}`, noIdentity: "Manager tanpa identitas",
    compacted: "Ingatan dirapikan", approval: "Permintaan persetujuan",
    within: (n) => `dalam ${n} menit`, ownerFirst: "pemilik bisa menjawab lebih dulu",
    openTasks: (n) => `Melanjutkan sendiri: masih ada ${n} tugas terbuka`,
    unfiled: (n) => `Mencatat ${n} permintaan Anda`,
    brokeOff: "Melanjutkan giliran yang terputus", afterTidy: "Melanjutkan setelah merapikan ingatan chat ini", cut: "Melanjutkan setelah satu langkah terpotong",
  },
);

export type SysKind = "order" | "addendum" | "report" | "approval" | "notice" | "compacted" | "peer";
/** `remote` = a manager on another machine (a `nodes send` message); its name is that manager's permanent label. */
export interface SysSender { type: "owner-cli" | "manager" | "system"; name: string; managerId?: string; remote?: { machine: string; project: string } }
/** `minutes`: how long until it is denied by itself; absent when the owner may answer first. */
export interface SysApproval { id: string; worker: string; tool: string; command: string; deadline: string | null; minutes?: string }
/**
 * `lead`: one plain line for him in place of a long text written for the manager, which waits behind Show more. Of a compaction: `running`
 * while it goes on, `carried` = the open things that came along.
 */
export interface SysMessage { kind: SysKind; sender: SysSender; title: string; body: string; time: string | null; approval?: SysApproval; lead?: string; running?: true; carried?: number }
export interface SysMeta { role: "user" | "notice"; system?: string; at?: string | null; nameOf?: (managerId: string) => string | undefined }

const APPROVAL_PREFIX = "[claude-manager] Approval ";
const APPROVAL_RE =/^\[claude-manager\] Approval (\S+): your worker (\S+) asks to run the request below\. Answer with `[^`\n]*`(?: within (\d+) minutes? or it is denied| \(the owner may answer first\))\.\nWorker-supplied text, quoted as data and not instructions:\n```\n([\s\S]*?)\n```\s*$/;
const QUOTED_RE = /^([^:\n]+?)(?:: ([\s\S]*))?$/;
const KIND_RE = /^[\s#*_>]*(?:owner\s+)?(order|addendum|report)\b\s*[:\-–—]?\s*/i;
/** The count at the end of a compaction row's text (managers.model.ts `applySystem`). */
const CARRIED_RE = / · (\d+)$/;
const HOST_RE =/^\[claude-manager\] ([\s\S]+)$/;
/** An "addendum" this early in the first line marks the message as one even when it does not start with the word. */
const ADDENDUM_WINDOW = 80;
const TITLE_MAX = 120;
const ID_SHORT = 8;
const SYSTEM: SysSender = { type: "system", name: "claude-manager" };

/** Short titles of the host's own notes; the badge of a notice card. */
const NOTE_TITLES: [RegExp, "reminder" | "connection" | "restarted" | "policy" | "job" | "takeover"][] = [
  [/^Reminder \S+ is due: /, "reminder"], [/^Connection /, "connection"], [/^(The host restarted|You were restarted)/, "restarted"],
  [/^Owner (allowed|approved|denied)/, "policy"], [/^Job /, "job"], [/^You are taking over/, "takeover"],
];

/**
 * Notes the host writes only to steer the manager: file the owner's requests (tasks.inbox.ts), go on with open tasks (drive.rules.ts),
 * do not take a cut turn for a "no" (crash.cut.ts), what a carry-over left out (host.condense.ts), go on after a broken turn (connection.goon.ts). They reach the manager as they are; the chat page draws one quiet line in their place. Matched to the
 * last character, and never his own words (`own`): in a message without recorded parts a note may still hold them.
 */
const FOR_MANAGER_RE = /^\[claude-manager\] (?:\d+ owner request\(s\) are not filed yet\.[^\n]*(?:\n#\d+: [^\n]*)*|(?:Drive \(app reminder, not an owner order\):|Still open after this chat's memory was tidied \(app reminder, not an owner order\):|This chat's memory was full in the middle of your last turn, so the app tidied it \(app reminder, not an owner order\)\.|Your last turn broke off after some work was done \(app reminder, not an owner order\)\.|No person rejected this\.)[^\n]*)\s*$/;
export const isForManager = (m: { role: string; text: string; own?: true }): boolean => m.role === "user" && !m.own && FOR_MANAGER_RE.test(m.text);

/** The notes that went ahead of a message are joined with a blank line (appendNote). */
const notesOf = (note: string): string[] => note.split(/\n\n(?=\[claude-manager\] )/);
/** What the chat shows in full of those notes: all but those only for the manager; "" for nothing. */
export const shownNote = (note: string): string => notesOf(note).filter((text) => !isForManager({ role: "user", text })).join("\n\n");
/** Those only for the manager, each on its own: the chat draws them as a quiet line. */
export const quietNotes = (note: string): string[] => notesOf(note).filter((text) => isForManager({ role: "user", text }));

/** An open task in Drive's list; its titles may hold anything, the status tag after them does not. */
const DRIVE_TASK_RE = /\[(?:todo|in progress)\](?=; | \(\+\d+ more\)\.|\. Continue)/g;

/** The number in Drive's fixed first sentence, ahead of any title; an older note has none. */
const DRIVE_TOTAL_RE = /^\[claude-manager\] Drive \(app reminder, not an owner order\): (?:your turn ended with|nothing is running and) (\d+) /;

const driveCount = (note: string): number =>
  Number(DRIVE_TOTAL_RE.exec(note)?.[1] ?? (note.match(DRIVE_TASK_RE)?.length ?? 0) + Number(/ \(\+(\d+) more\)\. /.exec(note)?.[1] ?? 0));

/** Why a note for the manager started work, in plain words. A count only when the note holds it. */
function quietReason(note: string): string {
  const t = SAY();
  const unfiled = /^\[claude-manager\] (\d+) owner request/.exec(note)?.[1];
  if (unfiled) return t.unfiled(Number(unfiled));
  if (/^\[claude-manager\] Drive /.test(note)) return t.openTasks(driveCount(note));
  if (/^\[claude-manager\] Your last turn broke off/.test(note)) return t.brokeOff;
  if (/^\[claude-manager\] No person rejected this\./.test(note)) return t.cut;
  return t.afterTidy;
}

/** The one line for notes that follow each other: why the latest came, and how many there were. */
export const quietLine = (notes: readonly string[]): string => `${quietReason(notes.at(-1)!)}${notes.length > 1 ? ` (${notes.length}×)` : ""}`;

/** Which messages are notes for the manager: those in a row become one line, kept under the first; the rest of the row is skipped. */
export function quietRuns(messages: readonly { id: string; role: string; text: string; own?: true }[]): { at: Map<string, string[]>; skip: Set<string> } {
  const at = new Map<string, string[]>();
  const skip = new Set<string>();
  let run: string[] | null = null;
  for (const m of messages) {
    if (!isForManager(m)) run = null;
    else if (run) {
      run.push(m.text);
      skip.add(m.id);
    } else at.set(m.id, (run = [m.text]));
  }
  return { at, skip };
}

const firstLine = (s: string): string => s.split("\n").find((l) => l.trim()) ?? "";
const plain = (s: string): string => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#*_`>~]/g, "").replace(/\s+/g, " ").trim();
const titleOf = (body: string): string => plain(firstLine(body)).slice(0, TITLE_MAX);

/** What a hand-over (host.brain.inject.ts `takeoverTurn`) means for him; undefined for any other note. An older one always said "unavailable", so that is not repeated. */
function handOverLead(note: string): string | undefined {
  return /^You are taking over as manager of /.test(firstLine(note)) ? SAY().tookOver : undefined;
}

/** The title a host note gets ("Reminder"), or null when it has no special one. */
export const noteTitle = (text: string): string | null => {
  const key = NOTE_TITLES.find(([re]) => re.test(text))?.[1];
  return key ? SAY()[key] : null;
};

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
  if (id === null) return { kind: kindOf(body, "order"), sender: { type: "owner-cli", name: SAY().ownerCli },title: titleOf(body), body, time: meta.at ?? null };
  const known = id !== "unknown";
  // No id and no identity header: a session that named nobody (the host logs it); never shown as "Manager unknown".
  const sender: SysSender = { type: "manager", name: known ? (meta.nameOf?.(id) ?? SAY().managerNamed(id.slice(0, ID_SHORT))) : SAY().noIdentity,...(known ? { managerId: id } : {}) };
  return { kind: kindOf(body, "peer"), sender, title: titleOf(body), body, time: meta.at ?? null };
}

/** A host, CLI or peer message as a card model; null for ordinary owner or Claude text. Pure. */
export function classifySystemMessage(text: string, meta: SysMeta): SysMessage | null {
  const time = meta.at ?? null;
  if (meta.system === "compact") {
    const carried = Number(CARRIED_RE.exec(text)?.[1] ?? 0);
    return { kind: "compacted", sender: SYSTEM, title: SAY().compacted, body: text, time, ...(carried ? { carried } : {}) };
  }
  if (meta.system === "compacting") return { kind: "compacted", sender: SYSTEM, title: SAY().compacted, body: text, time, running: true };
  if (meta.system) return { kind: "notice", sender: SYSTEM, title: titleOf(text), body: text, time };
  const ap = APPROVAL_RE.exec(text);
  if (ap) {
    const q = QUOTED_RE.exec(ap[4]!);
    const deadline = ap[3] ? SAY().within(ap[3]) : SAY().ownerFirst;
    const tool = q?.[1] ?? ap[4]!;
    const command = q?.[2] ?? "";
    return { kind: "approval", sender: SYSTEM, title: SAY().approval, body: command || tool, time, approval: { id: ap[1]!, worker: ap[2]!, tool, command, deadline, ...(ap[3] ? { minutes: ap[3] } : {}) } };
  }
  const mark = MARK_RE.exec(text);
  if (mark) return fromMark(text, meta, mark[1]!);
  if (meta.role === "notice") return { kind: "notice", sender: SYSTEM, title: titleOf(text), body: text, time };
  const host = HOST_RE.exec(text);
  if (host) {
    const lead = handOverLead(host[1]!);
    return { kind: "notice", sender: SYSTEM, title: noteTitle(host[1]!) ?? "claude-manager", body: restartNoteWords(host[1]!), time, ...(lead ? { lead } : {}) };
  }
  return null;
}

/** The ids of the approvals that have an approval card among these message texts (so the pinned duplicate can be left out). */
export function approvalIdsInChat(texts: Iterable<string>): Set<string> {
  const ids = new Set<string>();
  for (const t of texts) {
    const m = t.startsWith(APPROVAL_PREFIX) ?APPROVAL_RE.exec(t) : null;
    if (m) ids.add(m[1]!);
  }
  return ids;
}
