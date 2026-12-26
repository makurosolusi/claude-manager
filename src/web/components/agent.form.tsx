import { useEffect, useId, useRef, useState } from "react";
import { LoaderCircle, RotateCcw, Save, TriangleAlert } from "lucide-react";
import type { Tier } from "../../config/config.store.ts";
import type { AgentDetail, AgentWriteResult } from "../../server/agents.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FaceField } from "@/components/agent.form.face.tsx";
import { EffortFields, ModelFields } from "@/components/agent.form.model.tsx";
import { ResetMark } from "@/components/agent.form.reset.tsx";
import { TextFields } from "@/components/agent.form.text.tsx";
import { SkillFields } from "@/components/agent.form.skills.tsx";
import { ToolFields } from "@/components/agent.form.tools.tsx";
import { DivisionChoice, divisionsBody, installLabel, pickableDivisions } from "@/components/division.choice.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  customizedOf, emptyForm, fromDefaults, fromDetail, isDirty, resetFields, toInput, toPatch, validate, type FormErrors, type FormState, type ResettableField,
} from "@/lib/agent.form.ts";
import { appliedText, savedVerb, holdNotice, toFailure, useFrozenEtag, type WriteFailure } from "@/lib/agent.write.ts";
import { RereadNote } from "@/components/reread.note.tsx";
import { rereading, useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { useInstalledSkills } from "@/lib/agent.skills.ts";
import { useDirtyGuard } from "@/lib/use.dirty.guard.ts";
import { words } from "../../lang/lang.ts";
import { Switch } from "@/components/ui/switch.tsx";

const SAY = words(
  {
    description: "description", prompt: "system prompt", model: "model", effort: "effort", tools: "tools", blocked: "blocked tools",
    reload: "Reload", enabled: "Enabled", resetAll: "Reset all to default", cancel: "Cancel", saving: "Saving…", save: "Save",
    discardTitle: "Discard unsaved changes?", discardBody: "Your edits haven't been saved and will be lost.", discard: "Discard", keep: "Keep editing",
  },
  {
    description: "deskripsi", prompt: "prompt sistem", model: "model", effort: "tingkat usaha", tools: "tool", blocked: "tool yang diblokir",
    reload: "Muat ulang", enabled: "Aktif", resetAll: "Kembalikan ke bawaan semuanya", cancel: "Tidak jadi", saving: "Menyimpan…", save: "Simpan",
    discardTitle: "Buang perubahan yang belum disimpan?", discardBody: "Perubahan Anda belum disimpan dan akan hilang.", discard: "Buang", keep: "Lanjut mengubah",
  },
);

interface Props {
  /** Agent to edit; absent = create. */
  agent?: AgentDetail;
  tiers: Record<Tier, string>;
  knownTools: string[];
  /** Latest `If-Match` value (detail etag for edit, list etag for create); the form freezes the one it mounted with and adopts a newer one only on Reload. */
  etag: string;
  /** Refetch list/detail so the next write uses the new etag. */
  onReload: () => void;
  /** Face to start with (`bot:<id>:<colour>`, from the Bot faces gallery); the form opens dirty with it. */
  icon?: string;
}

/** Create/edit form (spec 5.4): validates with `agent.form.ts`, writes through `sendJson`, guards unsaved edits. */
export function AgentForm({ agent, tiers, knownTools, etag: liveEtag, onReload, icon }: Props) {
  const [etag, thaw] = useFrozenEtag(liveEtag);
  const id = useId();
  const isCreate = !agent;
  const kind = agent?.kind ?? "custom";
  const isPreset = kind === "preset";
  const [initial] = useState<FormState>(() => (agent ? fromDetail(agent) : emptyForm()));
  const [cur, setCur] = useState(() => (icon ? { ...initial, icon } : initial));
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [failure, setFailure] = useState<WriteFailure | null>(null);
  // Teams a new agent joins; none ticked = installed only, listed under Available.
  const [picked, setPicked] = useState<string[]>([]);
  const skills = useInstalledSkills(kind === "custom");
  const teams = useApi<DivisionsResponse>(isCreate ? "/api/divisions" : null);
  const [serverField, setServerField] = useState<{ field: keyof FormErrors; text: string } | null>(null);
  const banner = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const { pending, confirmDiscard, keepEditing, guard } = useDirtyGuard(!done && isDirty(initial, cur));
  const dirty = isDirty(initial, cur);
  const back = isCreate ? "#/agents" : `#/agents/${encodeURIComponent(agent.name)}`;

  const errors = validate(cur, { isCreate, kind });
  const invalid = Object.keys(errors).length > 0;
  const touch = (f: keyof FormErrors) => setTouched((t) => new Set(t).add(f));
  const set = (patch: Partial<FormState>) => { setCur((s) => ({ ...s, ...patch })); setServerField(null); };
  const shown = (f: keyof FormErrors) => (touched.has(f) ? errors[f] : undefined) ?? (serverField?.field === f ? serverField.text : undefined);
  // Defaults the Reset buttons return to; the "edited" dot follows the live form, so a reset field loses it at once.
  const [base] = useState(() => (agent ? fromDefaults(agent) : undefined));
  const customized = base ? customizedOf(cur, base, kind) : [];
  const mark = (f: ResettableField, label: string) => base && <ResetMark edited={customized.includes(f)} label={label} onReset={() => set(resetFields(cur, base, [f]))} />;

  useEffect(() => {
    if (!done) return;
    onReload();
    location.hash = isCreate ? `#/agents/${encodeURIComponent(cur.name)}` : back;
  }, [done]);
  // Move focus to the problem after a failed save: the banner, or the field the server named.
  useEffect(() => {
    if (!failure && !serverField) return;
    (banner.current ?? formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]"))?.focus();
  }, [failure, serverField]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving || invalid || (!isCreate && !dirty) || rereading(teams)) return;
    setSaving(true); setFailure(null); setServerField(null);
    try {
      const res = isCreate
        ? await sendJson<AgentWriteResult>("POST", "/api/agents", { ...toInput(cur), ...divisionsBody(picked) }, etag)
        : await sendJson<AgentWriteResult>("PATCH", `/api/agents/${encodeURIComponent(agent.name)}`, toPatch(initial, cur, kind), etag);
      holdNotice({ tone: "success", text: appliedText(savedVerb(), res.agent.name, res.applied), live: true }, `/agents/${encodeURIComponent(res.agent.name)}`);
      setDone(true);
    } catch (err) {
      const f = toFailure(err);
      if (f.field) setServerField({ field: f.field, text: f.text });
      else setFailure(f);
    } finally {
      setSaving(false);
    }
  }

  const t = SAY();
  return (
    <form ref={formRef} onSubmit={save} noValidate className="flex flex-col gap-4">
      {failure && (
        <div ref={banner} tabIndex={-1} role="alert" className={cn("flex flex-wrap items-start gap-2 rounded-md border p-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring", TONE_CLASSES.danger.badge)}>
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p className="min-w-0 flex-1 break-words">{failure.text}</p>
          {failure.reload && <Button type="button" size="xs" variant="outline" onClick={() => { thaw(); onReload(); setFailure(null); }}>{t.reload}</Button>}
        </div>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <TextFields id={id} name={agent?.name} cur={cur} set={set} touch={touch} shown={shown} descriptionMark={mark("description", t.description)} promptMark={mark("prompt", t.prompt)} />
        <div className="flex min-w-0 flex-col gap-4">
          <FaceField id={id} name={agent?.name ?? cur.name} icon={cur.icon} set={set} />
          <ModelFields state={cur} set={set} tiers={tiers} isPreset={isPreset} error={shown("model")} onTouch={() => touch("model")} mark={mark("model", t.model)} />
          {!isCreate && <EffortFields state={cur} set={set} hasDefault={!!base?.effort} mark={mark("effort", t.effort)} />}
          <ToolFields state={cur} set={set} knownTools={knownTools} error={shown("tools") ?? shown("blocked")} mcpError={shown("mcp")} onTouch={() => { touch("tools"); touch("mcp"); touch("blocked"); }}
            showBlocked={!isCreate} toolsMark={mark("tools", t.tools)} blockedMark={mark("blocked", t.blocked)} />
          {kind === "custom" && <SkillFields state={cur} set={set} installed={skills} />}
          {isCreate && <div className="text-sm"><DivisionChoice divisions={teams.error ?? (teams.data ? pickableDivisions(teams.data.items) : null)} picked={picked} onChange={setPicked} /></div>}
          {isPreset && (
            <Switch checked={cur.enabled} onCheckedChange={(v) => set({ enabled: v })} label={t.enabled} showLabel />
          )}
        </div>
      </div>
      <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-end gap-2 border-t bg-background px-1 py-3">
        {base && customized.length > 0 && <Button type="button" variant="ghost" onClick={() => set(resetFields(cur, base))} className="mr-auto max-sm:min-h-11"><RotateCcw aria-hidden />{t.resetAll}</Button>}
        <RereadNote show={rereading(teams)} />
        <Button type="button" variant="outline" onClick={() => guard(back)} className="max-sm:min-h-11">{t.cancel}</Button>
        <Button type="submit" disabled={saving || invalid || (!isCreate && !dirty) || rereading(teams)} className="max-sm:min-h-11">
          {saving ? <LoaderCircle aria-hidden className="animate-spin" /> : <Save aria-hidden />}{saving ? t.saving : isCreate ? installLabel(picked) : t.save}
        </Button>
      </div>
      <ConfirmDialog open={pending !== null} title={t.discardTitle} body={t.discardBody} confirmLabel={t.discard} cancelLabel={t.keep} destructive onConfirm={confirmDiscard} onCancel={keepEditing} />
    </form>
  );
}
