import { personaOf, type Persona } from "../../roles/roles.persona.ts";
import type { DivisionView, PoolAgent } from "../../server/divisions.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import type { StatusKey } from "./managers.status.ts";

// The one place the dashboard turns an agent name into the name and face people see (cards, chat, rows, headers), so the same
// bot is never called two things. UI only: prompts and ids keep the agent name.

const kindOf = (p: PoolAgent | undefined) => (p?.kind === "builtin" ? "external" : p?.kind);

type Kind = Parameters<typeof personaOf>[1];
/** The persona of an agent, from the pool or its known kind: a preset's own, else a generic one whose nickname is the name. */
export const personaFor = (name: string, from: readonly PoolAgent[] | Kind = []): Persona =>
  personaOf(name, typeof from === "string" || from === undefined ? from : kindOf(from.find((x) => x.name === name)));

/** Who answers a chat: the face role, the nickname and where it sits ("Manager · Default"). Plain Claude is just "Claude". */
export interface Speaker { role: string; nickname: string; title: string; team?: string; manager: boolean }

export const CLAUDE_SPEAKER: Speaker = { role: "claude", nickname: "Claude", title: "Claude", manager: false };

/** The speaker of a team chat: its manager's persona, titled "Manager" on Default and "<team> manager" on a division. */
export function speakerOf(team: Pick<DivisionView, "manager" | "name" | "implicit"> | undefined): Speaker {
  if (!team) return CLAUDE_SPEAKER;
  return { role: team.manager, nickname: personaOf(team.manager).nickname, title: team.implicit ? "Manager" : `${team.name} manager`, team: team.name, manager: true };
}

/** "Cody (coder)", or just the name when the nickname is the name (custom agents). */
export function botLabel(name: string, pool: readonly PoolAgent[] = []): string {
  const nick = personaFor(name, pool).nickname;
  return nick === name ? name : `${nick} (${name})`;
}

/** "a", "a and b", "a, b and c". */
export const andList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** The name a bot goes by everywhere: its persona nickname (a division's manager is its manager role's, never "manager" or a path). */
export const botName = (name: string, from: readonly PoolAgent[] | Kind = []): string => personaFor(name, from).nickname;

/** A manager as people know it: the manager persona's nickname and which manager it is ("frontend manager"). */
export interface ManagerPersona { nickname: string; title: string; division: string | null }

/** The persona of a manager from its division id or agent id: `frontend` / `frontend-manager` → Max, "frontend manager"; `manager`, `main` or `default` → Max, "Default manager". */
export function managerPersona(id: string): ManagerPersona {
  const division = ["", "manager", "main", "default"].includes(id) ? null : id.replace(/-manager$/, "");
  return { nickname: personaOf("manager").nickname, title: division ? `${division} manager` : "Default manager", division };
}

/** What a bot is doing right now, for its ring and pill. Managers map their status onto it with `presenceOf`. */
export type Presence = "idle" | "working" | "waiting" | "offline";

/** Label and tone per presence: the same words on every page. */
export const PRESENCE: Readonly<Record<Presence, { label: string; tone: ToneKey }>> = {
  idle: { label: "Idle", tone: "success" },
  working: { label: "Working", tone: "info" },
  waiting: { label: "Needs you", tone: "warning" },
  offline: { label: "Offline", tone: "neutral" },
};

/** A manager status as presence: starting/working work, needs-you/stuck wait for you, idle is idle, the rest are offline. */
export function presenceOf(key: StatusKey): Presence {
  if (key === "working" || key === "starting") return "working";
  if (key === "needs_you" || key === "stuck") return "waiting";
  return key === "idle" ? "idle" : "offline";
}
