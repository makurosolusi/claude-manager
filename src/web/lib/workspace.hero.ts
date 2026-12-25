import { DIVISION_MANAGER_SUFFIX } from "../../config/config.divisions.ts";
import { words } from "../../lang/lang.ts";
import type { RoleRow } from "../../server/dashboard.types.ts";
import type { DivisionsResponse, DivisionView, PoolAgent } from "../../server/divisions.types.ts";
import { purposeText } from "./divisions.purpose.ts";
import { modelChip } from "./divisions.team.ts";
import { defaultFirst, jobOf } from "./divisions.view.ts";
import { STARTERS, type AgentKey } from "./workspace.model.ts";
import { personaFor, speakerOf } from "./workspace.persona.ts";

// The new-chat screen's view model: who is on the team the next chat runs, what to suggest, and the composer's words.
// Pure, so it is tested without a DOM; every fact comes from the divisions snapshot (GET /api/divisions).

const SAY = words(
  {
    managerLine: "Plans the work, hands it to the team, checks the result.", you: "You", plans: "Manager plans", parallel: "Bots work in parallel", checks: "Manager checks", review: "You review",
    plain: "Plain Claude", plainPurpose: "One Claude, no team. Good for quick questions and small edits.", general: "Your general team for any kind of work.",
    unknown: "Unknown team", gone: "This team is not in your divisions any more. Pick another team.", loading: "Loading your team…", unavailable: "This team is not available. Pick another team to send.",
    build: "Plan and build a feature", buildTest: (p: string) => `Plan this feature for ${p}, build it, and test it end to end: `, buildOnly: (p: string) => `Plan this feature for ${p} and build it: `,
    review_: "Review the last changes", reviewPrompt: (p: string) => `Review the latest changes in ${p} and tell me what would break, riskiest first.`,
    debug: "Find why something fails", debugPrompt: (p: string) => `Find out why this fails in ${p} and prove the root cause before fixing it: `,
    explain: "Explain how this project works", explainPrompt: (p: string) => `Explain what ${p} does and how it is organised, in plain language.`,
    design: "Plan a change before coding", designPrompt: (p: string) => `Draw up a safe step-by-step plan for this change in ${p}, without writing code yet: `,
    test: "Test a feature end to end", testPrompt: (p: string) => `Try this feature of ${p} like a user and pin every bug you find as a test: `,
    docs: "Bring the docs up to date", docsPrompt: (p: string) => `Check that the docs of ${p} match what the code does and fix what is out of date.`,
    release: "Get a release ready", releasePrompt: (p: string) => `Run the pre-release checklist for ${p} and tell me what blocks a release.`,
    splits: (needs: string) => `Manager splits it across ${needs}`, help: (nick: string) => `Ask ${nick} for help`, helpPrompt: (name: string, p: string) => `Ask the ${name} agent to help with this in ${p}: `,
    piece: "Plan a piece of work", piecePrompt: (p: string) => `Plan this piece of work in ${p} and tell me the steps: `, manager: "Manager",
    tell: (nick: string) => `Tell ${nick} what you need…`, tellTeam: "Tell your team what you need…", askAbout: (p: string) => `Ask Claude about ${p}`, direct: (name: string) => `Ask the ${name} agent directly: `,
  },
  {
    managerLine: "Merencanakan pekerjaan, membaginya ke tim, memeriksa hasilnya.", you: "Anda", plans: "Manager merencanakan", parallel: "Bot bekerja bersamaan", checks: "Manager memeriksa", review: "Anda meninjau",
    plain: "Claude biasa", plainPurpose: "Satu Claude, tanpa tim. Cocok untuk pertanyaan singkat dan suntingan kecil.", general: "Tim umum Anda untuk segala jenis pekerjaan.",
    unknown: "Tim tidak dikenal", gone: "Tim ini tidak ada lagi di divisi Anda. Pilih tim lain.", loading: "Memuat tim Anda…", unavailable: "Tim ini tidak tersedia. Pilih tim lain untuk mengirim.",
    build: "Rencanakan dan buat fitur", buildTest: (p) => `Rencanakan fitur ini untuk ${p}, buat, dan uji dari awal sampai akhir: `, buildOnly: (p) => `Rencanakan fitur ini untuk ${p} lalu buat: `,
    review_: "Tinjau perubahan terakhir", reviewPrompt: (p) => `Tinjau perubahan terbaru di ${p} dan beri tahu apa yang bisa rusak, yang paling berisiko dulu.`,
    debug: "Cari penyebab kegagalan", debugPrompt: (p) => `Cari tahu kenapa ini gagal di ${p} dan buktikan akar masalahnya sebelum memperbaiki: `,
    explain: "Jelaskan cara kerja proyek ini", explainPrompt: (p) => `Jelaskan apa yang dilakukan ${p} dan bagaimana susunannya, dengan bahasa sederhana.`,
    design: "Rencanakan perubahan sebelum menulis kode", designPrompt: (p) => `Susun rencana bertahap yang aman untuk perubahan ini di ${p}, tanpa menulis kode dulu: `,
    test: "Uji fitur dari awal sampai akhir", testPrompt: (p) => `Coba fitur ini di ${p} seperti pengguna dan catat setiap bug yang ditemukan sebagai tes: `,
    docs: "Perbarui dokumentasi", docsPrompt: (p) => `Periksa apakah dokumentasi ${p} sesuai dengan kerja kodenya dan perbaiki yang usang.`,
    release: "Siapkan rilis", releasePrompt: (p) => `Jalankan checklist prarilis untuk ${p} dan beri tahu apa yang menghalangi rilis.`,
    splits: (needs) => `Manager membaginya ke ${needs}`, help: (nick) => `Minta bantuan ${nick}`, helpPrompt: (name, p) => `Minta agent ${name} membantu hal ini di ${p}: `,
    piece: "Rencanakan satu pekerjaan", piecePrompt: (p) => `Rencanakan pekerjaan ini di ${p} dan beri tahu langkahnya: `, manager: "Manager",
    tell: (nick) => `Sampaikan kebutuhan Anda ke ${nick}…`, tellTeam: "Sampaikan kebutuhan Anda ke tim…", askAbout: (p) => `Tanya Claude tentang ${p}`, direct: (name) => `Tanya langsung agent ${name}: `,
  },
);

