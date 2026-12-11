/** One doctor line. `role` is set only on per-agent checks (shadowing); global checks leave it undefined. */
export type DoctorCheck = { ok: boolean | "warn"; label: string; role?: string };

/** The tail every warn or FAIL line ends with: the one command that fixes it. */
export const fixRun = (command: string): string => `Fix: run "${command}"`;

/** Reads `claude --version` at most once per doctor run; stdout, or null when claude is not on PATH. */
export type ClaudeVersion = () => Promise<string | null>;

/** A repair doctor runs itself for a problem the product owns; throws when it cannot. */
export type Fixer = () => Promise<void> | void;

/**
 * Runs `fix` for `warn` when one is given: "fixed: <what>" on success; on failure the warning stays, with the reason.
 * Without `fix` (status readers, tests) the warning is returned untouched.
 */
export async function tryFix(warn: DoctorCheck, what: string, fix?: Fixer): Promise<DoctorCheck> {
  if (!fix) return warn;
  try {
    await fix();
    return { ok: true, label: `fixed: ${what}` };
  } catch (err) {
    return { ...warn, label: `${warn.label} (automatic fix failed: ${err instanceof Error ? err.message : String(err)})` };
  }
}
