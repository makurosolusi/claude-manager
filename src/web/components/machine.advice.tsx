// "Worth doing": each suggestion as a smart row with its gain, why, one button and the rest under "⋯".
import { useState, type ReactNode } from "react";
import { AppWindow, Eraser, Images, PowerOff, Trash2, type LucideIcon } from "lucide-react";
import type { UsageRow } from "../../server/machine.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { CardActions, type CardMenuItem } from "@/components/card.actions.tsx";
import { actionLabel } from "@/components/machine.head.tsx";
import { Panel } from "@/components/panel.tsx";
import { SmartRow } from "@/components/smart.row.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { HEAD_SAY } from "@/lib/machine.head.words.ts";
import type { Advice } from "@/lib/machine.judge.ts";
import { SMART_SAY } from "@/lib/machine.smart.words.ts";
import { fmtBytes } from "@/lib/machine.ts";

/** One suggestion's frame; knows nothing of what is suggested. `children` opens under the row. */
export function AdviceRow({ name, gain, why, tone, Icon, main, more, moreLabel, children }: {
  name: string; gain: string; why: string; tone: ToneKey; Icon: LucideIcon; main?: ReactNode; more?: readonly CardMenuItem[]; moreLabel: string; children?: ReactNode;
}) {
  return (
    <li className="min-w-0 py-1">
      <SmartRow name={name} sub={gain} sentence={{ text: why, tone, Icon }} actions={<CardActions main={main} more={more} moreLabel={moreLabel} />} />
      {children}
    </li>
  );
}

const iconOf = (a: Advice): LucideIcon =>
  a.app ? AppWindow : a.id === "leftovers" ? PowerOff : a.id === "tidy" ? Eraser : a.id === "deleted-pictures" ? Images : Trash2;

/** What a tidy-up would move, by part. */
function TidyList({ advice, rows }: { advice: Advice; rows: readonly UsageRow[] }) {
  const names: Partial<Record<string, { name: string }>> = SMART_SAY().part;
  return (
    <ul className="ml-4 flex flex-col border-l pl-3 text-xs">
      {rows.filter((r) => r.cleanup && advice.items?.includes(r.cleanup)).map((r) => (
        <li key={r.id} className="flex justify-between gap-3 py-1">
          <span className="min-w-0 truncate">{names[r.id]?.name ?? r.label}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">{fmtBytes(r.reclaimBytes ?? 0)}</span>
        </li>
      ))}
    </ul>
  );
}

export interface AdviceListProps {
  advice: readonly Advice[]; loading: boolean; readOnly: boolean; busy: boolean; pending: string | null;
  ignored: ReadonlySet<string>; forceQuit: string; rows: readonly UsageRow[];
  onRun: (a: Advice) => void; onShow: (a: Advice) => void; onSeeLeftovers: () => void; onDismiss: (id: string) => void;
}

/** Gone when there is nothing to do. */
export function MachineAdvice({ advice, loading, readOnly, busy, pending, ignored, forceQuit, rows, onRun, onShow, onSeeLeftovers, onDismiss }: AdviceListProps) {
  const [listed, setListed] = useState(false);
  const t = HEAD_SAY();
  if (!advice.length) return loading ? <Panel title={t.worth}><Skeleton label={t.checking} rows={2} className="px-0" /></Panel> : null;
  return (
    <div id="machine-advice" className="@container min-w-0">
      <Panel title={t.worth} count={advice.length}>
        <ul className="flex flex-col divide-y">
          {advice.map((a) => {
            const more: CardMenuItem[] = [];
            if (a.id === "leftovers") more.push({ label: t.seeThem, onClick: onSeeLeftovers });
            if (a.app && !readOnly) more.push({ label: t.showIt, disabled: busy, onClick: () => onShow(a) });
            if (a.id === "tidy") more.push({ label: listed ? t.hideWhat : t.whatGoes, onClick: () => setListed(!listed) });
            more.push({ label: t.notNow, onClick: () => onDismiss(a.id) });
            return (
              <AdviceRow key={a.id} name={a.name} gain={a.gainText} why={a.why} tone={a.tone} Icon={iconOf(a)} more={more} moreLabel={t.moreFor(a.name)}
                main={!readOnly && <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => onRun(a)} className={TAP}>{pending === a.id ? t.working : actionLabel(a, ignored, forceQuit)}</Button>}>
                {a.id === "tidy" && listed && <TidyList advice={a} rows={rows} />}
              </AdviceRow>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
