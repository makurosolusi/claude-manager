import type { ManagerRow, ManagersList } from "../../server/managers.types.ts";
import { rememberDivision } from "./division.choice.ts";
import { call, listManagers, ManagersApiError, startManager } from "./managers.client.ts";
import { projectLabel } from "./managers.list.ts";

// The Home composer. Its text is an order from the owner, so the target never moves on its own: it is set once, locked
// while there is text, and a target that went away has to be chosen again.

/** Target of a first order: start a manager, then send. Offered only while there are no managers. */
export const NEW = "new";
const ID_SHOWN = 4;

export interface Draft {
  text: string;
  /** A manager id or `NEW`; null until the list loaded, "" when the owner has to choose. */
  target: string | null;
  /** Folder a new manager starts in. */
  cwd: string;
  /** Division a new manager starts for; undefined while no explicit division exists (the plain manager starts). */
  division?: string;
  /** Sent with the text; kept across retries of the same text, so the host drops a repeat. */
  uuid: string;
  busy: boolean;
  error: string | null;
  sent: { id: string; text: string } | null;
  /** The folder of a first manager is locked too, until a start fails (a wrong folder must be fixable with the text kept). */
  folderLocked: boolean;
  /** A manager this box started that the list does not show yet. */
  started: ManagerRow | null;
}

export type DraftAction =
  | { type: "targets"; ids: readonly string[] }
  | { type: "pick"; id: string }
  | { type: "cwd"; cwd: string }
  | { type: "division"; division: string | undefined }
  | { type: "type"; text: string }
  | { type: "sending" }
  | { type: "started"; manager: ManagerRow }
  | { type: "failed"; error: string }
  | { type: "sent"; id: string; name: string }
  | { type: "dismiss" };

/** A v4 uuid; `crypto.randomUUID` is missing on plain http (a paired phone on the network). */
export function newUuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export const emptyDraft = (): Draft => ({ text: "", target: null, cwd: "", uuid: newUuid(), busy: false, error: null, sent: null, folderLocked: false, started: null });

let kept: Pick<Draft, "text" | "target" | "cwd" | "uuid" | "folderLocked"> | null = null;

/** Remembers an unsent text (in memory only) so it survives leaving Home; an empty or sent box forgets it. */
export function rememberDraft(d: Draft): void {
  if (d.busy) return;
  kept = d.text === "" ? null : { text: d.text, target: d.target, cwd: d.cwd, uuid: d.uuid, folderLocked: d.folderLocked };
}

/** The box as it was left: the kept text with its locked target, else empty. Home calls this when it opens. */
export const restoreDraft = (): Draft => ({ ...emptyDraft(), ...kept });

/** The picker is closed while there is text; it opens again only when the locked target is gone. */
export const isLocked = (d: Draft): boolean => d.busy || (d.text !== "" && d.target !== "");

function targets(prev: Draft, listed: readonly string[]): Draft {
  if (prev.busy) return prev;
  const shown = prev.started !== null && listed.includes(prev.started.id);
  const d = shown ? { ...prev, started: null } : prev;
  const ids = d.started ? [...listed, d.started.id] : listed;
  const first = ids[0] ?? NEW;
  if (d.target === null) return { ...d, target: first };
  if (d.target === "") return ids.length || d.text ? d : { ...d, target: NEW };
  if (d.target === NEW ? ids.length === 0 : ids.includes(d.target)) return d;
  // It went away (or, for NEW, a manager exists now). With text the owner chooses; without, only the never-used NEW may move on.
  if (d.text === "" && (d.target === NEW || ids.length === 0)) return { ...d, target: first };
  return { ...d, target: "" };
}

