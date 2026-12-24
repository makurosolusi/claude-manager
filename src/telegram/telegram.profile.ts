import { readGlobal } from "../brain/brain.global.store.ts";
import { confirmNote, decideCandidate, editNote, removeNote } from "../brain/brain.memory.ts";
import { digestLine, PROFILE_DIGEST_MS, recentlyExpired, type MemoryItem } from "../brain/brain.memory.types.ts";
import { candidatesView } from "../brain/brain.profile.ts";
import { CliError } from "../cli.error.ts";
import type { CallbackGrant, TelegramCallbacks } from "./telegram.contracts.ts";
import type { Clock, OutItem } from "./telegram.types.ts";

// The owner's global notes on Telegram: a push for every pending proposal (a manager's or the summarizer's) with
// Approve / Reject, one digest line a week (waiting and expired proposals), and `/memory` to list, forget, edit and confirm notes. Owner-only: the paired owner's chat is the only
// way in, and the outbox masks secrets in everything that leaves.

/** A proposal's buttons work this long; after that the proposal stays in `/memory` and on the dashboard. */
export const PROFILE_ASK_TTL_MS = 24 * 60 * 60_000;
/** At most this many proposals are pushed per check, so a burst never floods the chat or the outbox. */
export const PROFILE_PUSH_PER_CHECK = 3;
/** Notes of one kind shown by `/memory`; the rest are in the dashboard. */
const LIST_SHOWN = 15;
const TEXT_SHOWN = 160;
const ID_RE = /^g\d{1,9}$/;

export const MEMORY_USAGE = "Use /memory, /memory forget <id>, /memory edit <id> <text> or /memory confirm <id>.";

export interface ProfileDeps {
  push: (item: OutItem) => boolean;
  issue: TelegramCallbacks["issue"];
  /** The channel can send now: running, with a paired owner. */
  ready: () => boolean;
  now: Clock;
  log: (line: string) => void;
}

export interface ProfileScreens {
  /** Pushes the proposals not yet announced and the weekly digest line (best effort); returns how many proposals were queued. */
  announce(): number;
  /** The `/memory` command; returns the reply. */
  command(arg: string): Promise<string>;
  /** A redeemed `profile.approve` or `profile.reject`; returns the text shown on the button. */
  answer(g: CallbackGrant): Promise<string>;
}

const short = (t: string) => (t.length > TEXT_SHOWN ? `${t.slice(0, TEXT_SHOWN - 1)}…` : t);
const by = (i: MemoryItem) => (i.source.by === "owner" ? "you" : i.source.by === "summarizer" ? "the summarizer" : `manager ${i.source.by.slice("manager:".length, "manager:".length + 8)}`);

/** The message for one proposal: text, who, why, what it replaces and what it may contradict. */
export function proposalText(c: MemoryItem, all: readonly MemoryItem[]): string {
  const text = (id: string) => { const n = all.find((i) => i.id === id); return n ? `${id} "${short(n.text)}"` : id; };
  return [
    `Proposed note for every project (${c.id}), from ${by(c)}:`, `"${short(c.text)}"`,
    ...(c.evidence ? [`Evidence: ${short(c.evidence)}`] : []),
    ...(c.replaces ? [`Would replace ${text(c.replaces)}`] : []),
    ...(c.conflicts?.length ? [`May conflict with ${c.conflicts.map(text).join("; ")}`] : []),
  ].join("\n");
}

/** `/memory` text: active notes (legacy ones marked) then the proposals waiting. */
function listText(): string {
  const { brain } = readGlobal();
  const pending = candidatesView(brain);
  const rows = (xs: MemoryItem[], line: (i: MemoryItem) => string) => [...xs.slice(0, LIST_SHOWN).map(line), ...(xs.length > LIST_SHOWN ? [`and ${xs.length - LIST_SHOWN} more in the dashboard`] : [])];
  return [
    `Notes for every project (${brain.items.length}):`, ...(brain.items.length ? rows(brain.items, (i) => `${i.id} ${short(i.text)}${i.approval?.by === "legacy" ? " (unverified)" : ""}`) : ["none"]),
    `Waiting for you (${pending.length}):`, ...(pending.length ? rows(pending, (c) => `${c.id} ${short(c.text)}${c.conflicts?.length ? ` (may conflict with ${c.conflicts.join(", ")})` : ""}`) : ["none"]),
    MEMORY_USAGE,
  ].join("\n");
}

