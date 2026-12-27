import { hostname } from "node:os";
import { basename } from "node:path";
import { cleanPart, type PeerIdentity } from "../control/peer.identity.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { backfillCallNames } from "./manager.animals.ts";
import { personName } from "./manager.people.ts";
import type { ManagerRecord } from "./manager.record.ts";
import { projectRootOf } from "./pins.ts";

// A manager's permanent identity label, "<machine> · <project folder>", unique on this machine ("office · shop 2").
// It is not the owner's `name` (rename) nor the chat `title`: those stay free to change; the label never does.

const SEP = " · ";
/** The label part of the owner's own terminal (no manager session): "<machine> · terminal". */
export const TERMINAL = "terminal";

/** This computer as other machines know it: its node name when it is a node, else the short hostname (first DNS label). */
export function machineName(role = readRole(), host = hostname()): string {
  return cleanPart(role?.nodeName ?? "") || cleanPart(host.split(".")[0]) || "this-machine";
}

/** The project folder part of a label: the repo root's folder name. */
export const projectPart = (cwd: string): string => cleanPart(basename(projectRootOf(cwd))) || "project";

/** "You are <name>, machine <machine>, project <project>.": a manager's own name (and the one before it) and place, so its owner-facing texts need not repeat them. */
export const identityLine = (who: { name?: string; callName?: string; aliases?: string[]; cwd: string }, machine = machineName()): string => {
  const project = projectPart(who.cwd);
  const former = who.aliases?.at(-1);
  const me = who.callName ? `${personName(who.callName)} (${who.callName}@${project})${former ? `, formerly ${personName(former)}` : ""}` : who.name?.trim() || project;
  return `You are ${me}, machine ${machine}, project ${project}.`;
};

/** "<machine> · <folder>", then " 2", " 3"... until no label in `taken` has it. */
export function uniqueLabel(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

/** The label a new manager in `cwd` gets among `managers`. */
export const labelFor = (cwd: string, managers: readonly Pick<ManagerRecord, "label">[], machine = machineName()): string =>
  uniqueLabel(`${machine}${SEP}${projectPart(cwd)}`, new Set(managers.map((m) => m.label).filter((l): l is string => !!l)));

/** Gives every record without a label (and without a call name) one, oldest first so the first of a project keeps the plain label. Idempotent; returns how many labels it set. */
export function backfillLabels(managers: ManagerRecord[], machine = machineName()): number {
  let n = 0;
  for (const m of [...managers].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))) {
    if (m.label || typeof m.cwd !== "string") continue; // a rebuilt record may lack its cwd: it gets a label once it has one
    m.label = labelFor(m.cwd, managers, machine);
    n++;
  }
  backfillCallNames(managers); // the same load gives records made before call names one
  return n;
}

/** Who this process speaks for on another machine: the host record of `managerId` when there is one, else a label made from `cwd` ("terminal" without a session). */
export function selfIdentity(managerId: string | null, cwd: string, managers: readonly Pick<ManagerRecord, "id" | "label">[], machine = machineName()): PeerIdentity {
  const rec = managerId ? managers.find((m) => m.id === managerId) : undefined;
  const project = projectPart(cwd);
  // No manager session (the owner's terminal): its own label, so it never reads as that project's manager.
  const label = rec?.label ?? `${machine}${SEP}${managerId ? project : TERMINAL}`;
  return { label, machine, project, ...(managerId ? { managerId } : {}) };
}
