import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import type { DriveArgs, DriveResult, DriveSnapshot } from "../host/drive.types.ts";
import { hostCall } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall } from "../host/host.types.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager drive look|back|undo [--json]
       claude-manager drive go <path> [--label <text>] [--json]
       claude-manager drive point|open|click <ref> [--label <text>] [--json]
       claude-manager drive scroll <dir> [--json]
       claude-manager drive set <ref> true|false [--label <text>] [--json]

Drive the dashboard tab the owner has open: the page moves with a visible cursor, and he can Undo or Stop it.
Start with look, then use refs from its snapshot (a spot id or role:Label). Every op prints a fresh snapshot.
  look             what the tab shows now; back goes back one page, undo undoes the last op
  go <path>        open a dashboard route, e.g. /settings/voice
  point <ref>      point at something; open opens a fold, tab or menu; click clicks a button or link
  scroll <dir>     up, down, top or bottom
  set <ref> true   turn a switch on or off (true/false); for a list, give the option instead
  --label <text>   what you are doing, shown to the owner
  --json           print the full result

Click and set on owner-only things (protection, budget, secrets, approvals, delete and similar) are refused: the owner
clicks those himself. Exit 1 when the op was not done (no tab, refused, timeout, ...).

Examples:
  claude-manager drive look
  claude-manager drive go /settings/voice --label "opened the voice settings"
  claude-manager drive open "tab:Voice"`;

/** Seams for tests: the host and the output. */
export interface DriveCmdDeps {
  call?: (req: HostCall) => Promise<unknown>;
  env?: Record<string, string | undefined>;
  out?: (text: string) => void;
}

const ARITY: Record<string, string[]> = { look: [], go: ["path"], point: ["target"], scroll: ["dir"], open: ["target"], click: ["target"], set: ["target", "value"], back: [], undo: [] };

/** One line per snapshot item: `ref  role  label  [state] [owner only]`. */
function snapshotText(s: DriveSnapshot): string {
  const lines = [`${s.title} (${s.route})`, ...s.dialogs.map((d) => `dialog: ${d}`)];
  for (const i of s.items) lines.push(`  ${i.ref}  ${i.role}  ${i.label}${i.state ? `  [${i.state}]` : ""}${i.locked ? "  [owner only]" : ""}`);
  if (s.more) lines.push(`  ... ${s.more} more`);
  return lines.join("\n");
}

export async function runDrive(args: string[], d: DriveCmdDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { label: { type: "string" }, json: { type: "boolean" } }, allowPositionals: true });
  const [op, ...rest] = positionals;
  const fields = op !== undefined ? ARITY[op] : undefined;
  if (!fields) throw new CliError(`an op is required (${Object.keys(ARITY).join(", ")})\n${USAGE}`, 2);
  if (rest.length !== fields.length) throw new CliError(`drive ${op} takes ${fields.length ? fields.map((f) => `<${f}>`).join(" ") : "no arguments"}\n${USAGE}`, 2);
  const req: Record<string, unknown> = { op };
  fields.forEach((f, i) => (req[f] = f === "value" && (rest[i] === "true" || rest[i] === "false") ? rest[i] === "true" : rest[i]));
  if (values.label) req.label = values.label;
  const managerId = (d.env ?? process.env)[HOST_SESSION_ENV];
  if (managerId) req.managerId = managerId;
  const res = (await (d.call ?? hostCall)({ verb: "ui.drive", args: req as unknown as DriveArgs })) as DriveResult;
  const out = d.out ?? ((t: string) => void process.stdout.write(t));
  if (values.json) out(`${JSON.stringify(res, null, 2)}\n`);
  else {
    const head = res.ok ? (res.done ?? "done") : `not done: ${res.error ?? "error"}${res.detail ? ` (${res.detail})` : ""}`;
    out(`${head}${res.undoable ? " (undoable)" : ""}\n${res.snapshot ? `${snapshotText(res.snapshot)}\n` : ""}`);
  }
  return res.ok ? 0 : 1;
}

export const driveCommand: Command = {
  name: "drive",
  summary: "Drive the owner's open dashboard tab (look, go, point, click, ...)",
  usage: USAGE,
  run: (args) => runDrive(args),
};
