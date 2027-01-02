// The real use of all cores together, from the difference of two os.cpus() readings. The load average is no share: it counts jobs that wait.
import { cpus } from "node:os";

/** Ticks of all cores together since boot. */
export interface Ticks { busy: number; total: number }

/** A reading younger than this is too short a span: the last answer again. */
const FRESH_MS = 1_000;
/** A reading older than this would average over a past that says nothing about now. */
const SPAN_MS = 90_000;
/** The span measured when there is no reading to start from. */
const SETTLE_MS = 300;

const readTicks = (): Ticks => cpus().reduce((sum, { times: t }) => {
  const busy = t.user + t.nice + t.sys + t.irq;
  return { busy: sum.busy + busy, total: sum.total + busy + t.idle };
}, { busy: 0, total: 0 });

/** Null when the ticks did not move or went back (after sleep). */
function shareOf(from: Ticks, to: Ticks): number | null {
  const busy = to.busy - from.busy;
  const total = to.total - from.total;
  return total > 0 && busy >= 0 ? Math.min(100, Math.round((busy / total) * 100)) : null;
}

export interface CpuDeps { read?: () => Ticks; now?: () => number; wait?: (ms: number) => Promise<unknown> }

/** A reader of the processor's share, 0-100; callers that arrive while it measures get the same number. */
export function makeCpuShare({ read = readTicks, now = Date.now, wait = Bun.sleep }: CpuDeps = {}): () => Promise<number | null> {
  let last: { at: number; ticks: Ticks; pct: number | null } | null = null;
  let running: Promise<number | null> | null = null;
  const measure = async () => {
    const age = last ? now() - last.at : -1;
    if (last && age >= 0 && age < FRESH_MS) return last.pct;
    let from = last && age >= 0 && age <= SPAN_MS ? last.ticks : null;
    if (!from) {
      from = read();
      await wait(SETTLE_MS);
    }
    const ticks = read();
    const pct = shareOf(from, ticks);
    last = { at: now(), ticks, pct };
    return pct;
  };
  return () => (running ??= measure().finally(() => { running = null; }));
}

export const cpuShare = makeCpuShare();

/** The share over one short span, for a process that cannot await (the hook); it blocks for `SETTLE_MS`. */
export function cpuShareSync({ read = readTicks, wait = Bun.sleepSync }: { read?: () => Ticks; wait?: (ms: number) => void } = {}): number | null {
  const from = read();
  wait(SETTLE_MS);
  return shareOf(from, read());
}
