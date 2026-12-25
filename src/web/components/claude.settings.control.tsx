import { useId } from "react";
import type { WritableScope } from "../../server/claude.types.ts";
import { SETTINGS_SAY } from "@/lib/claude.settings.words.ts";

export { draftOf, valueOf } from "@/lib/claude.setting.control.ts";
export const SHARED_WARNING = SETTINGS_SAY("en").sharedWarning;
/** Prefix of effective keys that are environment variables. */
export const ENV_PREFIX = "env.";

/** "Save to" radio group; Project shows the shared-file warning. */
export function SaveTo({ scope, hasProject, onChange }: { scope: WritableScope; hasProject: boolean; onChange: (s: WritableScope) => void }) {
  const name = useId();
  const t = SETTINGS_SAY();
  const opts: [WritableScope, string][] = hasProject ? [["local", t.local], ["project", t.project], ["user", t.user]] : [["user", t.user]];
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium text-foreground">{t.saveTo}</legend>
      <div className="flex flex-wrap gap-x-4">
        {opts.map(([v, label]) => (
          <label key={v} className="flex min-h-11 items-center gap-1.5 text-sm text-foreground max-sm:min-w-11 max-sm:px-2 sm:min-h-8">
            <input type="radio" name={name} value={v} checked={scope === v} onChange={() => onChange(v)} />{label}
          </label>
        ))}
      </div>
      {scope === "project" && <p role="note" className="text-xs text-tone-warning-fg">{t.sharedWarning}</p>}
    </fieldset>
  );
}
