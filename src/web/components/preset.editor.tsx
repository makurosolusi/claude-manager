import { useEffect, useId, useRef, useState } from "react";
import { ProtectionCells } from "@/components/protection.cells.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { PresetDraft } from "@/lib/presets.use.ts";
import { PROTECT_MODES, PROTECT_TEXT } from "@/lib/protection.text.ts";
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { PermissionMode, PolicyMatrix, PolicyRow, Protect } from "../../policy/policy.types.ts";
import { MODE_TEXT, MODES, NAME_MAX, nameProblem, NOTES_MAX, previewLines, SKIP_RISK } from "../../policy/preset.builtin.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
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
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  const problem = nameProblem(d.name, others);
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
        <label className="flex flex-col gap-1">Name
          <Input autoFocus className="h-11 sm:h-9" value={d.name} maxLength={NAME_MAX} aria-invalid={tried && !!problem} aria-describedby={`${id}-n`} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <p id={`${id}-n`} role="status" className="-mt-2 text-xs text-tone-danger-fg empty:hidden">{tried && problem}</p>
        <label className="flex flex-col gap-1">Claude Code mode
          <select className={`${FIELD} h-11 sm:h-9`} value={d.mode} aria-invalid={!!modeProblem} aria-describedby={`${id}-m`} onChange={(e) => { set({ mode: e.target.value as PermissionMode }); setSure(false); }}>
            {MODES.map((m) => <option key={m} value={m} disabled={!!blocked[m]}>{MODE_TEXT[m].label}</option>)}
          </select>
        </label>
        <p id={`${id}-m`} role="status" className="-mt-2 text-xs text-tone-danger-fg empty:hidden">{modeProblem}</p>
        {risky && (
          <label className="flex min-h-11 items-start gap-2 text-xs">
            <input type="checkbox" className={`mt-0.5 size-4 shrink-0 ${FOCUS}`} checked={sure} aria-invalid={tried && !sure} onChange={(e) => setSure(e.target.checked)} />
            <span>I understand: {SKIP_RISK}{tried && !sure && <span className="block text-tone-danger-fg">Tick the box to save with this mode.</span>}</span>
          </label>
        )}
        <label className="flex flex-col gap-1">Protection
          <select className={`${FIELD} h-11 sm:h-9`} value={d.protect} onChange={(e) => set({ protect: e.target.value as Protect })}>
            {PROTECT_MODES.map((m) => <option key={m} value={m}>{PROTECT_TEXT[m][0]}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">Notes (optional)
          <textarea className={`${FIELD} min-h-16 py-1.5`} value={d.notes} maxLength={NOTES_MAX} onChange={(e) => set({ notes: e.target.value })} />
        </label>
      </form>
      <details className="mt-3 rounded-md border">
        <summary className={`min-h-11 cursor-pointer px-3 py-3 text-[13px] text-muted-foreground ${FOCUS}`}>Set by hand</summary>
        <div className="px-3 pb-3">
          <ProtectionCells policy={{ rows: withCells(policy.rows, d.overrides), config: { enabled: true, scope: "user", protect: d.protect, overrides: d.overrides }, can_apply: true }}
            writable busy={busy} onSave={(overrides) => set({ overrides })} />
        </div>
      </details>
      <div aria-live="polite" className="mt-3 rounded-md border p-3 text-xs">
        <p className="font-medium">What this does</p>
        <ul className="mt-1 flex flex-col gap-0.5">{previewLines(d).map((l) => <li key={l}>{l}</li>)}</ul>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-tone-danger-fg">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel} className={TAP}>Cancel</Button>
        <Button type="submit" form={`${id}-f`} disabled={busy} className={TAP}>{busy ? "Working…" : saveLabel}</Button>
      </div>
    </dialog>
  );
}
