import type { ManagerRecord } from "../../host/host.types.ts";
import { words } from "../../lang/lang.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { displayOf } from "./projects.tree.ts";
import type { ToneKey } from "./color.tokens.ts";
import type { Tone } from "./managers.model.ts";

const createdAt = (m: Pick<ManagerRecord, "createdAt">) => Date.parse(m.createdAt) || 0;

/**
 * Stable manager order: pinned first, then newest created first, then the id. Never by activity or status: a live update
 * must not move a row (status shows as a badge).
 */
export const byCreated = (a: Pick<ManagerRecord, "pinned" | "createdAt" | "id">, b: Pick<ManagerRecord, "pinned" | "createdAt" | "id">): number =>
  Number(b.pinned) - Number(a.pinned) || createdAt(b) - createdAt(a) || a.id.localeCompare(b.id);

/** Managers in their stable order (byCreated). */
export const sortManagers = <T extends ManagerRecord>(rows: readonly T[]): T[] => [...rows].sort(byCreated);

/** Which managers most need a card when only a few fit: waiting for the owner, then busy, then open, then stopped. */
const cardRank = (m: Pick<ManagerRecord, "status"> & { workers?: number }): number =>
  m.status === "needs_you" ? 0 : m.status === "working" || m.status === "starting" || (m.workers ?? 0) > 0 ? 1 : m.status === "suspended" || m.status === "exited" ? 3 : 2;

/**
 * The `max` cards Home shows: picked by need (cardRank, then the stable order), shown in the stable order. A busy manager is
 * never hidden, and a card moves only when the set changes, not when its state does.
 */
export function homeCards<T extends ManagerRecord>(rows: readonly T[], max: number): T[] {
  const stable = sortManagers(rows);
  const picked = new Set([...stable].sort((a, b) => cardRank(a) - cardRank(b) || byCreated(a, b)).slice(0, max));
  return stable.filter((m) => picked.has(m));
}

/** Swaps one manager's record into the list (a `status` frame, which carries no `cwdMissing`: the row keeps it until the next fetch); unknown ids are appended. */
export function withManager(list: ManagersList, m: ManagerRecord): ManagersList {
  const has = list.managers.some((x) => x.id === m.id);
  return { ...list, managers: has ? list.managers.map((x) => (x.id === m.id ? { ...m, ...(x.cwdMissing ? { cwdMissing: true as const } : {}) } : x)) : [...list.managers, m] };
}

/** Badge tone → design-token tone. */
export const TONE_KEY: Record<Tone, ToneKey> = { ok: "success", info: "info", warn: "warning", bad: "danger", muted: "neutral" };

/** Project label ("acme/web") and its `~` path for a manager cwd. */
export function projectLabel(cwd: string, home: string | null): { name: string; path: string } {
  const parts = cwd.split("/").filter(Boolean);
  return { name: parts.at(-1) ?? cwd, path: displayOf(cwd, home) };
}

/** Home dir guessed from any cwd under /Users/<u> or /home/<u>; null elsewhere (the path then shows in full). */
export function homeFromCwds(cwds: readonly string[]): string | null {
  for (const c of cwds) {
    const m = /^(\/Users\/[^/]+|\/home\/[^/]+)(?:\/|$)/.exec(c);
    if (m) return m[1]!;
  }
  return null;
}

const SAY = words(
  {
    resume: "Continue in dashboard", resumeHelp: "Moves this session to the host so you can chat from any device. Close it in the terminal first.",
    fork: "Copy to a new manager", forkHelp: "It's still open in a terminal, so we start a new manager with a copy of its conversation. The terminal one keeps running.",
    inTerminal: (id: string | null) => `In terminal${id ? ` (${id})` : ""}`, background: "Background",
  },
  {
    resume: "Lanjutkan di dashboard", resumeHelp: "Memindahkan sesi ini ke host sehingga Anda bisa chat dari perangkat mana pun. Tutup dulu di terminal.",
    fork: "Salin ke manager baru", forkHelp: "Sesi ini masih terbuka di terminal, jadi manager baru dimulai dengan salinan percakapannya. Yang di terminal tetap berjalan.",
    inTerminal: (id) => `Di terminal${id ? ` (${id})` : ""}`, background: "Latar belakang",
  },
);

/** What continuing an outside session does: a resume only when allowed, otherwise a copy. `help` is shown as visible text next to the button. */
export function continueOf(o: Pick<OutsideSession, "continueOptions">): { how: "resume" | "fork"; label: string; help: string } {
  const t = SAY();
  return o.continueOptions[0] === "resume"
    ? { how: "resume", label: t.resume, help: t.resumeHelp }
    : { how: "fork", label: t.fork, help: t.forkHelp };
}

/** Where an outside session runs: held by a process ("In terminal") or only a transcript ("Background"). */
export const outsideWhere = (o: Pick<OutsideSession, "alive" | "agentId">): string =>
  o.alive ? SAY().inTerminal(o.agentId ?? null) : SAY().background;

/** The cap error text the host sends: `manager cap reached (N). Stop or suspend one: <id|none is idle>`. */
export function parseCap(message: string): { max: number; idleId: string | null } | null {
  const m = /manager cap reached \((\d+)\)\. Stop or suspend one: (\S+)/.exec(message);
  return m ? { max: Number(m[1]), idleId: /^[0-9a-f-]{8,}$/i.test(m[2]!) ? m[2]! : null } : null;
}
