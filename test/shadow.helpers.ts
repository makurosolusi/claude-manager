import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Projects } from "../src/host/shadow.project.ts";
import { changesHandlers } from "../src/host/host.changes.verbs.ts";
import type { HostArgs, HostResult } from "../src/host/host.types.ts";

/** A fresh project folder under the temp home with the given files. */
export function makeProject(home: string, name: string, files: Record<string, string> = {}): string {
  const root = join(home, name);
  mkdirSync(root, { recursive: true });
  for (const [p, c] of Object.entries(files)) put(root, p, c);
  return root;
}
export function put(root: string, rel: string, content: string | Uint8Array): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

/** Projects stored under the temp home, plus the verbs on them. */
export function setup(home: string) {
  const projects = new Projects({ home: join(home, "ws-store") });
  const verbs = changesHandlers(projects, () => undefined);
  const call = <V extends "changes.list" | "changes.diff" | "changes.undo" | "changes.mark">(verb: V, args: HostArgs<V>) =>
    (verbs[verb] as (a: HostArgs<V>, c: never) => Promise<HostResult<V>>)(args, {} as never);
  return { projects, call };
}
