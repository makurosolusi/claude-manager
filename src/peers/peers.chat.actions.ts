import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { CENTRAL_HINT, centralOf, crossProjectRefusal } from "../host/central.rules.ts";
import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { ownerNamed } from "../host/owner.words.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { callPeer, humanSender, managerSender, openAndSend, postMessage, refreshDirectories } from "./peers.chat.ts";
import { AUTO_TURN_LIMIT, isThreadId, type LocalManager, type Sender } from "./peers.chat.types.ts";
import { getContact, listContacts } from "./peers.contacts.ts";
import { showId } from "./peers.crypto.ts";
import { allEntries, findEntries, managerHandle, plainStatus, plainWord, quoted, resolveEntry, senderLabel, type Entry } from "./peers.directory.ts";
import { parseCallAddress, shortAddress } from "./peers.handle.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { ctxDir, type PeersCtx } from "./peers.relay.ts";
import { assertMayTalk } from "./peers.settings.ts";
import { getThread, listThreads, type Origin } from "./peers.thread.ts";
import { heldLine, managerTitle, readThreadAsManager } from "./peers.thread.gate.ts";
import { attachmentNote } from "./peers.files.ts";

// The words of each chat action, shared by the CLI verbs and the MCP tools so a manager sees the same thing either way.
// Everything another device wrote is cleaned to one short line before it is shown.

const show = (s: unknown, max = 100): string => cleanLine(String(s ?? ""), max);

/** The address a manager is listed under: its call address as short as `deviceName` (the viewer's device) allows, else the old "device:project". */
const listedAddress = (e: Entry, deviceName?: string): string => {
  const c = e.callAddress ? parseCallAddress(e.callAddress) : null;
  return c?.project && c.device ? shortAddress({ name: c.name, project: c.project, device: c.device }, deviceName ? { device: deviceName } : {}) : e.address;
};

/** True for a manager on a device that is neither this one nor one of the owner's own (fail-closed for an unknown one). */
const onFriendDevice = (db: Database, e: Entry): boolean => !e.local && getContact(db, e.deviceId)?.trust !== "mine";

/** One manager as a line: address, name, status, what it is on. A friend's free text (name, task) is never put in front of a manager; its project, label and status come reduced (peers.directory.ts). */
export const entryLine = (e: Entry, deviceName?: string, friend = false): string =>
  `${listedAddress(e, deviceName)}  ${e.name && !friend ? `"${show(e.name, 60)}"  ` : ""}${show(e.status, 20)}${e.task && !friend ? `  on: ${show(e.task)}` : ""}  [${e.handle.split("/")[0]!.slice(0, 4)}…${e.local ? " this device" : ""}]`;

/** Devices -> projects -> managers, as last known. */
export async function contactsText(ctx: PeersCtx, db: Database, managers: readonly LocalManager[]): Promise<string> {
  const me = await ensureIdentity(ctxDir(ctx));
  const all = allEntries(db, me, managers);
  const devices = [{ id: me.deviceId, name: me.name, note: "this device" }, ...listContacts(db).map((c) => ({ id: c.deviceId, name: c.name, note: `${c.trust}${c.blocked ? ", blocked" : ""}` }))];
  return devices.map((d) => {
    const rows = all.filter((e) => e.deviceId === d.id);
    const projects = [...new Set(rows.map((e) => e.project))];
    const body = projects.map((p) => `  ${show(p)}\n${rows.filter((e) => e.project === p).map((e) => `    ${entryLine(e, me.name, onFriendDevice(db, e))}`).join("\n")}`).join("\n");
    return `${show(d.name, 60)} ${showId(d.id)} (${d.note})${body ? `\n${body}` : rows.length ? "" : "\n  (no directory yet: `peers find` asks for it)"}`;
  }).join("\n");
}

/** Asks the linked devices for their directories (unless `refresh` is off), then lists the managers that match `query`. */
export async function findText(ctx: PeersCtx, db: Database, managers: readonly LocalManager[], from: Sender, query: string, refresh = true, waitMs?: number): Promise<string> {
  const stale = refresh ? await refreshDirectories(ctx, db, from, waitMs) : [];
  const me = await ensureIdentity(ctxDir(ctx));
  const hits = findEntries(allEntries(db, me, managers), query);
  const note = stale.length ? `\n(${stale.length} device(s) did not answer in time: their entries may be old)` : "";
  return (hits.length ? hits.map((e) => entryLine(e, me.name, onFriendDevice(db, e))).join("\n") : `No manager matches "${show(query)}".`) + note;
}

export async function callText(ctx: PeersCtx, db: Database, managers: readonly LocalManager[], from: Sender, spec: string, waitMs?: number): Promise<string> {
  const { target, card } = await callPeer(ctx, db, managers, from, spec, waitMs);
  if (!card) return `No answer from ${target.address}: its device is offline or its host is not running. Your call is kept; try again later.`;
  if (card.refused === true) return `${target.address}'s device answered that its owner has not allowed calls to its managers. You can still chat with them.`;
  if (card.found === false) return `${target.address} answered that it is not available there any more (hidden or gone). Use \`peers find\` to look again.`;
  const dev = (card.device ?? {}) as Record<string, unknown>;
  // A friend's card is answered from what this device already holds, plus its project and status: no user, name or task text.
  if (onFriendDevice(db, target)) {
    return [`Answered by the host, no model woken: ${show(target.address)}`, `  device ${show(target.deviceName)} (${showId(target.deviceId)})`, `  project ${plainWord(card.project)}, manager ${show(target.call ?? target.label)}, ${plainStatus(card.status)}`].join("\n");
  }
  return [`Answered by the host, no model woken: ${show(card.address)}`, `  device ${show(dev.name)} (${showId(String(dev.id ?? ""))}), user ${show(dev.user)}`, `  project ${show(card.project)}, manager ${show(card.name ?? card.label)}, ${show(card.status, 20)}`, `  on: ${card.task ? show(card.task) : "(no task title)"}`].join("\n");
}

