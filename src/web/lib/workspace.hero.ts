import { DIVISION_MANAGER_SUFFIX } from "../../config/config.divisions.ts";
import { personaOf } from "../../roles/roles.persona.ts";
import type { RoleRow } from "../../server/dashboard.types.ts";
import type { DivisionsResponse, DivisionView, PoolAgent } from "../../server/divisions.types.ts";
import { modelChip } from "./divisions.team.ts";
import { defaultFirst, jobOf } from "./divisions.view.ts";
import { STARTERS, type AgentKey } from "./workspace.model.ts";

// The new-chat screen's view model: who is on the team the next chat runs, what to suggest, and the composer's words.
// Pure, so it is tested without a DOM; every fact comes from the divisions snapshot (GET /api/divisions).

/** What a manager does, in one line, for every team. */
export const MANAGER_LINE = "Plans the work, hands it to the team, checks the result.";
/** The "How it works" steps, in order. */
export const HOW_IT_WORKS = ["You", "Manager plans", "Bots work in parallel", "Manager checks", "You review"] as const;
/** Where "How it works" links: the divisions guide. */
export const TEAMS_DOC_URL = "https://github.com/makurosolusi/claude-manager/blob/main/docs/divisions.md";
/** Most starters shown at once. */
export const STARTERS_MAX = 4;

/** One bot as the hero shows it. */
export interface HeroBot { name: string; nickname: string; job: string; goodFor: string; model: string }
/** The team (or plain Claude) a new chat would run. */
export interface Hero {
  key: AgentKey;
  name: string;
  purpose: string;
  /** Absent for plain Claude. */
  manager?: { role: string; nickname: string; title: string };
  /** Agent the chat runs as (`manager`, `<id>-manager`); absent for plain Claude. */
  agent?: string;
  bots: HeroBot[];
  /** A team is picked but not known yet: `loading` until the divisions list arrives, `unknown` when it is not in it. Send stays off. */
  pending?: "loading" | "unknown";
}

/** The agent choice that starts a chat with this division: Default is the `manager` preset. */
export const keyOfDivision = (d: Pick<DivisionView, "id" | "implicit">): AgentKey => (d.implicit ? "manager" : `division:${d.id}`);

const kindOf = (p: PoolAgent | undefined) => (p?.kind === "builtin" ? "external" : p?.kind);

/** A pool agent as a hero bot: nickname and "good for" from its persona, else its own description. */
function botOf(name: string, pool: readonly PoolAgent[]): HeroBot {
  const p = pool.find((x) => x.name === name);
  const persona = personaOf(name, kindOf(p));
  const job = p ? jobOf(p) : "";
  return {
    name, nickname: persona.nickname, job, goodFor: persona.goodFor.filter(Boolean).join(", ") || job,
    model: modelChip({ model: p?.model ?? null, tier: p?.tier ?? null, builtin: p?.kind === "builtin" }),
  };
}

export const PLAIN: Hero = { key: "claude", name: "Plain Claude", purpose: "One Claude, no team. Good for quick questions and small edits.", bots: [] };

/** A division as a hero; disabled agents keep their roster place but do not run, so they are left out. */
export function heroOfDivision(d: DivisionView, pool: readonly PoolAgent[]): Hero {
  const persona = personaOf(d.manager);
  return {
    key: keyOfDivision(d), name: d.name, purpose: d.purpose || "Your general team for any kind of work.", agent: d.agent,
    manager: { role: d.manager, nickname: persona.nickname, title: d.implicit ? "Manager" : `${d.name} manager` },
    bots: d.roster.filter((n) => !pool.find((p) => p.name === n)?.disabled).map((n) => botOf(n, pool)),
  };
}

/** The hero for an agent choice. A picked team is never shown as plain Claude: while the list loads, or when the team is not in it, the hero says so. */
export function heroOf(key: AgentKey, snap: Pick<DivisionsResponse, "items" | "pool"> | undefined): Hero {
  if (key === "claude") return PLAIN;
  const d = snap?.items.find((x) => keyOfDivision(x) === key);
  if (d) return heroOfDivision(d, snap!.pool);
  return snap
    ? { key, name: "Unknown team", purpose: "This team is not in your divisions any more. Pick another team.", bots: [], pending: "unknown" }
    : { key, name: "Loading your team…", purpose: "", bots: [], pending: "loading" };
}

/** Why Send is off for a team that is not known; undefined once it is (or for plain Claude). */
export const pendingReason = (hero: Pick<Hero, "pending">): string | undefined =>
  hero.pending === "loading" ? "Loading your team…" : hero.pending === "unknown" ? "This team is not available. Pick another team to send." : undefined;

/** The switcher's cards: Default, each division, then plain Claude. */
export const teamCards = (snap: Pick<DivisionsResponse, "items" | "pool"> | undefined): Hero[] =>
  [...defaultFirst(snap?.items ?? []).map((d) => heroOfDivision(d, snap!.pool)), PLAIN];