/** What a manager does, in one line, for every team. */
export const managerLine = (): string => SAY().managerLine;
/** The "How it works" steps, in order. */
export const howItWorks = (): string[] => { const t = SAY(); return [t.you, t.plans, t.parallel, t.checks, t.review]; };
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
  manager?: { role: string; nickname: string; title: string; /** A division manager's own face. */ icon?: string | null };
  /** Agent the chat runs as (`manager`, `<id>-manager`); absent for plain Claude. */
  agent?: string;
  bots: HeroBot[];
  /** A team is picked but not known yet: `loading` until the divisions list arrives, `unknown` when it is not in it. Send stays off. */
  pending?: "loading" | "unknown";
}

/** The agent choice that starts a chat with this division: Default is the `manager` preset. */
export const keyOfDivision = (d: Pick<DivisionView, "id" | "implicit">): AgentKey => (d.implicit ? "manager" : `division:${d.id}`);

/** A pool agent as a hero bot: nickname and "good for" from its persona, else its own description. */
function botOf(name: string, pool: readonly PoolAgent[]): HeroBot {
  const p = pool.find((x) => x.name === name);
  const persona = personaFor(name, pool);
  const job = p ? jobOf(p) : "";
  return {
    name, nickname: persona.nickname, job, goodFor: persona.goodFor.filter(Boolean).join(", ") || job,
    model: modelChip({ model: p?.model ?? null, tier: p?.tier ?? null, builtin: p?.kind === "builtin" }),
  };
}

export const PLAIN: Hero = { key: "claude", get name() { return SAY().plain; }, get purpose() { return SAY().plainPurpose; }, bots: [] };

/** A division as a hero; disabled agents keep their roster place but do not run, so they are left out. */
export function heroOfDivision(d: DivisionView, pool: readonly PoolAgent[]): Hero {
  const { role, nickname, title, icon } = speakerOf(d);
  return {
    key: keyOfDivision(d), name: d.name, purpose: purposeText(d) || SAY().general, agent: d.agent,
    manager: { role, nickname, title, icon },
    bots: d.roster.filter((n) => !pool.find((p) => p.name === n)?.disabled).map((n) => botOf(n, pool)),
  };
}