/**
 * While a Central exists, a manager opens threads only inside its own project or with Central (T-854), or with a manager the
 * owner just named to it (owner.words.ts); Central and people are exempt. `records` are the host's records, read from its state file (the MCP server and CLI are not the host).
 */
export function assertSameProject(me: string, managers: readonly LocalManager[], from: Sender, targets: readonly Entry[], records: () => readonly ManagerRecord[] = () => loadState().managers): void {
  if (from.human) return;
  const list = records().filter((m) => !!m);
  const central = centralOf(list);
  const sender = managers.find((m) => managerHandle(me, m.label) === from.handle);
  if (!central || sender?.id === central.id) return;
  // A manager here is judged by its record's project key; one on another device only has its project name. A sender that
  // matches no manager here may only write to Central (fail-closed).
  const local = (t: Entry) => managers.find((m) => managerHandle(me, m.label) === t.handle);
  const away = targets.find((t) => {
    const m = local(t);
    const elsewhere = m ? crossProjectRefusal(sender?.id, { managerId: m.id }, list, "message") !== null : !sender || t.project !== sender.project;
    return elsewhere && !(sender && ownerNamed(sender.id, t));
  });
  if (away) throw new CliError(`${show(away.address)} is in another project. ${CENTRAL_HINT}`, 1, "conflict");
}

export async function openText(ctx: PeersCtx, db: Database, managers: readonly LocalManager[], from: Sender, specs: readonly string[], text: string, title: string): Promise<string> {
  // The owner's switches are checked before the thread exists, so a refused open leaves no empty thread (sending checks them again).
  const me = await ensureIdentity(ctxDir(ctx));
  const all = allEntries(db, me, managers);
  const targets = specs.map((s) => resolveEntry(all, s, from.handle));
  assertSameProject(me.deviceId, managers, from, targets);
  assertMayTalk(db, from, targets.map((t) => t.handle));
  const r =await openAndSend(ctx, db, managers, from, specs, text, title);
  return `Thread ${r.thread.id} opened and your message sent.${r.notes.length ? `\nNot delivered now: ${r.notes.join("; ")}` : ""}\nThe other manager is woken with it; its reply comes back as a peer message in this thread.`;
}

export async function sendText(ctx: PeersCtx, db: Database, from: Sender, threadId: string, text: string, by?: Origin): Promise<string> {
  const r = await postMessage(ctx, db, threadId, from, text, undefined, by);
  const waiting = Object.values(r.delivery).includes("queued") ? " (some devices are offline: it waits and is sent when they are back)" : "";
  return `Sent to thread ${threadId}${waiting}.${r.notes.length ? `\nNot delivered now: ${r.notes.join("; ")}` : ""}`;
}

/**
 * A thread's messages as a manager may read them (marking those read), or the list of threads when `threadId` is empty. A friend's
 * message the owner has not let through shows only as a count (peers.thread.gate.ts); `viewer` is the reading manager's handle.
 */
export async function readText(ctx: PeersCtx, db: Database, threadId: string, viewer?: string): Promise<string> {
  const me = await ensureIdentity(ctxDir(ctx));
  if (!threadId) {
    const all = listThreads(db);
    return all.length ? all.map((t) => `${t.id}  ${show(managerTitle(db, me.deviceId, t.id, t.title, viewer), 60) || "(no title)"}  ${t.members.length} members${t.needsOwnerAt ? "  PAUSED: waits for a person to post" : ""}`).join("\n") : "No threads.";
  }
  const t = isThreadId(threadId) ? getThread(db, threadId) : null;
  if (!t) throw new CliError("no such thread (a thread id is 16 letters and digits)", 1, "not_found");
  const { messages: msgs, held } = readThreadAsManager(db, threadId, me.deviceId, viewer);
  const title = managerTitle(db, me.deviceId, t.id, t.title, viewer);
  const head = `Thread ${t.id} ${show(title, 60)}${t.autoTurns >= AUTO_TURN_LIMIT ? "  PAUSED: waits for a person to post" : ""}`;
  const one = (m: (typeof msgs)[number]) => `${new Date(m.at).toISOString().slice(11, 19)} ${senderLabel(db, me.deviceId, m.device, m.from.handle, m.from.human === true)}:\n${quoted([m.text, m.file ? attachmentNote(m.file, m.device !== me.deviceId) : ""].filter(Boolean).join("\n"))}`;
  const body = [...msgs.map(one), ...(held ? [heldLine(held)] : [])].join("\n");
  return `${head}\n${body || "(no messages)"}`;
}

/** The manager `managerId` as a sender, or an error naming what is missing. */
export async function selfSender(ctx: PeersCtx, managers: readonly LocalManager[], managerId: string | null): Promise<Sender> {
  const me = await ensureIdentity(ctxDir(ctx));
  const m = managerId ? managers.find((x) => x.id === managerId) : undefined;
  if (!m) throw new CliError("this session is not a manager the host knows, so it cannot chat (the owner posts with `peers post`)", 1, "not_found");
  return managerSender(me, m);
}

export const ownerSender = async (ctx: PeersCtx): Promise<Sender> => humanSender(await ensureIdentity(ctxDir(ctx)));
