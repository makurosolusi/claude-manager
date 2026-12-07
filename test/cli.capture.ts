import { run } from "../src/cli.ts";

// Runs the CLI in-process and captures what it prints (test-only). The caller env is cleared by the test, see ownerEnv.

/** The owner's terminal: no agent-session env, so the caller is the owner and may accept code. Returns the restore. */
export function ownerEnv(): () => void {
  const keys = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"];
  const saved = keys.map((k) => [k, process.env[k]] as const);
  for (const k of keys) delete process.env[k];
  return () => saved.forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
}

export async function cli(argv: string[]): Promise<{ code: number; out: string; err?: string }> {
  const log = console.log;
  const lines: string[] = [];
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    return { code: await run(argv), out: lines.join("\n") };
  } catch (err) {
    return { code: 1, out: lines.join("\n"), err: (err as Error).message };
  } finally {
    console.log = log;
  }
}