/** The hero for an agent choice. A picked team is never shown as plain Claude: while the list loads, or when the team is not in it, the hero says so. */
export function heroOf(key: AgentKey, snap: Pick<DivisionsResponse, "items" | "pool"> | undefined): Hero {
  if (key === "claude") return PLAIN;
  const d = snap?.items.find((x) => keyOfDivision(x) === key);
  if (d) return heroOfDivision(d, snap!.pool);
  return snap
    ? { key, name: SAY().unknown, purpose: SAY().gone, bots: [], pending: "unknown" }
    : { key, name: SAY().loading, purpose: "", bots: [], pending: "loading" };
}

/** Why Send is off for a team that is not known; undefined once it is (or for plain Claude). */
export const pendingReason = (hero: Pick<Hero, "pending">): string | undefined =>
  hero.pending === "loading" ? SAY().loading : hero.pending === "unknown" ? SAY().unavailable : undefined;

/** The switcher's cards: Default, each division, then plain Claude. */
export const teamCards = (snap: Pick<DivisionsResponse, "items" | "pool"> | undefined): Hero[] =>
  [...defaultFirst(snap?.items ?? []).map((d) => heroOfDivision(d, snap!.pool)), PLAIN];

/** One suggestion: `faces` are the roles that would take part (the manager first). */
export interface Starter { label: string; hint: string; prompt: string; faces: string[] }

type Words = ReturnType<typeof SAY>;
interface Recipe { needs: string[]; label: (t: Words) => string; prompt: (t: Words, project: string) => string }
/** Starters by the roles they need, best first; a team gets each one whose roles it has. Never per project: the project only fills the text. */
const RECIPES: Recipe[] = [
  { needs: ["coder", "tester"], label: (t) => t.build, prompt: (t, p) => t.buildTest(p) },
  { needs: ["coder"], label: (t) => t.build, prompt: (t, p) => t.buildOnly(p) },
  { needs: ["reviewer"], label: (t) => t.review_, prompt: (t, p) => t.reviewPrompt(p) },
  { needs: ["debugger"], label: (t) => t.debug, prompt: (t, p) => t.debugPrompt(p) },
  { needs: ["researcher"], label: (t) => t.explain, prompt: (t, p) => t.explainPrompt(p) },
  { needs: ["architect"], label: (t) => t.design, prompt: (t, p) => t.designPrompt(p) },
  { needs: ["tester"], label: (t) => t.test, prompt: (t, p) => t.testPrompt(p) },
  { needs: ["writer"], label: (t) => t.docs, prompt: (t, p) => t.docsPrompt(p) },
  { needs: ["releaser"], label: (t) => t.release, prompt: (t, p) => t.releasePrompt(p) },
];

const hintOf = (needs: readonly string[]) => (needs.length > 1 ? SAY().splits(needs.join(" + ")) : needs[0]!);

/** Starters for a team, from its roles (and a direct one per custom bot no recipe covers); plain Claude gets the generic three. */
export function startersFor(hero: Hero, project: string): Starter[] {
  if (hero.pending) return [];
  if (!hero.manager) return STARTERS.map((s) => ({ label: s.label, hint: "Claude", prompt: s.prompt, faces: [] }));
  const roles = new Set(hero.bots.map((b) => b.name));
  const out: Starter[] = [];
  const t = SAY();
  for (const r of RECIPES) {
    if (!r.needs.every((n) => roles.has(n)) || out.some((s) => s.label === r.label(t))) continue;
    out.push({ label: r.label(t), hint: hintOf(r.needs), prompt: r.prompt(t, project), faces: [hero.manager.role, ...r.needs] });
  }
  const covered = new Set(RECIPES.flatMap((r) => r.needs));
  for (const b of hero.bots.filter((x) => !covered.has(x.name))) {
    out.push({ label: t.help(b.nickname), hint: b.job || b.name, prompt: t.helpPrompt(b.name, project), faces: [hero.manager.role, b.name] });
  }
  if (out.length === 0) out.push({ label: t.piece, hint: t.manager, prompt: t.piecePrompt(project), faces: [hero.manager.role] });
  return out.slice(0, STARTERS_MAX);
}

/** The composer's placeholder: it names the manager who reads it. */
export const placeholderFor = (hero: Hero, project: string): string =>
  hero.manager ? SAY().tell(hero.manager.nickname) : hero.pending ? SAY().tellTeam : SAY().askAbout(project);
/** Text that asks one bot directly; the manager hands it straight over. */
export const askDirectly = (bot: Pick<HeroBot, "name">): string => SAY().direct(bot.name);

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
