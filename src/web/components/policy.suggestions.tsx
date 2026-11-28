import { useState } from "react";
import { Panel } from "@/components/panel.tsx";
import { PolicyDiff } from "@/components/policy.diff.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { applySuggestion, fileSuggestion, suggestionLine, SUGGESTIONS_PATH } from "@/lib/policy.suggest.client.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import type { Suggestion } from "../../policy/policy.suggest.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";

const BTN = "min-h-11 sm:min-h-0";

interface ListProps {
  items: Suggestion[];
  /** Hides the buttons (read-only dashboard). */
  readOnly: boolean;
  busy: boolean;
  canApply: boolean;
  onApply: (s: Suggestion) => void;
  onFile: (s: Suggestion) => void;
}

/** The suggestion rows: one line each, with Apply and File request unless read-only. */
export function SuggestionList({ items, readOnly, busy, canApply, onApply, onFile }: ListProps) {
  return (
    <ul className="flex flex-col divide-y">
      {items.map((s) => (
        <li key={`${s.row}.${s.cap}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="min-w-0 font-mono text-sm break-all">{suggestionLine(s)}</span>
          {!readOnly && (
            <span className="flex gap-2">
              <Button size="sm" className={BTN} disabled={busy || !canApply} onClick={() => onApply(s)}>Apply</Button>
              <Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onFile(s)}>File request</Button>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

interface Props { policy: PolicyResponse; readOnly: boolean; tick: number; onDone: (text: string) => void; onFailure: (e: unknown) => void }

/** Policy page card: cells the agents keep hitting, each as one smallest-step change. Shows nothing when there are none. */
export function PolicySuggestions({ policy, readOnly, tick, onDone, onFailure }: Props) {
  const { data } = useApi<{ items: Suggestion[] }>(SUGGESTIONS_PATH, {}, tick);
  const [review, setReview] = useState<Suggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      setReview(null);
      onDone(done);
    } catch (e) {
      onFailure(e);
    } finally {
      setBusy(false);
    }
  };
  if (!data?.items.length) return null;
  const cell = (s: Suggestion) => `${s.row}.${s.cap}`;
  return (
    <>
      <Panel title="Suggestions">
        <p className="text-xs text-muted-foreground">Cells your agents were stopped on most this week, each one step looser.</p>
        <SuggestionList items={data.items} readOnly={readOnly} busy={busy} canApply={policy.can_apply} onApply={setReview}
          onFile={(s) => run(async () => { await fileSuggestion(s); refreshInbox(); }, `Filed ${cell(s)} → ${s.to} in Needs you.`)} />
      </Panel>
      {review && !readOnly && (
        <>
          <p className="font-mono text-sm">{review.row}.{review.cap}: {review.from} → <strong>{review.to}</strong></p>
          <PolicyDiff preview={{ changes: [], settings_path: policy.settings_path ?? "", rows: [], etag: policy.etag }} title="Apply" busy={busy}
            onApply={() => run(() => applySuggestion(review, policy.etag), `Applied ${cell(review)} → ${review.to}.`)} onCancel={() => setReview(null)} />
        </>
      )}
    </>
  );
}
