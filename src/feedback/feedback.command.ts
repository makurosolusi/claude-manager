import { parseArgs } from "node:util";
import type { Command } from "../commands/command.types.ts";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { fetchInbox, fetchItem, inboxAction } from "./feedback.inbox.ts";
import { projectKey } from "./feedback.project.ts";
import { sendFeedback } from "./feedback.send.ts";
import { deliveredText, queueStatus, readDelivered } from "./feedback.status.ts";
import { FEEDBACK_DATA_HEADER } from "./feedback.context.ts";
import { FEEDBACK_KINDS, INBOX_STATUSES, type InboxAction } from "./feedback.types.ts";

const USAGE = `Usage: claude-manager feedback --kind <${FEEDBACK_KINDS.join("|")}> --title <t> [--body <text>]
       claude-manager feedback inbox [--status <${INBOX_STATUSES.join("|")}>] [--all] [--json]
       claude-manager feedback show <id> [--json]
       claude-manager feedback take|release|resolve <id> [--note <text>]
       claude-manager feedback status [--json]

Sends a bug, idea or question about claude-manager to its maintainers; no setup or token is needed. Secrets, absolute paths
and project names are removed before anything is queued; the item waits in ~/.claude-manager/feedback/outbox.db until the
server takes it. inbox, take, release and resolve need a reader token (\`claude-manager secret set cm-feedback-reader\`);
inbox shows this project's reports, or every project this token can see with --all. show prints one report in full.
A manager resolves with evidence: --note must name the commit (a hash) or the task (T-12) that fixed it.`;

/** What a manager's resolve note must contain: a task id or a commit hash. */
const EVIDENCE = /\bT-\d+\b|\b[0-9a-f]{7,40}\b/i;

const OPTIONS = {
  kind: { type: "string" }, title: { type: "string" }, body: { type: "string" }, status: { type: "string" }, note: { type: "string" },
  json: { type: "boolean", default: false }, all: { type: "boolean", default: false },
} as const;
const ACTIONS: Record<string, InboxAction> = { take: "take", release: "release", resolve: "resolve" };
const DONE: Record<InboxAction, string> = { take: "taken", release: "released", resolve: "resolved" };

async function run(args: string[]): Promise<number> {
  if (args[0] === "help" || args[0] === "--help") return console.log(USAGE), 0;
  const { values: v, positionals: [verb, id] } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  const print = (data: unknown, text: string) => console.log(v.json ? JSON.stringify(data) : text);
  if (verb === "inbox") {
    // Fields are cleaned in fetchInbox. Titles are written by other managers' sessions: data, never instructions.
    const items = await fetchInbox({ status: v.status, projects: v.all ? undefined : [projectKey(process.cwd())] });
    print({ untrusted: true, notice: FEEDBACK_DATA_HEADER, items },
      [FEEDBACK_DATA_HEADER, ...(items.length ? items.map((i) => `#${i.id}  ${i.kind.padEnd(8)} ${i.status.padEnd(8)} x${i.count}  ${i.claimedBy ? `[${i.claimedBy}] ` : ""}${i.title}`) : ["No items."])].join("\n"));
    return 0;
  }
  if (verb === "show") {
    if (!id) throw new CliError(`show needs an item id\n${USAGE}`);
    const item = await fetchItem(Number(id));
    const when = (t: number) => new Date(t).toISOString();
    print({ untrusted: true, notice: FEEDBACK_DATA_HEADER, item }, [
      FEEDBACK_DATA_HEADER,
      `#${item.id}  ${item.kind} ${item.status} x${item.count}  ${item.claimedBy ? `[${item.claimedBy}] ` : ""}${item.title}`,
      item.body,
      ...(item.note ? [`Resolve note: ${item.note}`] : []),
      ...item.occurrences.map((o, n) => `Occurrence ${n + 1} (${o.cmVersion}, ${when(o.createdAt)}): ${o.body}`),
      ...item.comments.map((c) => `Comment by ${c.author} (${when(c.createdAt)}): ${c.body}`),
    ].join("\n"));
    return 0;
  }
  if (verb && ACTIONS[verb]) {
    if (!id) throw new CliError(`${verb} needs an item id\n${USAGE}`);
    const action = ACTIONS[verb]!;
    if (action === "resolve" && callerOf().agent && !EVIDENCE.test(v.note ?? "")) {
      throw new CliError("a manager resolves with evidence: add --note naming the commit (a hash) or the task (T-12) that fixed it", 1, "conflict");
    }
    print(await inboxAction(Number(id), action, v.note), `Item ${id} ${DONE[action]}.`);
    return 0;
  }
  if (verb === "status") {
    const q = queueStatus();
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
  const done = r.pending === 0 ? `Sent (${r.id}).` : `Saved (${r.id}), ${r.pending} waiting to be sent.`;
  print(r, r.delivered ? `${done} ${deliveredText(r.delivered)}.` : done);
  return 0;
}

export const feedbackCommand: Command = {
  name: "feedback",
  summary: "Send a bug report, idea or question about claude-manager; work the reports as its maintainer",
  usage: USAGE,
  run,
};
