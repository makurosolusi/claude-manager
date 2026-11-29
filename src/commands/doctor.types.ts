/** One doctor line. `role` is set only on per-agent checks (shadowing); global checks leave it undefined. */
export type DoctorCheck = { ok: boolean | "warn"; label: string; role?: string };

/** The tail every warn or FAIL line ends with: the one command that fixes it. */
export const fixRun = (command: string): string => `Fix: run "${command}"`;

/** Reads `claude --version` at most once per doctor run; stdout, or null when claude is not on PATH. */
export type ClaudeVersion = () => Promise<string | null>;
