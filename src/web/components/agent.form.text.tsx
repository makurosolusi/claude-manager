import type { ReactNode } from "react";
import { Counter, CONTROL, Field, PROMPT_WARN_AT, describe } from "@/components/agent.form.fields.tsx";
import { PROMPT_WORDS_HINT, tokenEstimate, wordCount } from "@/lib/agent.prompt.ts";
import { Input } from "@/components/ui/input.tsx";
import { DESCRIPTION_MAX, PROMPT_MAX, type FormErrors, type FormState } from "@/lib/agent.form.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    name: "Name", nameHint: "lowercase, digits, dashes", when: "When to use", whenHint: "What it does · when to use it · when not to (who instead). Claude reads this to decide when to delegate.",
    prompt: "System prompt", size: (count: string, tokens: string) => `${count} words · about ${tokens} tokens · ${PROMPT_WORDS_HINT}`, empty: "Leave empty to use the default prompt for this agent.",
  },
  {
    name: "Nama", nameHint: "huruf kecil, angka, tanda hubung", when: "Kapan dipakai", whenHint: "Apa yang dikerjakan · kapan dipakai · kapan tidak (pakai siapa). Claude membaca ini untuk memutuskan kapan memberi tugas.",
    prompt: "Prompt sistem", size: (count, tokens) => `${count} kata · sekitar ${tokens} token · 300–900 kata paling pas untuk pembantu`, empty: "Kosongkan untuk memakai prompt bawaan agent ini.",
  },
);

interface Props {
  id: string;
  /** Name of the agent being edited; absent = create (editable name). */
  name?: string;
  cur: FormState;
  set: (patch: Partial<FormState>) => void;
  touch: (f: keyof FormErrors) => void;
  shown: (f: keyof FormErrors) => string | undefined;
  descriptionMark?: ReactNode;
  promptMark?: ReactNode;
}

/** Name, "When to use" and system prompt fields of the agent form. */
export function TextFields({ id, name, cur, set, touch, shown, descriptionMark, promptMark }: Props) {
  const t = SAY();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Field id={`${id}-name`} label={t.name} hint={name === undefined ? t.nameHint : undefined} error={shown("name")}>
        {name === undefined
          ? <Input id={`${id}-name`} value={cur.name} maxLength={40} pattern="[a-z][a-z0-9\-]*" required spellCheck={false} autoComplete="off" className="font-mono"
              aria-invalid={!!shown("name")} aria-describedby={describe(`${id}-name`, shown("name"))} onBlur={() => touch("name")} onChange={(e) => { touch("name"); set({ name: e.target.value }); }} />
          : <p className="font-mono text-sm">{name}</p>}
      </Field>
      <Field id={`${id}-desc`} label={t.when} hint={t.whenHint} error={shown("description")} counter={<span className="inline-flex items-center gap-2">{descriptionMark}<Counter n={cur.description.length} max={DESCRIPTION_MAX} /></span>}>
        <textarea id={`${id}-desc`} rows={3} required value={cur.description} className={CONTROL} aria-invalid={!!shown("description")} aria-describedby={describe(`${id}-desc`, shown("description"))}
          onBlur={() => touch("description")} onChange={(e) => { touch("description"); set({ description: e.target.value }); }} />
      </Field>
      <Field id={`${id}-prompt`} label={t.prompt} hint={t.size(wordCount(cur.prompt).toLocaleString("en-US"), tokenEstimate(cur.prompt).toLocaleString("en-US"))} error={shown("prompt")} counter={<span className="inline-flex items-center gap-2">{promptMark}<Counter n={cur.prompt.length} max={PROMPT_MAX} warn={PROMPT_WARN_AT} /></span>}>
        <textarea id={`${id}-prompt`} rows={16} spellCheck={false} value={cur.prompt} placeholder={t.empty} className={cn(CONTROL, "resize-y font-mono text-[12.5px]")}
          aria-invalid={!!shown("prompt")} aria-describedby={describe(`${id}-prompt`, shown("prompt"))} onChange={(e) => { touch("prompt"); set({ prompt: e.target.value }); }} />
      </Field>
    </div>
  );
}
