import { CliError } from "../cli.error.ts";
import type { HostHandlers } from "./host.socket.ts";
import { GIT_MISSING_GUIDANCE } from "./shadow.git.ts";
import { pageOf } from "./shadow.ledger.ts";
import type { Begun, Project, Projects } from "./shadow.project.ts";
import { closedRow, undoEntry } from "./shadow.undo.ts";
import type { ChangeDiff } from "./shadow.types.ts";

const LIST_DEFAULT = 50;
const LIST_MAX = 200;
/** How long a save waits for its before-snapshot; a slower one (a big tree) is recorded as untracked so the save is never held up. */
export const MARK_BEFORE_WAIT_MS = 1500;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function str(args: unknown, key: string): string {
  const v = isRecord(args) ? args[key] : undefined;
  if (typeof v !== "string" || !v) throw new CliError(`${key} must be a non-empty string`);
  return v;
}
function opt<T>(args: unknown, key: string, type: "string" | "boolean"): T | undefined {
  const v = isRecord(args) ? args[key] : undefined;
  if (v === undefined) return undefined;
  if (typeof v !== type) throw new CliError(`${key} must be a ${type}`);
  return v as T;
}

/** The `changes.*` verbs (Undo history). `marks` holds the before-snapshots of `changes.mark` calls waiting for their `after`. */
export function changesHandlers(projects: Projects, log: (m: string) => void, beforeWaitMs = MARK_BEFORE_WAIT_MS): HostHandlers {
  const marks = new Map<string, { project: Project; begun: Begun }>();
  const needGit = async (cwd: string): Promise<Project> => {
    const p = await projects.get(cwd);
    if (!p) throw new CliError(GIT_MISSING_GUIDANCE, 1, "conflict", "git-missing");
    return p;
  };
  return {
    "changes.list": async (args) => {
      const cwd = str(args, "cwd");
      const limit = (args as { limit?: unknown }).limit ?? LIST_DEFAULT;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) throw new CliError(`limit must be an integer from 1 to ${LIST_MAX}`);
      const before = opt<string>(args, "before", "string");
      const p = await projects.get(cwd);
      if (!p) return { available: false, reason: "git-missing", guidance: GIT_MISSING_GUIDANCE };
      return { available: true, ...pageOf(p.rows(), limit, before) };
    },
    "changes.diff": async (args) => {
      const [cwd, entryId, path] = [str(args, "cwd"), str(args, "entryId"), str(args, "path")];
      const p = await needGit(cwd);
      const row = closedRow(p, entryId, "diff");
      const file = row.files.find((f) => f.path === path);
      if (!file) throw new CliError(`changes: entry ${entryId} has no file ${path}`, 1, "not_found");
      const [b, a] = file.binary ? [{ kind: "binary" as const }, { kind: "binary" as const }] : await Promise.all([p.shadow.blob(row.before!, path), p.shadow.blob(row.after!, path)]);
      const side = (x: typeof a) => (x.kind === "text" ? x.text : null);
      return { path, status: file.status, before: side(b), after: side(a), binary: file.binary || a.kind === "binary" || b.kind === "binary", tooLarge: a.kind === "big" || b.kind === "big" } satisfies ChangeDiff;
    },
    "changes.undo": async (args) => {
      const [cwd, entryId, by] = [str(args, "cwd"), str(args, "entryId"), str(args, "by")];
      return undoEntry(await needGit(cwd), { entryId, by, path: opt<string>(args, "path", "string"), force: opt<boolean>(args, "force", "boolean") });
    },
    "changes.mark": async (args) => {
      const [cwd, id] = [str(args, "cwd"), str(args, "id")];
      const phase = (args as { phase?: unknown }).phase;
      if (phase !== "before" && phase !== "after") throw new CliError('phase must be "before" or "after"');
      const label = opt<string>(args, "label", "string");
      const p = await projects.get(cwd);
      if (!p) return { tracked: false };
      const key = `${p.shadow.root}\0${id}`;
      try {
        if (phase === "before") {
          const meta = { id, kind: "manual" as const, managerId: null, turnId: null, ...(label ? { label } : {}) };
          const snap = p.begin(meta);
          snap.catch((err: unknown) => log(`changes.mark before ${id}: late snapshot failed: ${(err as Error).message}`)); // a late failure must not go unhandled
          let timer: Timer | undefined;
          const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), beforeWaitMs)));
          const begun = await Promise.race([snap, late]);
          clearTimeout(timer);
          if (!begun) {
            p.untracked(meta);
            return { tracked: false };
          }
          p.open(begun);
          marks.set(key, { project: p, begun });
          return { tracked: true };
        }
        const m = marks.get(key);
        if (!m) return { tracked: false };
        marks.delete(key);
        const entry = await p.finish(m.begun);
        return { tracked: entry.state === "done", entry };
      } catch (err) {
        log(`changes.mark ${phase} ${id}: ${(err as Error).message}`); // best effort: the write it brackets goes on
        return { tracked: false };
      }
    },
  };
}