/** Creates the owner-notes screens. */
export function createProfile(d: ProfileDeps): ProfileScreens {
  const announced = new Set<string>();
  let digestWeek = -1;
  const when = () => new Date(d.now());
  const button = (text: string, action: "profile.approve" | "profile.reject", id: string) => ({ text, callback_data: d.issue(action, id, PROFILE_ASK_TTL_MS) });

  return {
    announce() {
      if (!d.ready()) return 0;
      let queued = 0;
      try {
        const { brain } = readGlobal(when());
        const view = candidatesView(brain);
        for (const c of view) {
          if (queued >= PROFILE_PUSH_PER_CHECK) break;
          if (announced.has(c.id)) continue;
          announced.add(c.id); // a push the outbox drops (duplicate, full) is not retried: the proposal stays in /memory
          const ok = d.push({ kind: "approvals", urgent: true, why: "ask", dedupe: `profile:${c.id}`, text: proposalText(c, [...brain.items, ...view]), buttons: [[button("Approve", "profile.approve", c.id), button("Reject", "profile.reject", c.id)]] });
          if (ok) queued++;
        }
        const week = Math.floor(d.now() / PROFILE_DIGEST_MS);
        const digest = digestLine(view.length, recentlyExpired(brain.expired, d.now()).length);
        if (digest && week !== digestWeek) { // once a week, not counted as a proposal; the outbox dedupe keeps a restart from sending it twice
          digestWeek = week;
          d.push({ kind: "summary", urgent: false, dedupe: `profile-digest:${week}`, text: digest });
        }
      } catch (err) {
        d.log(`telegram: owner note proposals were not announced: ${err instanceof Error ? err.message : String(err)}`);
      }
      return queued;
    },

    async command(arg) {
      const m = /^(\w+)(?:\s+(\S+))?(?:\s+(.*))?$/s.exec(arg.trim());
      if (!m || m[1]!.toLowerCase() === "list") return listText();
      const [, verb, id, rest] = m;
      if (!id || !ID_RE.test(id)) return `Name a note, like g12. ${MEMORY_USAGE}`;
      switch (verb!.toLowerCase()) {
        case "forget": {
          if (readGlobal().brain.candidates.some((c) => c.id === id)) return (await decideCandidate(id, false, when(), undefined, "owner", "telegram"), `Rejected ${id}.`);
          const n = await removeNote("global", id, "owner", undefined, when());
          return `Forgot ${n.id}: ${short(n.text)}`;
        }
        case "edit": {
          if (!rest?.trim()) return "Say what it should read now: /memory edit <id> <text>.";
          const n = await editNote("global", id, rest.trim(), "owner", undefined, when());
          return `Changed ${n.id}: ${short(n.text)}`;
        }
        case "confirm": {
          const n = await confirmNote(id, "owner", "telegram", when());
          return `Confirmed ${n.id}: ${short(n.text)}`;
        }
        default:
          return MEMORY_USAGE;
      }
    },

    async answer(g) {
      const promote = g.action === "profile.approve";
      try {
        const made = await decideCandidate(g.target, promote, when(), undefined, "owner", "telegram");
        return promote ? `Approved ${made?.id ?? g.target}: ${short(made?.text ?? "")}` : `Rejected ${g.target}.`;
      } catch (err) {
        if (err instanceof CliError && err.reason === "not_found") return `${g.target} was already decided or is gone; see /memory.`;
        throw err;
      }
    },
  };
}
