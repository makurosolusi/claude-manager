import { useEffect, useState, type ReactNode } from "react";
import { Bot, Check, ChevronDown, Cpu, ShieldCheck, Sparkles } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ManagerModelPicker } from "@/components/manager.model.picker.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { modelLabel } from "@/lib/budget.model.ts";
import { getDivisionChoices } from "@/lib/managers.client.ts";
import { MODES, modeLabel, type AgentKey } from "@/lib/workspace.model.ts";
import type { PermissionMode } from "@/lib/workspace.client.ts";

const CHIP = "inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";
const ITEM = "flex min-h-11 w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";

function ChipTrigger({ props, icon: Icon, label, children }: { props: Record<string, unknown>; icon: typeof Bot; label: string; children: ReactNode }) {
  return (
    <button type="button" aria-haspopup="dialog" aria-label={label} {...props} className={CHIP}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
      <ChevronDown aria-hidden className="size-3 shrink-0" />
    </button>
  );
}

const close = (e: { currentTarget: Element }, then: () => void) => {
  (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.();
  then();
};

/** Option row of a radio menu: label, hint and a check on the chosen one. */
function Option({ on, label, hint, onPick, disabled }: { on: boolean; label: string; hint: string; onPick: (e: { currentTarget: Element }) => void; disabled?: boolean }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={on} disabled={disabled} className={ITEM} onClick={onPick}>
      <span className="flex w-full items-center gap-2"><span className="flex-1">{label}</span>{on && <Check aria-hidden className="size-4" />}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </button>
  );
}

interface AgentProps {
  value: AgentKey;
  cwd: string | undefined;
  /** The chat already has messages: switching starts a new chat, so it asks first. */
  confirm: boolean;
  onPick: (key: AgentKey) => void;
}

/** Who answers: Claude, the manager, or one of the divisions. */
export function AgentChip({ value, cwd, confirm, onPick }: AgentProps) {
  const [divisions, setDivisions] = useState<{ id: string; name: string }[]>([]);
  const [asking, setAsking] = useState<AgentKey | null>(null);
  useEffect(() => {
    let alive = true;
    getDivisionChoices(cwd).then((d) => alive && setDivisions(d.divisions), (e: unknown) => console.warn(`divisions unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, [cwd]);
  const rows: { key: AgentKey; label: string; hint: string }[] = [
    { key: "claude", label: "Claude", hint: "Chat and work on your files" },
    { key: "manager", label: "Manager", hint: "Plans the work and hands it to workers" },
    ...divisions.map((d) => ({ key: `division:${d.id}` as AgentKey, label: d.name, hint: "A team you hired" })),
  ];
  const current = rows.find((r) => r.key === value)?.label ?? "Claude";
  const choose = (key: AgentKey) => (key === value ? undefined : confirm ? setAsking(key) : onPick(key));
  return (
    <>
      <Popover label="Choose who answers" trigger={(p) => <ChipTrigger props={p} icon={Bot} label={`Agent: ${current}`}>{current}</ChipTrigger>}>
        <div role="menu" aria-label="Agent">
          {rows.map((r) => <Option key={r.key} on={r.key === value} label={r.label} hint={r.hint} onPick={(e) => close(e, () => choose(r.key))} />)}
        </div>
      </Popover>
      <ConfirmDialog
        open={asking !== null}
        title={`Start a new chat with ${rows.find((r) => r.key === asking)?.label ?? "this agent"}?`}
        body="This chat stays in Recents. The new chat starts empty."
        confirmLabel="Start new chat"
        onConfirm={() => { const k = asking; setAsking(null); if (k) onPick(k); }}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}

/** Which model answers, from the next message on. */
export function ModelChip({ model, busy, onPick }: { model: string | undefined; busy: boolean; onPick: (model: string | null) => void }) {
  const shown = model ? modelLabel(model) : "Default model";
  return (
    <Popover label="Choose a model" trigger={(p) => <ChipTrigger props={p} icon={Cpu} label={`Model: ${shown}`}>{shown}</ChipTrigger>}>
      <ManagerModelPicker manager={{ model, mode: "chat" }} busy={busy} itemClass={ITEM} onPick={(m, e) => close(e, () => onPick(m))} />
    </Popover>
  );
}

/** How much Claude may do without asking. */
export function ModeChip({ mode, onPick }: { mode: string | null; onPick: (mode: PermissionMode) => void }) {
  return (
    <Popover label="Choose how much Claude asks" trigger={(p) => <ChipTrigger props={p} icon={mode === "plan" ? Sparkles : ShieldCheck} label={`Mode: ${modeLabel(mode)}`}>{modeLabel(mode)}</ChipTrigger>}>
      <div role="menu" aria-label="Mode">
        {mode && !MODES.some((m) => m.value === mode) && <Option on label={modeLabel(mode)} hint="Switch to one of these to have Claude ask again" onPick={() => {}} disabled />}
        {MODES.map((m) => <Option key={m.value} on={mode === m.value} label={m.label} hint={m.hint} onPick={(e) => close(e, () => onPick(m.value))} />)}
      </div>
    </Popover>
  );
}
