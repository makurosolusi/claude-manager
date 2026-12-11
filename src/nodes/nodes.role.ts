import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { nodesDir } from "./nodes.paths.ts";
import { PROTOCOL, type RoleRecord } from "./nodes.types.ts";

/** Path of the role file that marks this machine as a node. */
export const roleFile = () => join(nodesDir(), "role.json");

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
let warned = false;

const valid = (r: unknown): r is RoleRecord => {
  const x = r as RoleRecord;
  return !!x && x.role === "node" && typeof x.nodeName === "string" && Array.isArray(x.principals)
    && x.principals.every((p) => p && typeof p.id === "string" && typeof p.name === "string");
};

/** This machine's role record; null when absent or broken (a broken file is logged once, never thrown). */
export function readRole(): RoleRecord | null {
  const path = roleFile();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" && !warned) {
      warned = true;
      console.error(`nodes: cannot read ${path}: ${(err as Error).message}`);
    }
    return null;
  }
  try {
    const role = JSON.parse(text) as unknown;
    if (valid(role)) return role;
    throw new Error("not a node role record");
  } catch (err) {
    if (!warned) {
      warned = true;
      console.error(`nodes: ignoring ${path}: ${(err as Error).message}`);
    }
    return null;
  }
}

function write(role: RoleRecord): void {
  const path = roleFile();
  const tmp = `${path}.${process.pid}.${Bun.randomUUIDv7()}.tmp`;
  mkdirSync(nodesDir(), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(tmp, `${JSON.stringify(role, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new CliError(`write ${path}: ${(err as Error).message}`, 1, "server");
  }
}

/** Makes this machine a node named `nodeName` and lists `principal` as allowed to follow it (replaces the same id). */
export function joinRole(nodeName: string, principal: { id: string; name: string }, now = Date.now()): RoleRecord {
  if (!nodeName.trim()) throw new CliError("node name is required");
  if (!ID_RE.test(principal.id)) throw new CliError(`invalid principal id ${JSON.stringify(principal.id.slice(0, 60))}: expected 1-64 of A-Z a-z 0-9 _ -`);
  if (!principal.name.trim()) throw new CliError("principal name is required");
  const cur = readRole();
  const rest = (cur?.principals ?? []).filter((p) => p.id !== principal.id);
  const role: RoleRecord = {
    role: "node", nodeName: nodeName.trim(), protocol: PROTOCOL, principals: [...rest, { id: principal.id, name: principal.name.trim(), addedAt: now }],
    unattended: cur?.unattended ?? true, // a node has no person at its keyboard unless the owner says so
  };
  write(role);
  return role;
}

/** Removes one principal; deletes the role file when none is left. Returns whether the principal was listed. */
export function leaveRole(principalId: string): boolean {
  const cur = readRole();
  if (!cur?.principals.some((p) => p.id === principalId)) return false;
  const principals = cur.principals.filter((p) => p.id !== principalId);
  if (principals.length) write({ ...cur, principals });
  else rmSync(roleFile(), { force: true });
  return true;
}

/** True on a node machine nobody sits at: its managers' prompts are decided at once, as when the owner sleeps. A missing flag counts as unattended. */
export function isUnattended(): boolean {
  const role = readRole();
  if (!role) return existsSync(roleFile()); // a role file that cannot be read is still a node: fail toward not waiting on nobody (readRole logged it once)
  return role.unattended !== false;
}

/** Sets whether this node is unattended (`nodes attended off` = true); a CliError when this machine is not a node. */
export function setUnattended(unattended: boolean): RoleRecord {
  const cur = readRole();
  if (!cur) throw new CliError("this machine is not a node (no role record); run nodes join first");
  const role = { ...cur, unattended };
  write(role);
  return role;
}