export function reduceDraft(d: Draft, a: DraftAction): Draft {
  switch (a.type) {
    case "targets": return targets(d, a.ids);
    case "pick": return isLocked(d) ? d : { ...d, target: a.id, folderLocked: false, error: null };
    case "cwd": return d.busy || d.folderLocked ? d : { ...d, cwd: a.cwd };
    case "division": return d.busy || d.folderLocked || a.division === d.division ? d : { ...d, division: a.division };
    case "type": return d.busy || a.text === d.text ? d : { ...d, text: a.text, uuid: newUuid(), error: null, folderLocked: a.text !== "" && (d.folderLocked || d.text === "") };
    case "sending": return { ...d, busy: true, error: null, sent: null };
    case "started": return { ...d, target: a.manager.id, started: a.manager };
    case "failed": return { ...d, busy: false, error: a.error, folderLocked: false };
    case "sent": return { ...emptyDraft(), target: d.target, cwd: d.cwd, started: d.started, sent: { id: a.id, text: `${d.text.trim() ? "Sent to" : "Started"} ${a.name}` } };
    case "dismiss": return { ...d, error: null, sent: null };
  }
}

/** Managers the box can send to: the list, plus the one it just started while the list lags. */
export const draftTargets = (rows: readonly ManagerRow[], d: Draft): ManagerRow[] => {
  const list = rows.filter((m) => !m.cwdMissing);
  return d.started && !list.some((m) => m.id === d.started!.id) ? [...list, d.started] : list;
};

/** The host is down, the owner did not stop it, and nothing is known to run on it: offer the first manager instead of a failure. `budgeted` holds every manager in the host's state file. */
export const isFirstRun = (data: ManagersList | undefined, error: Error | undefined, budgeted: Record<string, unknown> | undefined): boolean =>
  error instanceof ManagersApiError && error.startHost && !error.stoppedByOwner &&
  (data ? data.managers.length === 0 : budgeted !== undefined && Object.keys(budgeted).length === 0);

/** Display name of each manager, as the send button shows it; two with the same name get the start of their id. */
export function targetNames(rows: readonly ManagerRow[]): Record<string, string> {
  const base = (m: ManagerRow) => m.name ?? projectLabel(m.cwd, null).name;
  const count = (n: string) => rows.filter((m) => base(m) === n).length;
  return Object.fromEntries(rows.map((m) => [m.id, count(base(m)) > 1 ? `${base(m)} (${m.id.slice(0, ID_SHOWN)})` : base(m)]));
}

export interface SendDeps {
  list: () => Promise<Pick<ManagersList, "managers">>;
  start: typeof startManager;
  post: (id: string, text: string, uuid: string) => Promise<unknown>;
}
const DEPS: SendDeps = {
  list: listManagers,
  start: startManager,
  post: (id, text, uuid) => call("POST", `/api/managers/${encodeURIComponent(id)}/messages`, { text, uuid }),
};

/** A new manager starts without a prompt; its text then goes the same way as any other message. Every step reports to the reducer. */
export async function deliver(d: Draft, nameOf: (id: string) => string, dispatch: (a: DraftAction) => void, deps: SendDeps = DEPS): Promise<void> {
  if (!d.target) return;
  dispatch({ type: "sending" });
  let id = d.target;
  let name = nameOf(id);
  try {
    if (id === NEW) {
      // Starting in a project continues its manager when it has one: the text must not land there unasked.
      if ((await deps.list()).managers.length > 0) throw new Error("There is a manager already. Choose who gets this");
      const m = await deps.start({ cwd: d.cwd, ...(d.division ? { division: d.division } : {}) });
      if (d.division) rememberDivision(d.cwd, d.division);
      id = m.id;
      name = m.name ?? projectLabel(m.cwd, null).name;
      dispatch({ type: "started", manager: m });
      if (d.text.trim() && m.mode === "terminal") throw new Error(`${name} runs in a terminal. Open it there to give it this text`);
    }
    if (d.text.trim()) await deps.post(id, d.text, d.uuid);
    dispatch({ type: "sent", id, name });
  } catch (e) {
    const why = (e as { serverMessage?: string }).serverMessage ?? (e as Error).message;
    const what = id === NEW ? "start a manager" : d.target === NEW ? `send the text. ${name} was started and waits for it` : `send to ${name}`;
    dispatch({ type: "failed", error: `Couldn't ${what}. ${why.replace(/\.$/, "")}. Your text is kept. Try again.` });
  }
}
