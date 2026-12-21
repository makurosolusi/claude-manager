import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { DRIVE_PLAN_MAX, driveHostWaitMs, type DriveArgs, type DriveResult, type DriveSnapshot } from "../host/drive.types.ts";
import { hostCall } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall } from "../host/host.types.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager drive look|back|undo [--json]
       claude-manager drive go <path> [--label <text>] [--json]
       claude-manager drive point <ref> [--text <words>] [--row <label> --col <header>] [--label <text>] [--json]
       claude-manager drive open|click <ref> [--label <text>] [--json]
       claude-manager drive scroll <dir> [--json]
       claude-manager drive set <ref> true|false [--label <text>] [--json]
       claude-manager drive type <ref> <text> [--label <text>] [--json]
       claude-manager drive plan '<steps as JSON>' [--json]

Drive the dashboard tab the owner has open: the page moves with a visible cursor, and he can Undo or Stop it.
Start with look, then use refs from its snapshot (a spot id or role:Label). Every op prints a fresh snapshot.
  look             what the tab shows now; back goes back one page, undo undoes the last op
  go <path>        open a dashboard route, e.g. /settings/voice
  point <ref>      point at something; open opens a fold, tab or menu; click clicks a button or link
  scroll <dir>     up, down, top or bottom
  set <ref> true   turn a switch on or off (true/false); for a list, give the option instead
  type <ref> <t>   write text into a textbox (replaces what is there; undo puts it back)
  plan '<steps>'   up to ${DRIVE_PLAN_MAX} ops as a JSON list; the owner presses Run once (look, go, point, scroll and open
                   alone run at once); stops at the first error and prints each step's result
  --text <words>   point: highlight these words inside the target
  --row, --col     point: the table cell at this row label and column header inside the target
  --label <text>   what you are doing, shown to the owner (never the typed text)
  --json           print the full result

Click, set and type on owner-only things (protection, budget, secrets, approvals, delete, password or key fields and
similar) are refused: the owner does those himself. Exit 1 when the op was not done (no tab, refused, timeout, ...).

Examples:
  claude-manager drive look
  claude-manager drive go /settings/voice --label "opened the voice settings"
  claude-manager drive open "tab:Voice"
  claude-manager drive point "spot:costs" --text "this month"
  claude-manager drive plan '[{"op":"go","path":"/notes"},{"op":"type","target":"textbox:Search","value":"voice"}]'`;

/** Seams for tests: the host and the output. */
export interface DriveCmdDeps {
  call?: (req: HostCall) => Promise<unknown>;
  env?: Record<string, string | undefined>;
  out?: (text: string) => void;
}

const ARITY: Record<string, string[]> = { look: [], go: ["path"], point: ["target"], scroll: ["dir"], open: ["target"], click: ["target"], set: ["target", "value"], back: [], undo: [], type: ["target", "value"], plan: ["steps"] };

/** The plan's steps from their JSON text (the host checks each step's fields). */
function stepsOf(text: string): unknown[] {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (err) {
    throw new CliError(`drive plan: the steps are not JSON (${(err as Error).message})\n${USAGE}`, 2);
  }
  if (!Array.isArray(v)) throw new CliError(`drive plan: the steps must be a JSON list of ops\n${USAGE}`, 2);
  return v;
}

/** One line per snapshot item: `ref  role  label  [state] [owner only]`. */
function snapshotText(s: DriveSnapshot): string {
  const lines = [`${s.title} (${s.route})`, ...s.dialogs.map((d) => `dialog: ${d}`)];
  for (const i of s.items) lines.push(`  ${i.ref}  ${i.role}  ${i.label}${i.state ? `  [${i.state}]` : ""}${i.locked ? "  [owner only]" : ""}`);
  if (s.more) lines.push(`  ... ${s.more} more`);
  return lines.join("\n");
}

export async function runDrive(args: string[], d: DriveCmdDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args, options: { label: { type: "string" }, json: { type: "boolean" }, text: { type: "string" }, row: { type: "string" }, col: { type: "string" } }, allowPositionals: true,
  });
  const [op, ...rest] = positionals;
  const fields = op !== undefined ? ARITY[op] : undefined;
  if (!fields) throw new CliError(`an op is required (${Object.keys(ARITY).join(", ")})\n${USAGE}`, 2);
  if (rest.length !== fields.length) throw new CliError(`drive ${op} takes ${fields.length ? fields.map((f) => `<${f}>`).join(" ") : "no arguments"}\n${USAGE}`, 2);
  const req: Record<string, unknown> = { op };
  const bool = (s: string | undefined) => op === "set" && (s === "true" || s === "false");
  fields.forEach((f, i) => (req[f] = f === "steps" ? stepsOf(rest[i]!) : bool(rest[i]) ? rest[i] === "true" : rest[i]));
  if (values.label) req.label = values.label;
  if (values.text !== undefined) req.text = values.text;
  if (values.row !== undefined || values.col !== undefined) req.cell = { row: values.row, col: values.col };
  const managerId = (d.env ?? process.env)[HOST_SESSION_ENV];
  if (managerId) req.managerId = managerId;
  const call = d.call ?? ((r: HostCall) => hostCall(r, { timeoutMs: driveHostWaitMs(req as unknown as DriveArgs) }));
  const res = (await call({ verb: "ui.drive", args: req as unknown as DriveArgs })) as DriveResult;
  const out = d.out ?? ((t: string) => void process.stdout.write(t));
  if (values.json) out(`${JSON.stringify(res, null, 2)}\n`);
  else {
    const head = res.ok ? (res.done ?? "done") : `not done: ${res.error ?? "error"}${res.detail ? ` (${res.detail})` : ""}`;
    const steps = (res.steps ?? []).map((s, i) => `  ${i + 1}. ${s.op}: ${s.ok ? (s.done ?? "done") : `not done: ${s.error ?? "error"}${s.detail ? ` (${s.detail})` : ""}`}\n`).join("");
    out(`${head}${res.undoable ? " (undoable)" : ""}\n${steps}${res.snapshot ? `${snapshotText(res.snapshot)}\n` : ""}`);
  }
  return res.ok ? 0 : 1;
}

export const driveCommand: Command = {
  name: "drive",
  summary: "Drive the owner's open dashboard tab (look, go, point, click, ...)",
  usage: USAGE,
  run: (args) => runDrive(args),
};
