import { useState } from "react";
import { ShieldAlert, ShieldCheck, ShieldQuestionMark } from "lucide-react";
import { CellWriteFeedback } from "@/components/policy.cell.notice.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useCellWrite } from "@/lib/policy.cell.write.ts";
import { dismissSuggestion, riskLabel, suggestionAction, suggestionWords, SUGGESTIONS_PATH } from "@/lib/policy.suggest.client.ts";
import type { Suggestion } from "../../policy/policy.suggest.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";

const BTN = "min-h-11 sm:min-h-0";
const RISK_TONE = { low: { tone: "neutral", icon: ShieldCheck }, medium: { tone: "warning", icon: ShieldQuestionMark }, high: { tone: "danger", icon: ShieldAlert } } as const;
export const SUGGESTIONS_TITLE = "Agents keep getting stopped here";

interface ListProps {
  items: Suggestion[];
  /** Hides the buttons (read-only dashboard). */
  readOnly: boolean;
  busy: boolean;
  canApply: boolean;
  onApply: (s: Suggestion) => void;
  onDismiss: (s: Suggestion) => void;
}

/** One row per suggestion: the sentence, a risk badge, the verb button and Dismiss (no buttons when read-only). */
export function SuggestionList({ items, readOnly, busy, canApply, onApply, onDismiss }: ListProps) {
  return (
    <ul className="flex flex-col divide-y">
      {items.map((s) => {
        const w = suggestionWords(s);
        return (
          <li key={`${s.row}.${s.cap}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 break-words">{w.before}<strong>{w.doing}</strong>{w.after}</span>
              <ToneBadge {...RISK_TONE[s.risk]}>{riskLabel(s.risk)}</ToneBadge>
            </span>
            {!readOnly && (
              <span className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onDismiss(s)}>Dismiss</Button>
                <Button size="sm" className={BTN} disabled={busy || !canApply} onClick={() => onApply(s)}>{suggestionAction(s)}</Button>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface Props { policy: PolicyResponse; readOnly: boolean; tick: number; onChanged: () => void; onFailure: (e: unknown) => void }

/** Policy page card: cells the agents keep hitting, each one step looser. Shows nothing when there are none. */
export function PolicySuggestions({ policy, readOnly, tick, onChanged, onFailure }: Props) {
  const [reload, setReload] = useState(0);
  const { data } = useApi<{ items: Suggestion[] }>(SUGGESTIONS_PATH, {}, tick + reload);
  const w = useCellWrite(policy.etag, onChanged, onFailure);
  const [dismissed, setDismissed] = useState<{ s: Suggestion; undone: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const dismiss = async (s: Suggestion, on: boolean) => {
    setBusy(true);
    try {
      await dismissSuggestion(s, on);
      setDismissed({ s, undone: !on });
      setReload((n) => n + 1);
    } catch (e) { onFailure(e); } finally { setBusy(false); }
  };
  if (!data?.items.length && !dismissed && !w.saved) return null;
  return (
    <Panel title={SUGGESTIONS_TITLE}>
      <CellWriteFeedback w={w} />
      {dismissed && (
        <NoticeBar tone="success" onClose={() => setDismissed(null)}>
          <span className="inline-flex flex-wrap items-center gap-2">
            {dismissed.undone ? "Back in the list." : "Dismissed for a week."}
            {!dismissed.undone && <Button size="xs" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => dismiss(dismissed.s, false)}>Undo</Button>}
          </span>
        </NoticeBar>
      )}
      {data?.items.length ? (
        <SuggestionList items={data.items} readOnly={readOnly} busy={busy || w.busy} canApply={policy.can_apply}
          onApply={(s) => w.change({ row: s.row, cap: s.cap, from: s.from, to: s.to })} onDismiss={(s) => dismiss(s, true)} />
      ) : <p className="text-sm text-muted-foreground">Nothing else is stopping your agents this week.</p>}
    </Panel>
  );
}
