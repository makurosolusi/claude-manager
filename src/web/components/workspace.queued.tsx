import { useState } from "react";
import type { QueuedTurn } from "../../host/host.verbs.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { whyOf } from "@/lib/managers.client.ts";
import { changeQueued } from "@/lib/workspace.client.ts";

/** Messages the host holds while the manager works: each can be edited or cancelled until the manager reads it. */
export function QueuedMessages({ managerId, items, name, readOnly }: { managerId: string; items: QueuedTurn[]; name: string; readOnly: boolean }) {
  const [editing, setEditing] = useState<{ uuid: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (items.length === 0) return null;
  const run = (uuid: string, text: string | null) => {
    setError(null);
    changeQueued(managerId, uuid, text).then(() => setEditing(null), (e: unknown) => { setEditing(null); setError(whyOf(e)); });
  };
  return (
    <ul aria-label="Queued messages" className="flex flex-col gap-1.5">
      {items.map((q) => (
        <li key={q.uuid} className="flex flex-col gap-1 rounded-xl border border-dashed bg-muted/40 px-3 py-2 text-sm">
          {editing?.uuid === q.uuid ? (
            <>
              <textarea aria-label="Edit queued message" autoFocus rows={2} value={editing.text} onChange={(e) => setEditing({ uuid: q.uuid, text: e.target.value })} className="w-full resize-none rounded-md border bg-background px-2 py-1.5 text-base sm:text-sm" />
              <div className="flex gap-1.5">
                <Button size="sm" disabled={!editing.text.trim()} onClick={() => run(q.uuid, editing.text)}>Save</Button>
                <Button size="sm" variant="outline" onClick={() => setEditing(null)}>Discard</Button>
              </div>
            </>
          ) : (
            <>
              <p className="whitespace-pre-wrap break-words">{q.text}</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-xs text-muted-foreground">Queued — {name} will read it as soon as it can</span>
                {!readOnly && (
                  <span className="ml-auto flex gap-1">
                    <Button size="xs" variant="ghost" onClick={() => setEditing({ uuid: q.uuid, text: q.text })}>Edit</Button>
                    <Button size="xs" variant="ghost" onClick={() => run(q.uuid, null)}>Cancel</Button>
                  </span>
                )}
              </div>
            </>
          )}
        </li>
      ))}
      {error && <li role="alert" className="text-xs text-tone-danger-fg">{error}</li>}
    </ul>
  );
}
