import { personaOf, type Persona } from "../../roles/roles.persona.ts";
import type { DivisionView, PoolAgent } from "../../server/divisions.types.ts";
import { BOT_COLORS, BOT_IDS, BOT_LABEL, botRef } from "../bots/bots.catalog.ts";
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
export interface Speaker { role: string; nickname: string; title: string; team?: string; manager: boolean; icon?: string | null }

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
export const andList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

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
/** Faces a division manager can get: the 20 non-preset bots, so it never looks like one of the preset agents on its team. */
const DIVISION_FACES = BOT_IDS.slice(BOT_IDS.indexOf("sprout"));
/** FNV-1a: a small stable hash, the same in every browser and on every call. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * The persona of a manager from its division id or agent id. `manager`, `main` or `default` → Max, "Default manager".
 * A division (`frontend` / `frontend-manager`) gets its own nickname and face from a hash of its id: stable, and never a preset agent's face.
 */
export function managerPersona(id: string): ManagerPersona {
  const division = ["", "manager", "main", "default"].includes(id) ? null : id.replace(/-manager$/, "");
  if (!division) return { nickname: personaOf("manager").nickname, title: "Default manager", division: null, icon: null };
  const h = hash(division);
  const face = DIVISION_FACES[h % DIVISION_FACES.length]!;
  const color = BOT_COLORS[Math.floor(h / DIVISION_FACES.length) % BOT_COLORS.length]!;
  return { nickname: BOT_LABEL[face], title: `${division} manager`, division, icon: botRef(face, color) };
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
