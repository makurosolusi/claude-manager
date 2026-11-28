import { Button } from "@/components/ui/button.tsx";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { parseCap } from "@/lib/managers.list.ts";

/** Inline failure: a cap 409 names the oldest idle manager and offers to suspend it; anything else is plain text. */
export interface Failure { text: string; idleId: string | null; cap: boolean }

export function failureOf(err: unknown): Failure {
  const text = err instanceof ManagersApiError ? err.serverMessage : err instanceof Error ? err.message : String(err);
  const cap = err instanceof ManagersApiError && err.status === 409 ? parseCap(text) : null;
  return { text, idleId: cap?.idleId ?? null, cap: cap !== null };
}

export function FailurePanel({ fail, busy, onSuspend }: { fail: Failure; busy: boolean; onSuspend: (id: string) => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-tone-danger-border bg-tone-danger-bg p-3 text-sm text-tone-danger-fg">
      <p>{fail.text}</p>
      {fail.cap && fail.idleId && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onSuspend(fail.idleId!)} className="min-h-11 sm:min-h-0">
          Suspend the oldest idle one and continue
        </Button>
      )}
    </div>
  );
}
