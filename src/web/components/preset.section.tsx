import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Panel } from "@/components/panel.tsx";
import { PresetCards } from "@/components/preset.cards.tsx";
import { PresetEditor } from "@/components/preset.editor.tsx";
import { Button } from "@/components/ui/button.tsx";
import { create, duplicate, edit, pick, type PresetChange, type PresetDraft, remove } from "@/lib/presets.use.ts";
import { NAME_MAX,nameProblem, SKIP_RISK } from "../../policy/preset.builtin.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import type { PresetsResponse, PresetView } from "../../server/presets.types.ts";

type Editing = { kind: "create" | "duplicate" | "edit"; id?: string; draft: PresetDraft };

/** A free name made from `base`: "Plan copy", "Plan copy 2". */
export function freeName(base: string, taken: readonly string[]): string {
  for (let i = 1; ; i++) {
    const end = i === 1 ? "" : ` ${i}`;
    const name = `${base.slice(0, NAME_MAX - end.length).trim()}${end}`;
    if (!nameProblem(name, taken)) return name;
  }
}

interface Props { data: PresetsResponse; policy: PolicyResponse; writable: boolean; busy: boolean; error: string | null; onChange: (c: PresetChange) => Promise<boolean> }

/** "How Claude works": pick a preset, or make your own. Applied at once, with Undo. */
export function PresetSection({ data, policy, writable, busy, error, onChange }: Props) {
  const [risk, setRisk] = useState<PresetView | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const custom = data.presets.filter((p) => !p.ready);
  const names = custom.map((p) => p.name);
  const draftOf = (p: PresetView, name: string): PresetDraft => ({ name, mode: p.mode, protect: p.protect, overrides: p.overrides, notes: p.notes ?? "" });
  const choose = (p: PresetView) => {
    if (p.mode === "bypassPermissions" && data.current.mode !== "bypassPermissions") setRisk(p);
    else void onChange(pick(p.id, p.name, false));
  };
  const save = async (draft: PresetDraft, confirm: boolean) => {
    if (!editing) return;
    const change = editing.kind === "create" ? create(draft, confirm) : editing.kind === "duplicate" ? duplicate(editing.id!, draft) : edit(editing.id!, draft, confirm);
    if (await onChange(change)) setEditing(null);
  };
  const { current } = data;
  const can = writable && data.can_apply;
  return (
    <Panel title="How Claude works">
      <p className="text-sm text-muted-foreground">Pick one; it applies to sessions you start from now on, in all projects. Running sessions keep theirs: change one with Shift+Tab. A flag on the command line always wins.</p>
      {!data.active && <p className="text-sm"><strong className="font-medium">Your settings</strong> are in effect (mode: {current.label}). They stay until you pick a preset.</p>}
      {data.notes.map((n) => <p key={n} className="text-sm text-tone-warning-fg">{n}</p>)}
      <PresetCards presets={data.presets} active={data.active} writable={writable} canApply={data.can_apply} busy={busy} onPick={choose}
        onEdit={(p) => setEditing({ kind: "edit", id: p.id, draft: draftOf(p, p.name) })}
        onDuplicate={(p) => setEditing({ kind: "duplicate", id: p.id, draft: draftOf(p, freeName(`${p.name} copy`, names)) })}
        onDelete={(p) => void onChange(remove(p.id, p.name, p.id === data.active))} />
      {writable && data.why && <p className="text-xs text-muted-foreground">{data.why}</p>}
      {data.projects.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">Some projects set their own mode</p>
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">{data.projects.map((p) => <li key={p.path} className="break-words">{p.name} (<code className="font-mono break-all">{p.path}</code>): {p.effect}</li>)}</ul>
        </div>
      )}
      {can && (
        <div className="flex justify-end">
          <Button className="max-sm:min-h-11" disabled={busy} onClick={() => setEditing({ kind: "create", draft: { name: "", mode: current.mode ?? "auto", protect: current.protect, overrides: current.overrides, notes: "" } })}>Create your own preset</Button>
        </div>
      )}
      <ConfirmDialog open={!!risk} title="Skip permissions?" body={`${SKIP_RISK} Use it only in a container or VM. Claude Code shows its own warning once.`} confirmLabel="Skip permissions" destructive busy={busy}
        onConfirm={() => { if (risk) void onChange(pick(risk.id, risk.name, true)); setRisk(null); }} onCancel={() => setRisk(null)} />
      {editing && (
        <PresetEditor title={editing.kind === "edit" ? "Edit preset" : editing.kind === "create" ? "Create your own preset" : "Duplicate preset"}
          saveLabel={editing.kind === "edit" ? "Save preset" : editing.kind === "create" ? "Create and use preset" : "Create preset"}
          start={editing.draft} others={editing.kind === "edit" ? custom.filter((p) => p.id !== editing.id).map((p) => p.name) : names} blocked={data.blocked} policy={policy} busy={busy} error={error}
          activates={(editing.kind === "create" || (editing.kind === "edit" && editing.id === data.active)) && current.mode !== "bypassPermissions"} onSave={(d, c) => void save(d, c)} onCancel={() => setEditing(null)} />
      )}
    </Panel>
  );
}
