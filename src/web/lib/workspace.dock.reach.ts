import type { ManagerRow } from "../../server/managers.types.ts";
import type { WorkView } from "../../board/work.state.ts";
import { words } from "../../lang/lang.ts";
import type { Act } from "./act.ts";
import { CENTRAL_NAME, centralHref, centralOf } from "./central.ts";
import { fmtRelative } from "./format.ts";
import { hashHref } from "./hash.route.ts";
import type { PeerManager, PeersOverview } from "./peers.client.ts";
import { managerChoices, type DeviceHead, type ManagerChoice } from "./workspace.mention.manager.ts";
import { listedManagers } from "./workspace.sidebar.managers.ts";
import { stateOfRow, type SidebarModel } from "./workspace.sidebar.model.ts";
import { chatWords, markOf, STATE_SAY, type Mark } from "./workspace.sidebar.words.ts";

// Every manager the owner can reach, for the People card: this computer's as the project list has them, then the ones of other
// devices that the `@` menu names, each with what it does now.

const SAY = words(
  { idle: "Idle", asleep: (ago: string) => `Asleep · ${ago}`, offline: "Offline", answer: "Waiting for an answer", here: "This computer" },
  { idle: "Menganggur", asleep: (ago) => `Tidur · ${ago}`, offline: "Offline", answer: "Menunggu jawaban", here: "Komputer ini" },
);

/** One line of the list. `choice.waiting`: it stands for a whole device whose managers are not known yet; `choice.project` is "" for Central. */
export interface Reach {
  choice: ManagerChoice;
  /** As its device sent it; absent for a whole device, and for this computer's own. */ manager?: PeerManager;
  words: string; mark: Mark | null;
  /** The still picture of a state without a mark. */ rest?: Act;
  /** Its chat on this computer: what the chat is called, and where it opens. */ chat?: { id: string; title: string; href: string };
  /** Its chat was archived and nothing goes on in it: the card leaves it out, as the chat list does. */ archived?: true;
}

/** The state another device last sent. Nothing it waits for is the owner's to answer here, and an offline device's last word is old. */
function toldState(status: string, online: boolean): Pick<Reach, "words" | "mark" | "rest"> {
  const t = SAY();
  if (!online) return { words: t.offline, mark: null, rest: "offline" };
  if (status === "working") return { words: STATE_SAY().working, mark: "working" };
  return status === "needs_you" ? { words: t.answer, mark: null, rest: "helpers" } : { words: t.idle, mark: null, rest: "idle" };
}

/** What a chat here does now; one that sleeps says since when. Words without a mark are a pause, such as his own stop. */
function ownState(state: WorkView, at: string | null, now: number): Pick<Reach, "words" | "mark" | "rest"> {
  const said = chatWords(state, now);
  const mark = markOf(state);
  if (said) return { words: said, mark, ...(mark ? {} : { rest: "paused" }) };
  return state.state === "paused" && state.reason === "asleep" && at ? { words: SAY().asleep(fmtRelative(at, now)), mark, rest: "asleep" } : { words: SAY().idle, mark, rest: "idle" };
}

/** This computer's managers: Central, then those of the project list, in its order and under its project names. */
export function ownRows(model: SidebarModel, managers: readonly ManagerRow[], now: number): Reach[] {
  const here = SAY().here;
  const head: DeviceHead = { key: "", device: here, face: here, trust: null, presence: null, online: true };
  const choice = (id: string, name: string, animal: string | null, project: string, task: string | null): ManagerChoice =>
    ({ handle: `chat:${id}`, name, animal, project, device: here, insert: "", task, status: "", head });
  const central = centralOf(managers) as ManagerRow | undefined;
  // The mark the chat list leaves a chat out by (workspace.use.ts).
  const closing = new Set(managers.filter((m) => m.closing).map((m) => m.id));
  return [
    ...(central ? [{ choice: choice(central.id, CENTRAL_NAME, central.animal ?? null, "", null), ...ownState(stateOfRow(central), central.lastEventAt, now), chat: { id: central.id, title: "", href: centralHref(central.id) } }] : []),
    ...listedManagers(model).map(({ root, chat: c, name, project }): Reach => ({
      choice: choice(c.id, name, c.animal ?? null, project, c.title), ...ownState(c.state, c.at, now), chat: { id: c.id, title: c.title, href: hashHref("/workspace", { root, chat: c.id }) },
      ...(closing.has(c.id) && c.state.state !== "working" && c.state.state !== "waiting" && { archived: true }),
    })),
  ];
}

/** The managers of other devices: the busy ones first, else in the order of the `@` menu (by device, then project). */
export function reachRows(o: PeersOverview, now: number): Reach[] {
  const managers = new Map(o.contacts.flatMap((d) => d.projects.flatMap((p) => p.managers.map((m) => [m.handle, m] as const))));
  const rows = managerChoices(o, undefined, now).filter((c) => c.head.key !== o.me.deviceId).map((choice): Reach => {
    const manager = managers.get(choice.handle);
    if (choice.waiting || !manager) return { choice, words: "", mark: null };
    return { choice, manager, ...toldState(choice.status, choice.head.online) };
  });
  return rows.sort((a, b) => Number(b.mark !== null) - Number(a.mark !== null));
}
