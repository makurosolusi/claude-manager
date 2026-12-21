import { useEffect, useState, type ReactNode } from "react";
import { Bot, Check, ChevronDown, Cpu, ShieldAlert, ShieldCheck, Sparkles } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ManagerModelPicker } from "@/components/manager.model.picker.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { getDivisionChoices } from "@/lib/managers.client.ts";
import { MODES, modeLabel, modelShort, modeShort, riskyMode, type AgentKey } from "@/lib/workspace.model.ts";
import { cn } from "@/lib/cn.ts";
import type { PermissionMode } from "@/lib/workspace.client.ts";

const CHIP = "inline-flex h-8 max-w-40 items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";
const ITEM = "flex min-h-11 w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";

function ChipTrigger({ props, icon: Icon, label, title, className, compact, children }: { props: Record<string, unknown>; icon: typeof Bot; label: string; title?: string; className?: string; /** Icon only on phones, where the row is short of room. */ compact?: boolean; children: ReactNode }) {
  return (
    <button type="button" aria-haspopup="dialog" aria-label={label} title={title ?? label} {...props} className={cn(CHIP, className)}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className={compact ? "truncate max-sm:sr-only" : "truncate"}>{children}</span>
      <ChevronDown aria-hidden className="size-3 shrink-0 opacity-60 max-sm:hidden" />
    </button>
  );
}

const close = (e: { currentTarget: Element }, then: () => void) => {
  (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.();
  then();
};

/** Option row of a radio menu: label, hint and a check on the chosen one. */
function Option({ on, label, hint, onPick, disabled, warn }: { on: boolean; label: string; hint: string; onPick: (e: { currentTarget: Element }) => void; disabled?: boolean; /** Acts without asking: warning colour and icon. */ warn?: boolean }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={on} disabled={disabled} className={ITEM} onClick={onPick}>
      <span className={cn("flex w-full items-center gap-2", warn && "text-tone-warning-fg")}>{warn && <ShieldAlert aria-hidden className="size-4 shrink-0" />}<span className="flex-1">{label}</span>{on && <Check aria-hidden className="size-4" />}</span>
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

/** Who answers: the manager, one of the divisions, or plain Claude (last: only by choice). */
export function AgentChip({ value, cwd, confirm, onPick }: AgentProps) {
  const [divisions, setDivisions] = useState<{ id: string; name: string }[]>([]);
  const [asking, setAsking] = useState<AgentKey | null>(null);
  useEffect(() => {
    let alive = true;
    getDivisionChoices(cwd).then((d) => alive && setDivisions(d.divisions), (e: unknown) => console.warn(`divisions unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, [cwd]);
  const rows: { key: AgentKey; label: string; hint: string }[] = [
    { key: "manager", label: "Manager", hint: "Plans the work and hands it to workers" },
    ...divisions.map((d) => ({ key: `division:${d.id}` as AgentKey, label: d.name, hint: "A team you hired" })),
    { key: "claude", label: "Plain Claude", hint: "One Claude, no team" },
  ];
  // A team not listed yet (still loading) is never shown as plain Claude.
  const current = rows.find((r) => r.key === value)?.label ?? "Team";
  const choose = (key: AgentKey) => (key === value ? undefined : confirm ? setAsking(key) : onPick(key));
  return (
    <>
      <Popover label="Choose who answers" trigger={(p) => <ChipTrigger props={p} icon={Bot} label={`Agent: ${current}`} compact>{current}</ChipTrigger>}>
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

/** A chat whose agent cannot change (Central): the agent's name, no menu, and `reason` on hover and for screen readers. */
export function FixedAgentChip({ label, reason }: { label: string; reason: string }) {
  return (
    <span role="note" aria-label={`Agent: ${label}. ${reason}`} title={reason} className={cn(CHIP, "cursor-default hover:bg-transparent hover:text-muted-foreground")}>
      <Bot aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate max-sm:sr-only">{label}</span>
    </span>
  );
}

/** Which model answers, from the next message on. */
export function ModelChip({ model, busy, onPick }: { model: string | undefined; busy: boolean; onPick: (model: string | null) => void }) {
  const shown = modelShort(model);
  return (
    <Popover label="Choose a model" trigger={(p) => <ChipTrigger props={p} icon={Cpu} label={`Model: ${model ?? "default"}`} compact>{shown}</ChipTrigger>}>
      {model && <p className="px-3 pt-2 pb-1 font-mono text-xs break-all text-muted-foreground">Now: {model}</p>}
      <ManagerModelPicker manager={{ model, mode: "chat" }} busy={busy} itemClass={ITEM} onPick={(m, e) => close(e, () => onPick(m))} />
    </Popover>
  );
}

/** How much Claude may do without asking: every Claude Code mode; the ones that never ask are in the warning colour, and Bypass asks first. */
export function ModeChip({ mode, onPick }: { mode: string | null; onPick: (mode: PermissionMode) => void }) {
  const [asking, setAsking] = useState(false);
  const pick = (m: PermissionMode) => (m === "bypassPermissions" && mode !== m ? setAsking(true) : onPick(m));
  return (
    <>
      <Popover label="Choose how much Claude asks" trigger={(p) => <ChipTrigger props={p} icon={riskyMode(mode) ? ShieldAlert : mode === "plan" ? Sparkles : ShieldCheck} label={`Mode: ${modeLabel(mode)}`} className={riskyMode(mode) ? "text-tone-warning-fg" : undefined}>{modeShort(mode)}</ChipTrigger>}>
        <div role="menu" aria-label="Mode" className="w-80 max-w-full">
          {mode && !MODES.some((m) => m.value === mode) && <Option on label={modeLabel(mode)} hint="Set outside the dashboard" onPick={() => {}} disabled />}
          {MODES.map((m) => <Option key={m.value} on={mode === m.value} label={m.label} hint={m.hint} warn={m.risky} onPick={(e) => close(e, () => pick(m.value))} />)}
        </div>
      </Popover>
      <ConfirmDialog
        open={asking}
        destructive
        title="Bypass permissions?"
        body="Claude will run every command and change any file without asking, and approval cards stop showing. Only do this in a sandbox, container or VM you can throw away. Your Claude Code settings can turn this mode off."
        confirmLabel="Bypass permissions"
        onConfirm={() => { setAsking(false); onPick("bypassPermissions"); }}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
