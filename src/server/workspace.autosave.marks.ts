import { HostDownError } from "../host/host.client.ts";
import { withMarks, type HostCaller } from "./workspace.http.ts";

// Autosave sends many PUTs for one burst of typing. With the `X-CM-Autosave: <editId>` header the burst is one Undo entry:
// `before` is marked on the first save and `after` once AFTER_MS pass without another save. Without it, one mark pair per save.

/** Quiet time after the last autosave before its Changes entry is closed (PLAN decision 7). */
export const AFTER_MS = 15_000;

interface Burst { id: string; tracked: Promise<boolean>; timer: ReturnType<typeof setTimeout> }

async function mark(call: HostCaller, cwd: string, id: string, phase: "before" | "after", label: string): Promise<boolean> {
  try {
    const r = (await call({ verb: "changes.mark", args: { cwd, id, phase, label } })) as { tracked?: boolean } | undefined;
    return r?.tracked === true;
  } catch (err) {
    if (!(err instanceof HostDownError)) console.warn(`workspace: autosave changes.mark ${phase} for ${id} failed: ${(err as Error).message}`);
    return false;
  }
}

export interface AutosaveMarks {
  /** Runs `fn` (the write) inside the marks; `editId` null means a plain save. */
  run<T>(cwd: string, label: string, editId: string | null, fn: () => T | Promise<T>): Promise<{ value: T; tracked: boolean }>;
}

export function createAutosaveMarks(call: HostCaller, afterMs = AFTER_MS): AutosaveMarks {
  const open = new Map<string, Burst>();
  return {
    async run(cwd, label, editId, fn) {
      if (!editId) return withMarks(call, cwd, label, fn);
      const key = `${cwd}\0${editId}`;
      const current = open.get(key);
      if (current) clearTimeout(current.timer);
      const id = current?.id ?? crypto.randomUUID();
      const tracked = current?.tracked ?? mark(call, cwd, id, "before", label);
      const timer = setTimeout(() => { open.delete(key); void mark(call, cwd, id, "after", label); }, afterMs);
      timer.unref?.();
      open.set(key, { id, tracked, timer });
      const before = await tracked;
      return { value: await fn(), tracked: before };
    },
  };
}
