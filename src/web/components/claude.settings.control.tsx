import { useId } from "react";
import type { WritableScope } from "../../server/claude.types.ts";

export { draftOf, valueOf } from "@/lib/claude.setting.control.ts";
export const SHARED_WARNING = "shared: committed files reach teammates";
/** Prefix of effective keys that are environment variables. */
export const ENV_PREFIX = "env.";

/** "Save to" radio group; Project shows the shared-file warning. */
export function SaveTo({ scope, hasProject, onChange }: { scope: WritableScope; hasProject: boolean; onChange: (s: WritableScope) => void }) {
  const name = useId();
  const opts: [WritableScope, string][] = hasProject ? [["local", "Local"], ["project", "Project"], ["user", "User"]] : [["user", "User"]];
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium text-foreground">Save to</legend>
      <div className="flex flex-wrap gap-x-4">
        {opts.map(([v, label]) => (
          <label key={v} className="flex min-h-11 items-center gap-1.5 text-sm text-foreground max-sm:min-w-11 max-sm:px-2 sm:min-h-8">
            <input type="radio" name={name} value={v} checked={scope === v} onChange={() => onChange(v)} />{label}
          </label>
        ))}
      </div>
      {scope === "project" && <p role="note" className="text-xs text-tone-warning-fg">{SHARED_WARNING}</p>}
    </fieldset>
  );
}
