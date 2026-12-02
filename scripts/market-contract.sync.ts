/**
 * Copies the agent-market wire contract into this repo: src/contract/*.ts -> src/market/contract/ and fixtures/ ->
 * test/fixtures/market/, plus a SOURCE file naming the agent-market commit. Never hand-edit the copies; re-run this.
 * Usage: bun scripts/market-contract.sync.ts [path-to-agent-market]   (default ../agent-market)
 */
import { cp, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const source = resolve(process.argv[2] ?? join(root, "..", "agent-market"));

async function sh(cwd: string, ...cmd: string[]): Promise<string> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} in ${cwd} failed (${code}): ${err.trim()}`);
  return out.trim();
}

const sha = await sh(source, "git", "rev-parse", "HEAD");
const dirty = (await sh(source, "git", "status", "--porcelain", "--", "src/contract", "fixtures")) !== "";
const targets = [
  [join(source, "src", "contract"), join(root, "src", "market", "contract")],
  [join(source, "fixtures"), join(root, "test", "fixtures", "market")],
] as const;
for (const [from, to] of targets) {
  await rm(to, { recursive: true, force: true });
  await mkdir(to, { recursive: true });
  await cp(from, to, { recursive: true });
}
await Bun.write(
  join(root, "src", "market", "contract", "SOURCE"),
  `agent-market ${sha}${dirty ? " (+ uncommitted changes)" : ""}\nsynced by scripts/market-contract.sync.ts; do not edit, re-run the script\n`,
);
console.log(`synced contract from ${source} @ ${sha}${dirty ? " (dirty)" : ""}`);
