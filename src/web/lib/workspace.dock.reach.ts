import type { ManagerRow } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";
import type { PeerManager, PeersOverview } from "./peers.client.ts";
import { managerChoices, type ManagerChoice } from "./workspace.mention.manager.ts";
import { stateOfRow } from "./workspace.sidebar.model.ts";
import { chatWords, markOf, STATE_SAY, type Mark } from "./workspace.sidebar.words.ts";

// Every manager the owner can reach, for the People card: the ones the `@` menu names, each with what it does now.

const SAY = words({ idle: "Idle", offline: "Offline", answer: "Waiting for an answer" }, { idle: "Menganggur", offline: "Offline", answer: "Menunggu jawaban" });

/** One line of the list. `choice.waiting`: it stands for a whole device whose managers are not known yet. */
export interface Reach {
  choice: ManagerChoice;
  /** As its device sent it; absent for a whole device. */ manager?: PeerManager;
  words: string; mark: Mark | null;
  /** Its chat on this computer. */ chat?: string;
}

/** The state another device last sent. Nothing it waits for is the owner's to answer here, and an offline device's last word is old. */
function toldState(status: string, online: boolean): Pick<Reach, "words" | "mark"> {
  const t = SAY();
  if (!online) return { words: t.offline, mark: null };
  if (status === "working") return { words: STATE_SAY().working, mark: "working" };
  return { words: status === "needs_you" ? t.answer : t.idle, mark: null };
}

/** The busy ones first, else in the order of the `@` menu (by device, then project). `local`: this computer's own rows, which know more than its directory. */
export function reachRows(o: PeersOverview, local: readonly ManagerRow[], now: number): Reach[] {
  const managers = new Map([o.me, ...o.contacts].flatMap((d) => d.projects.flatMap((p) => p.managers.map((m) => [m.handle, m] as const))));
  const rows = managerChoices(o, undefined, now).map((choice): Reach => {
    const manager = managers.get(choice.handle);
    if (choice.waiting || !manager) return { choice, words: "", mark: null };
    const own = choice.head.key === o.me.deviceId ? local.find((m) => m.label === manager.label || m.label?.endsWith(` · ${manager.label}`)) : undefined;
    if (!own) return { choice, manager, ...toldState(choice.status, choice.head.online) };
    const state = stateOfRow(own);
    return { choice, manager, words: chatWords(state) || SAY().idle, mark: markOf(state), chat: own.id };
  });
  return rows.sort((a, b) => Number(b.mark !== null) - Number(a.mark !== null));
}
