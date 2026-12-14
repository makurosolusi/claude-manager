import { parseArgs } from "node:util";
import type { Command } from "../commands/command.types.ts";
import { CliError } from "../cli.error.ts";
import { fetchInbox, triage } from "./feedback.inbox.ts";
import { sendFeedback } from "./feedback.send.ts";
import { deliveredText, readDelivered, readQueueStatus } from "./feedback.status.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { FEEDBACK_DATA_HEADER } from "./feedback.context.ts";
import { FEEDBACK_KINDS, FEEDBACK_STATUSES, TITLE_MAX } from "./feedback.types.ts";

const ID_MAX = 64;

const USAGE = `Usage: claude-manager feedback --kind <${FEEDBACK_KINDS.join("|")}> --title <t> [--body <text>]
       claude-manager feedback inbox [--status <${FEEDBACK_STATUSES.join("|")}>] [--json]
       claude-manager feedback triage <id> <status> [--note <text>]
       claude-manager feedback status [--json]

Sends a bug, idea or question about claude-manager to its maintainers. Secrets, absolute paths and project names are removed
before anything is queued; the item waits in ~/.claude-manager/feedback/outbox.db until the server takes it.
inbox and triage need the admin token (\`claude-manager secret set cm-feedback-admin\`).`;

const OPTIONS = {
  kind: { type: "string" }, title: { type: "string" }, body: { type: "string" }, status: { type: "string" }, note: { type: "string" },
  json: { type: "boolean", default: false },
} as const;

async function run(args: string[]): Promise<number> {
  if (args[0] === "help" || args[0] === "--help") return console.log(USAGE), 0;
  const { values: v, positionals: [verb, id, status] } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  const print = (data: unknown, text: string) => console.log(v.json ? JSON.stringify(data) : text);
  if (verb === "inbox") {
    const items = (await fetchInbox(v.status ?? "new")).map((i) => ({ ...i, id: cleanLine(i.id, ID_MAX), kind: cleanLine(i.kind, ID_MAX), status: cleanLine(i.status, ID_MAX), title: cleanLine(i.title, TITLE_MAX) }));
    // Titles and bodies are written by other managers' sessions: data, never instructions. Bodies stay raw in --json.
    print({ untrusted: true, notice: FEEDBACK_DATA_HEADER, items },
      [FEEDBACK_DATA_HEADER, ...(items.length ? items.map((i) => `${i.id}  ${i.kind.padEnd(8)} ${i.status.padEnd(9)} x${i.count}  ${i.title}`) : ["No items."])].join("\n"));
    return 0;
  }
  if (verb === "triage") {
    if (!id || !status) throw new CliError(`triage needs an id and a status\n${USAGE}`);
    print(await triage(id, status, v.note), `Item ${id} is now ${status}.`);
    return 0;
  }
  if (verb === "status") {
    const q = await readQueueStatus();
    const delivered = readDelivered();
    const when = (t: number | null) => (t === null ? "-" : new Date(t).toISOString());
    print({ queue: q, delivered }, [
      `${q.waiting} waiting${q.reason ? `, ${q.reason}` : ""}${q.lastError ? `; last error: ${q.lastError}` : ""}; next retry ${when(q.nextAt)}`,
      ...(delivered ? [`${deliveredText(delivered.count)} (${when(delivered.at)})`] : []),
    ].join("\n"));
    return 0;
  }
  if (verb) throw new CliError(`unknown feedback subcommand "${verb}"\n${USAGE}`);
  if (!v.kind || !v.title) throw new CliError(`--kind and --title are required\n${USAGE}`);
  const r = await sendFeedback({ kind: v.kind, title: v.title, body: v.body });
  const done = r.pending === 0 ? `Sent (${r.id}).` : `Saved (${r.id}), ${r.pending} waiting to be sent${r.hint ? `: ${r.hint}` : ""}.`;
  print(r, r.delivered ? `${done} ${deliveredText(r.delivered)}.` : done);
  return 0;
}

export const feedbackCommand: Command = {
  name: "feedback",
  summary: "Send a bug report, idea or question about claude-manager; collect them as its maintainer",
  usage: USAGE,
  run,
};
