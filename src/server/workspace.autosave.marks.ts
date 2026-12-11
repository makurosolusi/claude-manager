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

/** Edit ids are minted by the page (a UUID); anything else is ignored and the save gets a plain mark pair. */
export const EDIT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface AutosaveMarks {
  /** Closes every open burst now (dashboard exit), so no Changes entry stays open. */
  flush(): Promise<void>;
  /** Runs `fn` (the write) inside the marks; `editId` null means a plain save. */
  run<T>(cwd: string, label: string, editId: string | null, fn: () => T | Promise<T>): Promise<{ value: T; tracked: boolean }>;
}

export function createAutosaveMarks(call: HostCaller, afterMs = AFTER_MS): AutosaveMarks {
  const open = new Map<string, Burst & { cwd: string; label: string }>();
  return {
    async flush() {
      const bursts = [...open.values()];
      open.clear();
      for (const b of bursts) clearTimeout(b.timer);
      await Promise.all(bursts.map((b) => mark(call, b.cwd, b.id, "after", b.label)));
    },
    async run(cwd, label, editId, fn) {
      if (!editId || !EDIT_ID.test(editId)) return withMarks(call, cwd, label, fn);
      const key = `${cwd}\0${editId}`;
      const current = open.get(key);
      if (current) clearTimeout(current.timer);
      const id = current?.id ?? crypto.randomUUID();
      const tracked = current?.tracked ?? mark(call, cwd, id, "before", label);
      const timer = setTimeout(() => { open.delete(key); void mark(call, cwd, id, "after", label); }, afterMs);
      timer.unref?.();
      open.set(key, { id, tracked, timer, cwd, label });
      const before = await tracked;
      return { value: await fn(), tracked: before };
    },
  };
}
