import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import type { DriveVerbs } from "./drive.types.ts";
import { centralOnly, driveVerbs, type DriveDeps } from "./host.drive.ts";
import type { HostEvent } from "./host.event.types.ts";
import { personName } from "./manager.people.ts";

// `ui.show`: a manager offers to show the owner a spot on the dashboard he has open. The host broadcasts a `show` event to every
// subscriber; the dashboard server passes it to owner tabs only, and the tab asks first: nothing moves until the owner clicks.
// `ui.drive` (host.drive.ts) rides along here, so host.wiring.ts needs no change; the verb list is SHOW_VERBS in drive.types.ts.

export interface ShowVerbs extends DriveVerbs {
  /** `path` is a dashboard hash route ("/settings/notifications"); `focus` an element id on it. `managerId` = who offers (rate-limited per id). */
  "ui.show": { args: { path: string; focus?: string; label: string; managerId?: string }; result: { delivered: number } };
}

/** A dashboard hash route: lower-case segments only, so never an external URL. */
export const SHOW_PATH_RE = /^\/[a-z0-9/_-]*$/;
const PATH_MAX = 200;
/** An element id on the page. */
export const SHOW_FOCUS_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
export const SHOW_LABEL_MAX = 120;
/** At most one offer per manager in this window. */
export const SHOW_INTERVAL_MS = 5000;

export interface ShowDeps extends Pick<DriveDeps, "audit" | "timeoutMs" | "log" | "list"> {
  emit: (e: HostEvent) => void;
  /** How many dashboard servers have an owner tab open (they hold the host-wide feed). */
  tabs: () => number;
  /** The manager's display name, for "<name> wants to show you". */
  nameOf: (managerId: string) => string | undefined;
  now?: () => number;
}

/** Checks the args; throws a CliError (400) naming the bad one. */
export function showArgs(a: { path?: unknown; focus?: unknown; label?: unknown }): { path: string; focus?: string; label: string } {
  const path = a.path;
  if (typeof path !== "string" || path.length > PATH_MAX || !SHOW_PATH_RE.test(path) || path.startsWith("//")) {
    throw new CliError(`ui.show: path must be a dashboard route like /settings/notifications (lower-case letters, digits, / _ -; at most ${PATH_MAX} characters)`);
  }
  if (a.focus !== undefined && (typeof a.focus !== "string" || !SHOW_FOCUS_RE.test(a.focus))) throw new CliError("ui.show: focus must be an element id (letters, digits, _ . : -; at most 100 characters)");
  const label = typeof a.label === "string" ? a.label.replace(/\s+/g, " ").trim() : "";
  if (!label || label.length > SHOW_LABEL_MAX) throw new CliError(`ui.show: label must be 1 to ${SHOW_LABEL_MAX} characters`);
  return { path, ...(a.focus ? { focus: a.focus as string } : {}), label: maskText(label, { prose: true }).text };
}

/** The `ui.show` handler, plus `ui.drive` and `ui.drive.done`. */
export function showVerbs(d: ShowDeps) {
  const now = d.now ?? Date.now;
  const last = new Map<string, number>();
  return {
    ...driveVerbs(d),
    "ui.show": (args: ShowVerbs["ui.show"]["args"]): ShowVerbs["ui.show"]["result"] => {
      const notCentral = centralOnly(args.managerId, d.list, "ui.show");
      if (notCentral) throw notCentral;
      const ok = showArgs(args);
      const key = args.managerId ?? "cli";
      const at = now();
      const wait = (last.get(key) ?? -Infinity) + SHOW_INTERVAL_MS - at;
      if (wait > 0) throw new CliError(`ui.show: one offer per ${SHOW_INTERVAL_MS / 1000} s; try again in ${Math.ceil(wait / 1000)} s`, 1, "conflict");
      last.set(key, at);
      const delivered = d.tabs();
      if (!delivered) return { delivered: 0 };
      const by = personName((args.managerId && d.nameOf(args.managerId)) || "") || "A manager";
      d.emit({ type: "show", id: crypto.randomUUID(), ...ok, by, at });
      return { delivered };
    },
  };
}
