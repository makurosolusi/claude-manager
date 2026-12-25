import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { TOOL_GROUPS } from "../src/tools/tools.types.ts";
import { appendEvent } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import type { EventName, ManifestInput, ToolboxReach, ToolCase } from "../src/toolbox/store.types.ts";
import { writeVersion } from "../src/toolbox/store.write.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { argvHash, writePermit, type Permit, type PermitVerb } from "../src/toolbox/toolbox.permit.ts";

// test-only: tools born the way the host makes them, and permits as the hook leaves them.

export const reachOf = (over: Partial<ToolboxReach> = {}): ToolboxReach => ({ project: "none", network: false, hosts: [], secrets: [], ...over });
const AUTHOR = { agentType: "toolsmith", managerId: "m1", agentId: "smith", device: "d" };

export const manifestOf = (id: string, reach = reachOf()): ManifestInput => ({
  id, purpose: { en: `Prints its words (${id})`, id: "Mencetak kata" }, group: TOOL_GROUPS[0]!, usedBy: [], args: [], timeoutS: 30, reach,
});

export function projectDir(home: string, name = "project"): string {
  const dir = join(home, name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  return realpathSync(dir);
}

export interface ToolSpec { cwd: string; reach?: ToolboxReach; code?: string; cases?: ToolCase[] }

export function makeTool(id: string, { cwd, reach, code, cases }: ToolSpec) {
  return recordHistory(id, (announce) => writeVersion({
    manifest: manifestOf(id, reach), files: { "main.ts": code ?? 'console.log(process.argv.slice(2).join(" "));\n' },
    cases: cases ?? [{ args: ["hi"], exit: 0, stdout: ["hi"] }], by: AUTHOR, project: toolProject(cwd), why: "seen twice",
  }, announce));
}

export function recordEvent(id: string, event: EventName, cwd: string): void {
  const { sha256, manifest } = loadVersion(id, 1);
  recordHistory(id, (announce) => appendEvent({ id, version: 1, event, by: AUTHOR, project: toolProject(cwd), why: "a test", sha256, reach: manifest.reach }, announce));
}

/** Leaves a permit for `words` as the hook would for the newest facts of the tool; `over` bends one of them. */
export function permit(words: string[], cwd: string, over: Partial<Permit> = {}): void {
  const [verb, id = ""] = words as [PermitVerb, string];
  const loaded = verb === "propose" ? undefined : loadVersion(id, 1);
  writePermit({
    v: 1, session: "s1", managerId: "m1", cwd, verb, argvHash: argvHash(words), at: new Date().toISOString(),
    ...(loaded ? { id, version: 1, sha256: loaded.sha256, reach: loaded.manifest.reach } : {}), ...over,
  });
}
