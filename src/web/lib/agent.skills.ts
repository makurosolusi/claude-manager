import { useEffect, useState } from "react";
import { getJsonWithToken, whyFailed } from "./workspace.files.ts";

/** Names of the skills installed in ~/.claude/skills; null while loading, an Error when the list cannot be read (the checked names still show). */
export function useInstalledSkills(enabled: boolean): string[] | null | Error {
  const [state, setState] = useState<string[] | null | Error>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    getJsonWithToken<{ items: string[] }>("/api/agent-skills").then(
      (r) => { if (live) setState(r.items); },
      (err: unknown) => { if (live) setState(new Error(whyFailed(err))); },
    );
    return () => { live = false; };
  }, [enabled]);
  return state;
}

/** Installed names plus the checked ones that are not installed (kept visible so the owner can untick them), each flagged. */
export function skillChoices(installed: readonly string[] | null | Error, checked: readonly string[]): { name: string; missing: boolean }[] {
  const have = Array.isArray(installed) ? installed : [];
  const known = installed === null || installed instanceof Error ? null : new Set(have);
  const gone = checked.filter((n) => !have.includes(n));
  return [...have.map((name) => ({ name, missing: false })), ...gone.map((name) => ({ name, missing: known !== null }))];
}