/** One suggestion: `faces` are the roles that would take part (the manager first). */
export interface Starter { label: string; hint: string; prompt: string; faces: string[] }

interface Recipe { needs: string[]; label: string; prompt: (project: string) => string }
/** Starters by the roles they need, best first; a team gets each one whose roles it has. Never per project: the project only fills the text. */
const RECIPES: Recipe[] = [
  { needs: ["coder", "tester"], label: "Plan and build a feature", prompt: (p) => `Plan this feature for ${p}, build it, and test it end to end: ` },
  { needs: ["coder"], label: "Plan and build a feature", prompt: (p) => `Plan this feature for ${p} and build it: ` },
  { needs: ["reviewer"], label: "Review the last changes", prompt: (p) => `Review the latest changes in ${p} and tell me what would break, riskiest first.` },
  { needs: ["debugger"], label: "Find why something fails", prompt: (p) => `Find out why this fails in ${p} and prove the root cause before fixing it: ` },
  { needs: ["researcher"], label: "Explain how this project works", prompt: (p) => `Explain what ${p} does and how it is organised, in plain language.` },
  { needs: ["architect"], label: "Plan a change before coding", prompt: (p) => `Draw up a safe step-by-step plan for this change in ${p}, without writing code yet: ` },
  { needs: ["tester"], label: "Test a feature end to end", prompt: (p) => `Try this feature of ${p} like a user and pin every bug you find as a test: ` },
  { needs: ["writer"], label: "Bring the docs up to date", prompt: (p) => `Check that the docs of ${p} match what the code does and fix what is out of date.` },
  { needs: ["releaser"], label: "Get a release ready", prompt: (p) => `Run the pre-release checklist for ${p} and tell me what blocks a release.` },
];

const hintOf = (needs: readonly string[]) => (needs.length > 1 ? `Manager splits it across ${needs.join(" + ")}` : needs[0]!);

/** Starters for a team, from its roles (and a direct one per custom bot no recipe covers); plain Claude gets the generic three. */
export function startersFor(hero: Hero, project: string): Starter[] {
  if (hero.pending) return [];
  if (!hero.manager) return STARTERS.map((s) => ({ label: s.label, hint: "Claude", prompt: s.prompt, faces: [] }));
  const roles = new Set(hero.bots.map((b) => b.name));
  const out: Starter[] = [];
  for (const r of RECIPES) {
    if (!r.needs.every((n) => roles.has(n)) || out.some((s) => s.label === r.label)) continue;
    out.push({ label: r.label, hint: hintOf(r.needs), prompt: r.prompt(project), faces: [hero.manager.role, ...r.needs] });
  }
  const covered = new Set(RECIPES.flatMap((r) => r.needs));
  for (const b of hero.bots.filter((x) => !covered.has(x.name))) {
    out.push({ label: `Ask ${b.nickname} for help`, hint: b.job || b.name, prompt: `Ask the ${b.name} agent to help with this in ${project}: `, faces: [hero.manager.role, b.name] });
  }
  if (out.length === 0) out.push({ label: "Plan a piece of work", hint: "Manager", prompt: `Plan this piece of work in ${project} and tell me the steps: `, faces: [hero.manager.role] });
  return out.slice(0, STARTERS_MAX);
}

/** The composer's placeholder: it names the manager who reads it. */
export const placeholderFor = (hero: Hero, project: string): string =>
  hero.manager ? `Tell ${hero.manager.nickname} what you need…` : hero.pending ? "Tell your team what you need…" : `Ask Claude about ${project}`;
/** The Send button's words when a team answers; plain Claude keeps the bare arrow. */
export const SEND_TO_TEAM = "Send to team";
export const sendLabelFor = (hero: Pick<Hero, "manager" | "pending">): string | undefined => (hero.manager || hero.pending ? SEND_TO_TEAM : undefined);
/** Text that asks one bot directly; the manager hands it straight over. */
export const askDirectly = (bot: Pick<HeroBot, "name">): string => `Ask the ${bot.name} agent directly: `;

/** True for a chat run by a team (the Default manager or a division's), so the rail shows the team face. */
export const isTeamAgent = (agent: string | null | undefined): boolean => agent === "manager" || (!!agent && agent.endsWith(DIVISION_MANAGER_SUFFIX));

/** Today's spend of a team: its manager plus its bots, from the per-role usage since local midnight. */
export function teamSpend(rows: readonly Pick<RoleRow, "role" | "cost_usd">[], hero: Hero): number {
  if (!hero.agent) return 0;
  const mine = new Set([hero.agent, ...hero.bots.map((b) => b.name)]);
  return rows.reduce((sum, r) => sum + (mine.has(r.role) ? r.cost_usd : 0), 0);
}

/** Local midnight as an ISO time: the `since` of "today". */
export const startOfDay = (now: Date): string => new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
