import { useState } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { useKeyEffect } from "./key.effect.use.ts";
import { whyOf } from "./managers.client.ts";
import { oneAtATime, setManagerEffort, type EffortLevel } from "./smart.client.ts";
import type { Done } from "./workspace.commands.ts";
import { words } from "../../lang/lang.ts";

// The effort pick of a chat (how hard Claude thinks): the levels in words, the call, and the last pick of a project.

const SAY = words(
  {
    effort: "Effort", choose: "Choose how hard Claude thinks", auto: "Auto", autoHint: "Claude's usual level for this model", autoNow: (name: string) => `Claude's usual level for this model, now: ${name}`,
    low: "Low", lowHint: "Quick answers to simple asks", medium: "Medium", mediumHint: "Everyday work", high: "High", highHint: "Harder work, more thinking",
    xhigh: "Extra high", xhighHint: "Long, difficult tasks", max: "Max", maxHint: "The most thinking: slowest, uses the most tokens",
    nextStart: "Applies when this chat starts again.", failed: (why: string) => `Effort was not changed: ${why}`,
  },
  {
    effort: "Effort", choose: "Pilih seberapa dalam Claude berpikir", auto: "Otomatis", autoHint: "Tingkat biasa Claude untuk model ini", autoNow: (name) => `Tingkat biasa Claude untuk model ini, sekarang: ${name}`,
    low: "Rendah", lowHint: "Jawaban cepat untuk hal sederhana", medium: "Sedang", mediumHint: "Pekerjaan sehari-hari", high: "Tinggi", highHint: "Pekerjaan lebih sulit, berpikir lebih lama",
    xhigh: "Sangat tinggi", xhighHint: "Tugas panjang dan sulit", max: "Maksimal", maxHint: "Berpikir paling dalam: paling lambat, paling banyak token",
    nextStart: "Berlaku saat chat ini dimulai lagi.", failed: (why) => `Effort tidak bisa diubah: ${why}`,
  },
);

const LEVELS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];
const isLevel = (v: string): v is EffortLevel => (LEVELS as readonly string[]).includes(v);

/** A level in words; one this page does not know is written as it is, no level reads "Auto". */
export const effortLabel = (level: string | undefined): string => (!level ? SAY().auto : isLevel(level) ? SAY()[level] : level);

export const effortWords = (): { name: string; choose: string } => ({ name: SAY().effort, choose: SAY().choose });

/** The rows of the menu, Auto (`null`) first. `now`: the level Auto stands for, when known. */
export function effortChoices(now: string | undefined): { value: EffortLevel | null; label: string; hint: string }[] {
  const t = SAY();
  return [
    { value: null, label: t.auto, hint: now ? t.autoNow(effortLabel(now)) : t.autoHint },
    ...LEVELS.map((value) => ({ value, label: t[value], hint: t[`${value}Hint`] })),
  ];
}

type Levels = Pick<ManagerRecord, "effort" | "effortNow">;
/** `shown`: what the pick says until the record does; null = the record itself. */
export interface EffortPick { shown: Levels | null; busy: boolean; error: string | null; note: string | null }
const IDLE: EffortPick = { shown: null, busy: false, error: null, note: null };

/**
 * Sends a pick. `tell`: the buttons' way, where the pick shows at once and the reason or the next-start note is kept here;
 * without it nothing shows before the host answered, and the caller says the outcome. `running`: the chat has a process now.
 */
export function sendEffort(id: string, level: EffortLevel | null, running: boolean, apply: (next: EffortPick) => void, tell = true): Promise<Done> {
  return oneAtATime(`effort:${id}`, async () => {
    apply({ ...IDLE, busy: true, shown: tell ? { effort: level ?? undefined, effortNow: level ?? undefined } : null });
    try {
      const r = await setManagerEffort(id, level);
      const later = r.applied === "next-start";
      apply({ ...IDLE, shown: { effort: r.manager.effort, effortNow: r.manager.effortNow }, note: tell && later && running ? SAY().nextStart : null });
      return later ? { ok: true, say: SAY().nextStart } : { ok: true };
    } catch (e) {
      console.warn(`effort of chat ${id} not set: ${whyOf(e)}`);
      apply({ ...IDLE, error: tell ? SAY().failed(whyOf(e)) : null });
      return { ok: false, why: SAY().failed(whyOf(e)) };
    }
  });
}

/** The effort of one open chat: the record's, with his pick over it while it is on its way. */
export function useEffortPick(m: Pick<ManagerRecord, "id" | "pid" | "effort" | "effortNow">) {
  // The pick is tagged with its chat: an answer that comes after he opened another one is never shown there.
  const [pick, setPick] = useState<EffortPick & { id: string }>({ ...IDLE, id: m.id });
  const amend = (change: Partial<EffortPick>) => setPick((p) => (p.id === m.id ? { ...p, ...change } : p));
  useKeyEffect(() => { amend({ shown: null }); }, [m.id, m.effort, m.effortNow]);
  useKeyEffect(() => { amend({ note: null }); }, [m.id, m.pid]);
  const own = pick.id === m.id ? pick : IDLE;
  const levels: Levels = own.shown ?? m;
  // `busy` is the first state of a pick: only it may take the place of another chat's.
  const set = (level: EffortLevel | null, tell = false) => sendEffort(m.id, level, m.pid !== null, (next) => setPick((p) => (next.busy || p.id === m.id ? { ...next, id: m.id } : p)), tell);
  return {
    // A stopped chat runs no level: what it ran last must not hide his pick for the next start.
    picked: levels.effort, now: m.pid === null ? levels.effort ?? levels.effortNow : levels.effortNow, busy: own.busy, error: own.error, note: own.note, set,
    clearError: () => amend({ error: null }),
  };
}

const lastEffortKey = (rootId: string): string => `cm-workspace-effort:${rootId}`;
/** The remembered effort of a project; undefined when none, unknown or storage is unavailable. */
export function readLastEffort(rootId: string, store?: Pick<Storage, "getItem">): EffortLevel | undefined {
  try { const v = (store ?? localStorage).getItem(lastEffortKey(rootId)); return v && isLevel(v) ? v : undefined; } catch { return undefined; }
}
/** Remembers (or with null forgets) the effort picked in a project; storage failures only lose the memory. */
export function rememberEffort(rootId: string, level: EffortLevel | null, store?: Pick<Storage, "setItem" | "removeItem">): void {
  try { if (level) (store ?? localStorage).setItem(lastEffortKey(rootId), level); else (store ?? localStorage).removeItem(lastEffortKey(rootId)); } catch { /* private mode or quota: the pick just is not remembered */ }
}
