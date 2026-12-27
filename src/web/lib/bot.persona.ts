import { personName } from "../../host/manager.people.ts";
import { words } from "../../lang/lang.ts";
import { personaOf, type Persona } from "../../roles/roles.persona.ts";
import type { DivisionView, PoolAgent } from "../../server/divisions.types.ts";
import { divisionSlot, slotPersona } from "./division.persona.ts";
import type { ToneKey } from "./color.tokens.ts";
import type { StatusKey } from "./managers.status.ts";

// The one place the dashboard turns an agent name into the name and face people see (cards, chat, rows, headers), so the same
// bot is never called two things. UI only: prompts and ids keep the agent name.

const kindOf = (p: PoolAgent | undefined) => (p?.kind === "builtin" ? "external" : p?.kind);

type Kind = Parameters<typeof personaOf>[1];
/** The persona of an agent, from the pool or its known kind: a preset's own, else a generic one whose nickname is the name. */
export const personaFor = (name: string, from: readonly PoolAgent[] | Kind = []): Persona =>
  personaOf(name, typeof from === "string" || from === undefined ? from : kindOf(from.find((x) => x.name === name)));

/** Who answers a chat: the face role, the nickname and where it sits ("Manager · Default"). Plain Claude is just "Claude". `icon` is a division manager's own face (`bot:<id>:<colour>`). */
export interface Speaker { role: string; nickname: string; title: string; team?: string; manager: boolean; icon?: string | null; /** The manager's call name and animal id (host-assigned), when it has them. */ call?: string; animal?: string }

/** How the activity panel names the speaker: its call name ("Kambing"), else its persona's nickname. */
export const speakerName = (s: Pick<Speaker, "nickname" | "call">): string => (s.call === undefined ? s.nickname : personName(s.call));

export const CLAUDE_SPEAKER: Speaker = { role: "claude", nickname: "Claude", title: "Claude", manager: false };

/** The speaker of a team chat: its manager's persona, titled "Manager" on Default and "<team> manager" on a division. */
export function speakerOf(team: Pick<DivisionView, "manager" | "name" | "implicit"> & Partial<Pick<DivisionView, "id">> | undefined): Speaker {
  if (!team) return CLAUDE_SPEAKER;
  const own = !team.implicit && team.id ? managerPersona(team.id) : null;
  return {
    role: team.manager, nickname: own?.nickname ?? personaOf(team.manager).nickname, title: team.implicit ? "Manager" : `${team.name} manager`, team: team.name, manager: true,
    ...(own?.icon ? { icon: own.icon } : {}),
  };
}

/** "Cody (coder)", or just the name when the nickname is the name (custom agents). */
export function botLabel(name: string, pool: readonly PoolAgent[] = []): string {
  const nick = personaFor(name, pool).nickname;
  return nick === name ? name : `${nick} (${name})`;
}

/** "a", "a and b", "a, b and c". */
export const andList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : LIST_SAY().both(items.slice(0, -1).join(", "), items.at(-1)!));
const LIST_SAY = words({ both: (rest: string, last: string) => `${rest} and ${last}` }, { both: (rest, last) => `${rest} dan ${last}` });

/** True for a division manager's agent name (`frontend-manager`); the Default manager is plain `manager`. */
export const isDivisionManager = (name: string): boolean => name.endsWith(DIVISION_MANAGER) && name.length > DIVISION_MANAGER.length;

/** The name a bot goes by everywhere: its persona nickname; a division's manager agent (`frontend-manager`) goes by its own manager persona. */
export const botName = (name: string, from: readonly PoolAgent[] | Kind = []): string =>
  isDivisionManager(name) && !(Array.isArray(from) && from.some((p) => p.name === name)) ? managerPersona(name).nickname : personaFor(name, from).nickname;

/** The chosen face of a bot when it has one of its own: a division manager's derived face; null otherwise (the role's own bot). */
export const botIcon = (name: string): string | null => (isDivisionManager(name) ? managerPersona(name).icon : null);

/** A manager as people know it: its nickname, which manager it is ("frontend manager") and its face (`icon`, null = the manager bot). */
export interface ManagerPersona { nickname: string; title: string; division: string | null; icon: string | null }

const DIVISION_MANAGER = "-manager";

/**
 * The persona of a manager from its division id or agent id. `manager`, `main` or `default` → Max, "Default manager".
 * A division (`frontend` / `frontend-manager`) gets its own nickname and face, unique among the divisions (see division.persona.ts).
 */
export function managerPersona(id: string): ManagerPersona {
  const division = ["", "manager", "main", "default"].includes(id) ? null : id.replace(/-manager$/, "");
  if (!division) return { nickname: personaOf("manager").nickname, title: "Default manager", division: null, icon: null };
  const { nickname, icon } = slotPersona(divisionSlot(division));
  return { nickname, title: `${division} manager`, division, icon };
}

/** What a bot is doing right now, for its ring and pill. Managers map their status onto it with `presenceOf`. */
export type Presence = "idle" | "working" | "waiting" | "offline";

/** Label and tone per presence: the same words on every page. */
export const PRESENCE: Readonly<Record<Presence, { label: string; tone: ToneKey }>> = {
  idle: { get label() { return PRESENCE_SAY().idle; }, tone: "success" },
  working: { get label() { return PRESENCE_SAY().working; }, tone: "info" },
  waiting: { get label() { return PRESENCE_SAY().waiting; }, tone: "warning" },
  offline: { get label() { return PRESENCE_SAY().offline; }, tone: "neutral" },
};
const PRESENCE_SAY = words(
  { idle: "Idle", working: "Working", waiting: "Needs you", offline: "Offline" },
  { idle: "Menganggur", working: "Bekerja", waiting: "Menunggu Anda", offline: "Offline" },
);

/** A manager status as presence: starting/working work, needs-you/stuck wait for you, idle is idle, the rest are offline. */
export function presenceOf(key: StatusKey): Presence {
  if (key === "working" || key === "starting") return "working";
  if (key === "needs_you" || key === "stuck") return "waiting";
  return key === "idle" ? "idle" : "offline";
}
