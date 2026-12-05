import { personaOf, type Persona } from "../../roles/roles.persona.ts";
import type { DivisionView, PoolAgent } from "../../server/divisions.types.ts";

// The one place the Workspace turns an agent name into the name and face people see (hero, chat, cards, strip), so the same
// bot is never called two things on one page. UI only: prompts and ids keep the agent name.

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
