import { useId } from "react";
import { Group } from "@/components/agent.form.fields.tsx";
import type { FormState } from "@/lib/agent.form.ts";
import { skillChoices } from "@/lib/agent.skills.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    legend: "Skills", hint: "Skills loaded into the agent's context when it starts. Pick from the skills installed on this computer.", loading: "Loading skills…",
    failed: (why: string) => `The skills on this computer could not be listed (${why}).`, none: "No skills are installed in ~/.claude/skills yet.", missing: "not installed",
  },
  {
    legend: "Skill", hint: "Skill yang dimuat ke konteks agent saat ia mulai. Pilih dari skill yang terpasang di komputer ini.", loading: "Memuat skill…",
    failed: (why) => `Daftar skill di komputer ini tidak bisa dibaca (${why}).`, none: "Belum ada skill terpasang di ~/.claude/skills.", missing: "belum terpasang",
  },
);

interface Props {
  state: FormState;
  set: (patch: Partial<FormState>) => void;
  /** Installed skill names; null while loading; an Error when they could not be read. */
  installed: string[] | null | Error;
}

const flip = (list: string[], n: string) => (list.includes(n) ? list.filter((x) => x !== n) : [...list, n]);

/** Skills a custom agent preloads (the CLI's `--skills a,b`): a checkbox per skill in ~/.claude/skills. */
export function SkillFields({ state, set, installed }: Props) {
  const id = useId();
  const choices = skillChoices(installed, state.skills);
  const t = SAY();
  return (
    <Group id={id} legend={t.legend} hint={t.hint}>
      {installed === null && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {installed instanceof Error && <p role="status" className="text-sm text-muted-foreground">{t.failed(installed.message)}</p>}
      {Array.isArray(installed) && installed.length === 0 && state.skills.length === 0 && <p className="text-sm text-muted-foreground">{t.none}</p>}
      {choices.length > 0 && (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
          {choices.map(({ name, missing }) => (
            <label key={name} className="flex min-h-9 max-sm:min-h-11 cursor-pointer items-center gap-2 rounded-md border px-2 py-1 text-sm has-checked:border-ring has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-solid has-focus-visible:outline-ring">
              <input type="checkbox" checked={state.skills.includes(name)} onChange={() => set({ skills: flip(state.skills, name) })} className="sr-only" />
              <span className="min-w-0 truncate font-mono text-xs">{name}</span>
              {missing && <span className="shrink-0 text-xs text-muted-foreground">{t.missing}</span>}
            </label>
          ))}
        </div>
      )}
    </Group>
  );
}
