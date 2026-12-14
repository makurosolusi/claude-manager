// `bun scripts/check.changes.ts [base=main]`: exits 1 when the branch (base...HEAD) changes src/ without a changelog fragment.
// Run before merging (the manager's merge step). Every git call has a hard timeout.
import { needsFragment } from "./check.changes.lib";

const GIT_MS = 30_000;

async function git(args: string[]): Promise<string> {
  const p = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "pipe", timeout: GIT_MS, killSignal: "SIGKILL" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (p.signalCode) throw new Error(`\`git ${args[0]}\` timed out after ${GIT_MS / 1000}s`);
  if (p.exitCode !== 0) throw new Error(`\`git ${args.join(" ")}\` exited ${p.exitCode}: ${err.trim().slice(-400)}`);
  return out;
}

/** Checks the current branch against `base`; prints the result and returns the exit code. */
export async function checkChanges(base: string): Promise<number> {
  const files = (await git(["diff", "--name-only", "--diff-filter=d", `${base}...HEAD`])).split("\n").filter(Boolean);
  const msgs = (await git(["log", "--format=%B%x00", `${base}..HEAD`])).split("\0");
  const problem = needsFragment(files, msgs);
  if (problem) {
    console.error(`check.changes: ${problem}`);
    return 1;
  }
  console.log(`check.changes: ok (${files.length} file(s) changed since ${base})`);
  return 0;
}

if (import.meta.main) process.exit(await checkChanges(Bun.argv[2] ?? "main"));
