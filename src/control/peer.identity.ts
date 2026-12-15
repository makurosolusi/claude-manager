// Who a cross-machine message comes from: the sending manager's permanent label, id, machine and project. Pure (no node
// imports), so the CLI that sends it, the host that receives it and the chat page that shows it share one format.

import { MARK_RE } from "./message.mark.ts";
import { INVISIBLE } from "../nodes/nodes.text.ts";

/** Longest manager label ("<machine> · <project folder> N"). */
export const LABEL_MAX = 80;
/** Longest machine or project-folder part. */
export const PART_MAX = 40;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The sender of a cross-machine message. `managerId` is absent when the sending shell is not a known manager session. */
export interface PeerIdentity { label: string; machine: string; project: string; managerId?: string }

/** A machine name or project folder as one short token: letters, digits, `.`, `_` and `-`; anything else becomes `-`. "" when nothing is left. */
export const cleanPart = (s: unknown, max = PART_MAX): string =>
  String(s ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, max).replace(/[-.]+$/, "");

/** A label as received: one line, no quotes or brackets (they delimit the header), control characters gone, cut to LABEL_MAX. */
export const cleanLabel = (s: unknown): string =>
  String(s ?? "").replace(INVISIBLE, "").replace(/[\x00-\x1f\x7f-\x9f"[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX).trim();
const TAIL = "via nodes send; not an owner order]";
const HEADER_RE = new RegExp(`^\\[From manager "([^"\\]\\n]{1,${LABEL_MAX}})"(?: id=([A-Za-z0-9_-]{1,64}))? machine=([A-Za-z0-9._-]{1,${PART_MAX}}) project=([A-Za-z0-9._-]{1,${PART_MAX}}) via nodes send; not an owner order\\] ?`);
/** What senders before the identity header wrote: only the laptop's hostname. */
const OLD_HEADER_RE = /^\[From principal ([^\]\n]{1,64}) via nodes send; not an owner order\] ?/;

/**
 * For the receiver's log: who a command-sent message (MARK_RE) comes from, its label for another machine's manager;
 * `known: false` when a manager session named nobody (a bug to log); null for any other text.
 */
export function markedSender(text: string): { who: string; known: boolean } | null {
  const m = MARK_RE.exec(text);
  if (!m) return null;
  const by = m[1]!;
  const peer = parseIdentity(text.slice(m[0].length));
  const claim = peer ? ` claiming "${peer.from.label}" on ${peer.from.machine}${peer.from.managerId ? ` (${peer.from.managerId})` : ""}` : "";
  return { who: `${by}${claim}`, known: by !== "manager:unknown" || (peer !== null && headerTrusted(by)) };
}

/**
 * Whether a sender header may name the sender: only on what the node's ssh path (`manager:unknown`, see nodes.ssh.ts)
 * or the owner's terminal (`cli`) delivers. A local manager session (`manager:<id>`) is shown as itself; any header it
 * wrote stays body text. A display hint, not a security boundary: `env -u` can still reach the ssh form.
 */
export const headerTrusted = (by: string): boolean => by === "manager:unknown" || by === "cli";

/** The host log line for a command-sent message to manager `id`: who sent it, or a bug note when a manager session named nobody. */
export function senderLogLine(id: string, uuid: string, text: string): string | null {
  const s = markedSender(text);
  if (!s) return null;
  return s.known ? `manager ${id}: message ${uuid} from ${s.who}` : `manager ${id}: bug: message ${uuid} from a manager session with no identity (no id, no sender header)`;
}

/**
 * A `from` another machine sent as JSON (a `nodes send --wait` reply), checked and cut like the header fields. The machine
 * is always `fallback.machine` (the node reached over ssh); the label falls back to it, so an older node never shows as unknown.
 */
export function cleanIdentity(raw: unknown, fallback: { machine: string; managerId?: string }): PeerIdentity {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  // The machine is the one reached (the node name), never what the node claims to be.
  const machine = cleanPart(fallback.machine) || "unknown-machine";
  const managerId = typeof r.managerId === "string" && ID_RE.test(r.managerId) ? r.managerId : fallback.managerId && ID_RE.test(fallback.managerId) ? fallback.managerId : undefined;
  return { label: cleanLabel(r.label) || machine, machine, project: cleanPart(r.project), ...(managerId ? { managerId } : {}) };
}

/** The first line of a `nodes send` message: who sent it, parseable by `parseIdentity`. */
export function identityHeader(p: PeerIdentity): string {
  const id = p.managerId && ID_RE.test(p.managerId) ? ` id=${p.managerId}` : "";
  return `[From manager "${cleanLabel(p.label) || "unnamed"}"${id} machine=${cleanPart(p.machine) || "unknown-machine"} project=${cleanPart(p.project) || "unknown-project"} ${TAIL}`;
}

/**
 * The sender a message names at its start, and the text after it; null when it names none. An older sender's header
 * (hostname only) gives that hostname as label and machine, so the reader never sees "unknown" for it.
 */
export function parseIdentity(text: string): { from: PeerIdentity; rest: string } | null {
  const m = HEADER_RE.exec(text);
  if (m) {
    const label = cleanLabel(m[1]);
    if (!label) return null;
    return { from: { label, machine: m[3]!, project: m[4]!, ...(m[2] ? { managerId: m[2] } : {}) }, rest: text.slice(m[0].length) };
  }
  const old = OLD_HEADER_RE.exec(text);
  if (!old) return null;
  const machine = cleanPart(old[1]);
  return machine ? { from: { label: machine, machine, project: "" }, rest: text.slice(old[0].length) } : null;
}
