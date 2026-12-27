import { useState } from "react";
import { Sparkles } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Panel } from "@/components/panel.tsx";
import { PresetCards } from "@/components/preset.cards.tsx";
import { PresetEditor } from "@/components/preset.editor.tsx";
import { Button } from "@/components/ui/button.tsx";
import { create, duplicate, edit, pick, type PresetChange, type PresetDraft, remove } from "@/lib/presets.use.ts";
import { PolicySetup } from "@/components/policy.setup.tsx";
import { currentMode, meaningText, noteText, skipRisk, whyNot } from "@/lib/presets.text.ts";
import { MODE_TEXT, NAME_MAX, nameProblem } from "../../policy/preset.builtin.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import type { PresetsResponse, PresetView } from "../../server/presets.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "How Claude works",
    intro: "Pick one; it applies to sessions you start from now on, in all projects. Running sessions keep theirs: change one with Shift+Tab. A flag on the command line always wins.",
    yours: "Your settings", inEffect: (mode: string) => `are in effect (mode: ${mode}). They stay until you pick a preset.`,
    projects: "Some projects set their own mode", create: "Create your own preset", duplicateTitle: "Duplicate preset", editTitle: "Edit preset",
    save: "Save preset", createUse: "Create and use preset", createOnly: "Create preset",
    riskTitle: (mode: string) => `${mode}?`, riskBody: (risk: string) => `${risk} Use it only in a container or VM. Claude Code shows its own warning once.`,
    /** A duplicate's name is saved, so it is the same in both languages. */
    copyName: (name: string) => `${name} copy`,
  },
  {
    title: "Cara Claude bekerja",
    intro: "Pilih satu; berlaku untuk sesi yang Anda mulai dari sekarang, di semua proyek. Sesi yang sedang berjalan tetap dengan pilihannya: ubah dengan Shift+Tab. Flag di baris perintah selalu menang.",
    yours: "Pengaturan Anda", inEffect: (mode) => `sedang berlaku (mode: ${mode}). Tetap begitu sampai Anda memilih preset.`,
    projects: "Beberapa proyek menentukan modenya sendiri", create: "Buat preset sendiri", duplicateTitle: "Gandakan preset", editTitle: "Ubah preset",
    save: "Simpan preset", createUse: "Buat dan pakai preset", createOnly: "Buat preset",
    riskTitle: (mode) => `${mode}?`, riskBody: (risk) => `${risk} Pakai hanya di dalam container atau VM. Claude Code menampilkan peringatannya sendiri satu kali.`,
    copyName: (name) => `${name} copy`,
  },
);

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
  const draftOf = (p: PresetView, name: string): PresetDraft => ({ name, mode: p.mode, overrides: p.overrides, notes: p.notes ?? "" });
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
  const t = SAY();
  const skipLabel = MODE_TEXT.bypassPermissions.label;
  const blocked = Object.fromEntries(Object.entries(data.blocked).map(([mode, why]) => [mode, noteText(why)]));
  const active = data.presets.find((p) => p.id === data.active);
  const reason = writable ? whyNot(data.why, policy) : null;
  return (
    <Panel icon={Sparkles} title={t.title}>
      {active ? (
        <p className="text-sm"><strong className="font-medium">{active.name}.</strong> {meaningText(active.mode, active.overrides)}</p>
      ) : (
        <p className="text-sm"><strong className="font-medium">{t.yours}</strong> {t.inEffect(currentMode(current))}{current.mode && ` ${meaningText(current.mode, current.overrides)}`}</p>
      )}
      {data.notes.map((n) => <p key={n} className="text-sm text-tone-warning-fg">{noteText(n)}</p>)}
      <PresetCards presets={data.presets} active={data.active} writable={writable} canApply={data.can_apply} busy={busy} onPick={choose}
        onEdit={(p) => setEditing({ kind: "edit", id: p.id, draft: draftOf(p, p.name) })}
        onDuplicate={(p) => setEditing({ kind: "duplicate", id: p.id, draft: draftOf(p, freeName(t.copyName(p.name), names)) })}
        onDelete={(p) => void onChange(remove(p.id, p.name, p.id === data.active))} />
      <p className="text-xs text-muted-foreground">{t.intro}</p>
      {reason && (reason.setUp ? <PolicySetup reason={reason.text} /> : <p className="text-xs text-muted-foreground">{reason.text}</p>)}
      {data.projects.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">{t.projects}</p>
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">{data.projects.map((p) => <li key={p.path} className="break-words">{p.name} (<code className="font-mono break-all">{p.path}</code>): {noteText(p.effect)}</li>)}</ul>
        </div>
      )}
      {can && (
        <div className="flex justify-end">
          <Button className="max-sm:min-h-11" disabled={busy} onClick={() => setEditing({ kind: "create", draft: { name: "", mode: current.mode ?? "auto", overrides: current.overrides, notes: "" } })}>{t.create}</Button>
        </div>
      )}
      <ConfirmDialog open={!!risk} title={t.riskTitle(skipLabel)} body={t.riskBody(skipRisk())} confirmLabel={skipLabel} destructive busy={busy}
        onConfirm={() => { if (risk) void onChange(pick(risk.id, risk.name, true)); setRisk(null); }} onCancel={() => setRisk(null)} />
      {editing && (
        <PresetEditor title={editing.kind === "edit" ? t.editTitle : editing.kind === "create" ? t.create : t.duplicateTitle}
          saveLabel={editing.kind === "edit" ? t.save : editing.kind === "create" ? t.createUse : t.createOnly}
          start={editing.draft} others={editing.kind === "edit" ? custom.filter((p) => p.id !== editing.id).map((p) => p.name) : names} blocked={blocked} policy={policy} busy={busy} error={error}
          activates={(editing.kind === "create" || (editing.kind === "edit" && editing.id === data.active)) && current.mode !== "bypassPermissions"} onSave={(d, c) => void save(d, c)} onCancel={() => setEditing(null)} />
      )}
    </Panel>
  );
}
