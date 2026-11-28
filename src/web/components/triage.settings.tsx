import { useId, useState, type FormEvent } from "react";
import { TRIAGE_CAP_RANGE, type TriageMode } from "../../config/config.smart.ts";
import { FIELD_ROW, Panel, SELECT } from "@/components/budget.panel.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { clampTriageCap, triageGate, triageTodayText } from "@/lib/budget.model.ts";
import { AUTO_PATCH, type SmartPatch, type TriageStats } from "@/lib/smart.client.ts";

const MODES: { value: TriageMode; label: string; text: string }[] = [
  { value: "off", label: "Off", text: "No triage calls. Every approval waits for you." },
  { value: "shadow", label: "Shadow", text: "Triage reads each approval and notes a verdict on the card. You still answer every one." },
  { value: "auto", label: "Auto", text: "Triage allows routine, eligible approvals itself. Owner-only actions, secrets, questions and plans always come to you." },
];

interface Props {
  mode: TriageMode;
  /** Model calls per local day; past it every approval waits for you. */
  dailyCap: number;
  /** undefined while loading. */
  stats: TriageStats | undefined;
  readOnly: boolean;
  busy: boolean;
  onSave: (patch: SmartPatch) => Promise<boolean>;
}

/** Triage mode and daily cap. Auto is offered only once the shadow verdicts agreed with you often enough, and it needs a confirm. */
export function TriageSettings({ mode, dailyCap, stats, readOnly, busy, onSave }: Props) {
  const id = useId();
  const [confirm, setConfirm] = useState(false);
  const [cap, setCap] = useState(String(dailyCap));
  const gate = triageGate(stats);
  const today = triageTodayText(stats);
  const cur = MODES.find((m) => m.value === mode) ?? MODES[1]!;
  const saveCap = (e: FormEvent) => {
    e.preventDefault();
    const n = clampTriageCap(cap) ?? dailyCap;
    setCap(String(n)); // show the clamped value the save sends
    if (n !== dailyCap) void onSave({ triage: { dailyCap: n } });
  };
  return (
    <Panel title="Approval triage" hint="Triage never changes the policy floor and never switches itself to Auto.">
      <label className={FIELD_ROW}>
        <span className="w-28 shrink-0">Triage mode</span>
        <select
          value={mode}
          disabled={readOnly || busy}
          aria-describedby={`${id}-t ${id}-g`}
          className={SELECT}
          onChange={(e) => (e.target.value === "auto" ? setConfirm(true) : void onSave({ triage: { mode: e.target.value as TriageMode } }))}
        >
          {MODES.map((m) => <option key={m.value} value={m.value} disabled={m.value === "auto" && !gate.eligible && mode !== "auto"}>{m.label}</option>)}
        </select>
      </label>
      <p id={`${id}-t`} className="text-xs text-muted-foreground">{cur.text}</p>
      <p id={`${id}-g`} data-eligible={gate.eligible} className="text-xs text-muted-foreground tabular-nums">{gate.text}</p>
      {today && <p data-triage-today className="text-xs text-muted-foreground tabular-nums">{today}</p>}
      <form onSubmit={saveCap} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">
          Daily cap (calls)
          <Input
            type="number" inputMode="numeric" min={TRIAGE_CAP_RANGE[0]} max={TRIAGE_CAP_RANGE[1]} step={1}
            value={cap} disabled={readOnly || busy} aria-describedby={`${id}-c`} className="max-sm:h-11 w-28 tabular-nums"
            onChange={(e) => setCap(e.target.value)}
          />
        </label>
        {!readOnly && <Button type="submit" variant="outline" disabled={busy} className="max-sm:min-h-11">Save cap</Button>}
        <p id={`${id}-c`} className="w-full text-xs text-muted-foreground">{`${TRIAGE_CAP_RANGE[0]}–${TRIAGE_CAP_RANGE[1]} model calls a day; past it every approval waits for you.`}</p>
      </form>
      <ConfirmDialog
        open={confirm}
        title="Let triage answer approvals?"
        body="Triage will allow approvals it judges routine and safe, without asking you. You can switch back to Shadow or Off at any time."
        confirmLabel="Enable Auto"
        busy={busy}
        onConfirm={() => void onSave(AUTO_PATCH).finally(() => setConfirm(false))}
        onCancel={() => setConfirm(false)}
      />
    </Panel>
  );
}
