import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { TasksHost } from "../src/tasks/tasks.sync.ts";
import { ridOf, type ReportRecord } from "../src/verify/verify.types.ts";

// Shared by the tasks.sync and tasks.host tests: a fake registry, workers, verify records and a temp git repo. test-only

export const MID = "11111111-2222-3333-4444-555555555555";

export interface FakeReg extends TasksHost {
  managers: ReturnType<TasksHost["list"]>;
  workers: Map<string, WorkerView[]>;
  briefs: Map<string, string>;
  sent: { id: string; text: string }[];
  notes: { id: string; text: string }[];
  /** What waits for the chat's next turn (`recordExit`). */
  held: { id: string; text: string }[];
}

export function fakeReg(managers: ReturnType<TasksHost["list"]>): FakeReg {
  const r: FakeReg = {
    managers, workers: new Map(), briefs: new Map(), sent: [], notes: [],
    list: () => r.managers,
    workerList: (id) => r.workers.get(id) ?? [],
    workerControl: (id) => ({
      workers: { brief: (taskId) => (r.briefs.has(taskId) ? { prompt: r.briefs.get(taskId)! } : null) },
      note: async (text) => void r.notes.push({ id, text }),
    }),
    send: async (id, text) => void r.sent.push({ id, text }),
    held: [],
    recordExit: (id, p) => void r.held.push({ id, text: p.note }),
  };
  return r;
}

export const worker = (o: Partial<WorkerView> & { taskId: string }): WorkerView => ({
  agentId: `a${o.taskId}0000000000`, type: "coder", description: "build the parser", status: "running", by: null,
  startedAt: new Date().toISOString(), lastTool: null, unsafe: false, transcriptPath: null, toolUseId: `tu-${o.taskId}`, ...o,
});

export const record = (w: WorkerView, o: Partial<ReportRecord>): ReportRecord => ({
  v: 1, rid: ridOf(w.agentId!), key: MID, agentId: w.agentId!, role: w.type, model: "claude-sonnet", cwd: "/", at: new Date().toISOString(),
  status: "DONE", briefHash: "h", files: [], commits: [], risk: { level: "low", reasons: [] }, checks: [], shape: { chars: 1, reshaped: false },
  need: "none", spot: false, blocks: 0, mgrOffset: 0, label: "[verify r-x] DONE", ...o,
});

const git = (cwd: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args]);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

/** A temp repo on main with one commit; `commit` adds one on the current branch and returns its sha. */
export function tempRepo(dirs: string[]): { dir: string; git: (...a: string[]) => string; commit: (file: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), "tasks-repo-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  const commit = (file: string) => {
    writeFileSync(join(dir, file), `${file}\n`);
    git(dir, "add", file);
    git(dir, "commit", "-q", "-m", file);
    return git(dir, "rev-parse", "HEAD");
  };
  commit("init.txt");
  return { dir, git: (...a) => git(dir, ...a), commit };
}

/** One transcript line: an assistant tool call or a user tool result. */
export const callLine = (id: string, name: string, input: Record<string, unknown>) =>
  JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] } });
export const resultLine = (id: string, text: string) =>
  JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
export const usageLine = (id: string, out: number) =>
  JSON.stringify({ type: "assistant", message: { id, model: "m", usage: { input_tokens: 0, output_tokens: out }, content: [] } });
