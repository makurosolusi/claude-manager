import type { ReactNode } from "react";
import type { ProjectRow } from "../../server/dashboard.types.ts";
import { Field } from "@/components/managers.dialog.tsx";
import { FIELDS_SAY } from "@/components/managers.new.words.ts";
import { Input } from "@/components/ui/input.tsx";

export const OTHER = "__other__";
const DEFAULT_AGENT = "manager";
const CONTROL = "w-full rounded-md border border-input bg-background px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring dark:bg-input/30";

export interface NewValues { choice: string; other: string; agent: string; prompt: string }

/** The folder the manager will run in: the picked project, or the typed path. */
export const cwdOf = (v: NewValues): string => (v.choice === OTHER ? v.other.trim() : v.choice);

/** Project picker (recent projects + "Other folder"), agent and optional first prompt. */
export function NewManagerFields({ values, projects, onChange, division }: { values: NewValues; projects: readonly ProjectRow[]; onChange: (patch: Partial<NewValues>) => void; division?: ReactNode }) {
  const t = FIELDS_SAY();
  return (
    <>
      <Field label={t.project}>
        <select value={values.choice} onChange={(e) => onChange({ choice: e.target.value })} className={`h-11 sm:h-9 ${CONTROL}`}>
          {projects.map((p) => <option key={p.project} value={p.project}>{p.path_display}</option>)}
          <option value={OTHER}>{t.otherFolder}</option>
        </select>
      </Field>
      {values.choice === OTHER && (
        <Field label={t.folder} hint={t.folderHint}>
          <Input value={values.other} onChange={(e) => onChange({ other: e.target.value })} placeholder={t.folderPlaceholder} autoCapitalize="none" spellCheck={false} className="h-11 font-mono sm:h-9" />
        </Field>
      )}
      {division}
      <Field label={t.agent} hint={division ? t.agentHint(DEFAULT_AGENT) : undefined}>
        <Input value={values.agent} onChange={(e) => onChange({ agent: e.target.value })} spellCheck={false} className="h-11 sm:h-9" />
      </Field>
      <Field label={t.firstMessage}>
        <textarea value={values.prompt} onChange={(e) => onChange({ prompt: e.target.value })} rows={3} className={`py-2 ${CONTROL}`} />
      </Field>
    </>
  );
}
