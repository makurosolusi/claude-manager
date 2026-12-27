import { useEffect, useId, useRef, useState } from "react";
import { ProtectionCells } from "@/components/protection.cells.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select } from "@/components/ui/select.tsx";
import type { PresetDraft } from "@/lib/presets.use.ts";
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { PermissionMode, PolicyMatrix, PolicyRow } from "../../policy/policy.types.ts";
import { MODE_TEXT, MODES, NAME_MAX, NOTES_MAX } from "../../policy/preset.builtin.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { nameProblemText, previewText, skipRisk } from "@/lib/presets.text.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    name: "Name", mode: "Claude Code mode", understand: "I understand:", tick: "Tick the box to save with this mode.", notes: "Notes (optional)",
    byHand: "Set by hand", does: "What this does", cancel: "Cancel", working: "Working…",
  },
  {
    name: "Nama", mode: "Mode Claude Code", understand: "Saya mengerti:", tick: "Centang kotaknya untuk menyimpan dengan mode ini.", notes: "Keterangan (opsional)",
    byHand: "Diatur sendiri", does: "Yang dilakukan preset ini", cancel: "Tidak jadi", working: "Sedang diproses…",
  },
);

const FOCUS = "focus-ring";
const FIELD = `w-full rounded-md border border-input bg-background px-2 text-sm ${FOCUS}`;
const TAP = "max-sm:min-h-11";

/** `rows` with the draft's cells instead of the stored ones. */
const withCells = (rows: readonly PolicyRow[], o: PolicyMatrix): PolicyRow[] => rows.map((r) => ({
  ...r, cells: Object.fromEntries(CAPABILITIES.map((c) => [c, { decision: o[r.row]?.[c] ?? "default", source: o[r.row]?.[c] ? "override" : "preset" }])) as PolicyRow["cells"],
}));

interface Props {
  title: string; saveLabel: string; start: PresetDraft;
  /** Names of the other custom presets. */
  others: readonly string[];
  blocked: Partial<Record<PermissionMode, string>>;
  policy: PolicyResponse; busy: boolean; error: string | null;
  /** Saving makes it the active preset: switching to skip permissions then needs the box ticked. */
  activates: boolean;
  onSave: (draft: PresetDraft, confirm: boolean) => void; onCancel: () => void;
}

/** Create, duplicate or edit a custom preset; the preview follows every field. Mounted while open. */
export function PresetEditor({ title, saveLabel, start, others, blocked, policy, busy, error, activates, onSave, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [d, setD] = useState(start);
  const [tried, setTried] = useState(false);
  const [sure, setSure] = useState(false);
  useEffect(() => { if (ref.current && !ref.current.open) { ref.current.showModal(); focusInitial(ref.current); } }, []);
  const problem = nameProblemText(d.name, others);
  const t = SAY();
  const risky = activates && d.mode === "bypassPermissions" && start.mode !== "bypassPermissions";
  const modeProblem = blocked[d.mode] ?? null;
  const submit = () => {
    setTried(true);
    if (problem || modeProblem || (risky && !sure) || busy) return;
    onSave({ ...d, name: d.name.trim(), notes: d.notes.trim() }, sure);
  };
  const set = (patch: Partial<PresetDraft>) => setD((v) => ({ ...v, ...patch }));
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}
      className={`m-auto max-h-[calc(100dvh-2rem)] w-[min(36rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}>
      <h2 id={`${id}-t`} className="text-base font-semibold">{title}</h2>
      <form id={`${id}-f`} noValidate className="mt-3 flex flex-col gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label className="flex flex-col gap-1">{t.name}
          <Input autoFocus className="h-11 sm:h-9" value={d.name} maxLength={NAME_MAX} aria-invalid={tried && !!problem} aria-describedby={`${id}-n`} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <p id={`${id}-n`} role="status" className="-mt-2 text-xs text-tone-danger-fg empty:hidden">{tried && problem}</p>
        <label className="flex flex-col gap-1">{t.mode}
          <Select label={t.mode} value={d.mode} aria-invalid={!!modeProblem} aria-describedby={`${id}-m`} onChange={(e) => { set({ mode: e.target.value as PermissionMode }); setSure(false); }}>
            {MODES.map((m) => <option key={m} value={m} disabled={!!blocked[m]}>{MODE_TEXT[m].label}</option>)}
          </Select>
        </label>
        <p id={`${id}-m`} role="status" className="-mt-2 text-xs text-tone-danger-fg empty:hidden">{modeProblem}</p>
        {risky && (
          <label className="flex min-h-11 items-start gap-2 text-xs">
            <input type="checkbox" className={`mt-0.5 size-4 shrink-0 ${FOCUS}`} checked={sure} aria-invalid={tried && !sure} onChange={(e) => setSure(e.target.checked)} />
            <span>{t.understand} {skipRisk()}{tried && !sure && <span className="block text-tone-danger-fg">{t.tick}</span>}</span>
          </label>
        )}
        <label className="flex flex-col gap-1">{t.notes}
          <textarea className={`${FIELD} min-h-16 py-1.5`} value={d.notes} maxLength={NOTES_MAX} onChange={(e) => set({ notes: e.target.value })} />
        </label>
      </form>
      <details className="mt-3 rounded-md bg-foreground/[0.04]">
        <summary className={`min-h-11 cursor-pointer px-3 py-3 text-[13px] text-muted-foreground ${FOCUS}`}>{t.byHand}</summary>
        <div className="px-3 pb-3">
          <ProtectionCells policy={{ rows: withCells(policy.rows, d.overrides), config: { enabled: true, scope: "user", protect: policy.config?.protect ?? "off", overrides: d.overrides }, can_apply: true }}
            writable busy={busy} onSave={(overrides) => set({ overrides })} />
        </div>
      </details>
      <div aria-live="polite" className="mt-3 rounded-md bg-foreground/[0.04] p-3 text-xs">
        <p className="font-medium">{t.does}</p>
        <ul className="mt-1 flex flex-col gap-0.5">{previewText(d).map((l) => <li key={l}>{l}</li>)}</ul>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-tone-danger-fg">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel} className={TAP}>{t.cancel}</Button>
        <Button type="submit" form={`${id}-f`} busy={busy && "write"} disabled={busy} className={TAP}>{busy ? t.working : saveLabel}</Button>
      </div>
    </dialog>
  );
}
