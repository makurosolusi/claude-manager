import { FAILURE_SAY } from "@/components/managers.more.words.ts";
import { Button } from "@/components/ui/button.tsx";
import { ManagersApiError, whyOf } from "@/lib/managers.client.ts";
import { parseCap } from "@/lib/managers.list.ts";
import { MANAGER_EXISTS, type ExistingManager } from "../../managers/manager.live.ts";

/** Inline failure: a cap 409 names the oldest idle manager and offers to suspend it; a "use Fork" 409 offers Copy to a new manager; anything else is plain text. */
export interface Failure { text: string; idleId: string | null; cap: boolean; fork: boolean; /** A start refused because the project has this live manager. */ existing?: ExistingManager }

export function failureOf(err: unknown): Failure {
  const text = err instanceof ManagersApiError ? err.serverMessage : err instanceof Error ? err.message : String(err);
  const conflict = err instanceof ManagersApiError && err.status === 409;
  const cap = conflict ? parseCap(text) : null;
  const existing = conflict && err.code === MANAGER_EXISTS ? err.existing : undefined;
  return { text: whyOf(err), idleId: cap?.idleId ?? null, cap: cap !== null, fork: conflict && /use fork/i.test(text), ...(existing ? { existing } : {}) };
}

export function FailurePanel({ fail, busy, onSuspend, onFork }: { fail: Failure; busy: boolean; onSuspend: (id: string) => void; onFork?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-tone-danger-border bg-tone-danger-bg p-3 text-sm text-tone-danger-fg">
      <p>{fail.text}</p>
      {fail.cap && fail.idleId && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onSuspend(fail.idleId!)} className="min-h-11 sm:min-h-0">
          {FAILURE_SAY().suspend}
        </Button>
      )}
      {fail.fork && onFork && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onFork} className="min-h-11 sm:min-h-0">
          {FAILURE_SAY().copy}
        </Button>
      )}
    </div>
  );
}
