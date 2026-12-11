import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { removeTempDir } from "./test.home.ts";

// test-only: hand-written snapshot so these tests don't depend on how the matrix is compiled.
export function makeSnapshot(over: Partial<PolicySnapshot> = {}): PolicySnapshot {
  return {
    version: 3, compiledBy: "test", configSha: "test", protect: "ask", matrix: { main: {}, unknown: {}, coder: { edit: "allow", web: "ask", shell: "deny", secrets: "deny" } },
    testCommands: ["bun test"], delegate: { caps: ["push", "delete", "secrets"], maxTtlMin: 120 }, ...over,
  };
}

/** Temp HOME with app dir, project dir and (optionally) a snapshot; runs the real CLI entry in a subprocess. */
export function hookEnv(withSnapshot = true, over: Partial<PolicySnapshot> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cm-hook-")));
  const home = join(root, "home");
  const app = join(home, ".claude-manager");
  const project = join(root, "project");
  mkdirSync(app, { recursive: true });
  mkdirSync(project, { recursive: true });
  if (withSnapshot) writeFileSync(join(app, "policy.compiled.json"), JSON.stringify(makeSnapshot(over)));
  // Windows programs need SystemRoot (Winsock, crypto) and look for the profile in USERPROFILE.
  const win: Record<string, string> = process.platform === "win32" ? { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", USERPROFILE: home } : {};
  const env = { PATH: process.env.PATH ?? "", HOME: home, CLAUDE_MANAGER_HOME: app, CLAUDE_PROJECT_DIR: project, CLAUDE_MANAGER_NO_OS_NOTIFY: "1", ...win };
  const auditLines = (): string[] => {
    try {
      return readFileSync(join(app, "policy-audit.jsonl"), "utf8").split("\n").filter(Boolean);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  };
  return { root, home, app, project, env, auditLines, cleanup: () => removeTempDir(root) }; // tolerant of a Windows file still held open
}

export async function runHookProc(cmd: string[], env: Record<string, string>, stdin: string) {
  const proc = Bun.spawn([...cmd, "hook", "pre-tool-use"], { env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}
