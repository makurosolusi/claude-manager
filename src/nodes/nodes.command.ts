import { parseArgs } from "node:util";
import { createInterface } from "node:readline";
import pkg from "../../package.json" with { type: "json" };
import type { Command } from "../commands/command.types.ts";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { projectRootOf } from "../host/pins.ts";
import { callerIdentity } from "../host/manager.label.self.ts";
import { follow } from "./nodes.follow.ts";
import { hostLink } from "./nodes.follow.link.ts";
import { LAPTOP_USAGE } from "./nodes.laptop.ts";
import { openNodesDb } from "./nodes.db.ts";
import { appendReport, bodyCutNote, readSince } from "./nodes.outbox.ts";
import { joinRole, leaveRole, readRole, setUnattended } from "./nodes.role.ts";
import { BATCH_MAX, KINDS, PROTOCOL } from "./nodes.types.ts";
import { PEER_USAGE, runRouted } from "./nodes.peer.route.ts";
import { LABEL_USAGE, runLabel } from "./nodes.label.command.ts";
import { FEEDBACK_TOKEN_USAGE, FEEDBACK_URL_USAGE, runFeedbackToken, runFeedbackUrl } from "./nodes.feedback.command.ts";
import { CLAUDE_UPDATE_USAGE, runNodeClaudeUpdate } from "./nodes.claude.command.ts";
import { TELEGRAM_LINK_USAGE, runTelegramLink, runTelegramUnlink } from "./nodes.telegram.command.ts";
import { doneGate } from "../verify/verify.gate.ts";
import { managersLine } from "./nodes.managers.ts";
import { nodeStatus } from "./nodes.status.ts";

const NODE_USAGE = `Usage: claude-manager nodes <subcommand>

On a node:
  nodes report --kind <${KINDS.join("|")}> --title <t> [--body <text>] [--ref <r>]... [--thread <id>] [--milestone] [--telegram <2-4 lines for the owner>] [--json]
      Milestones only: a short title, a body of at most 3 lines (800 characters), progress at most every 30 min unless --milestone.
${PEER_USAGE}
  nodes outbox [--since <n>] [--instance <id>] [--principal <id>] [--follow] [--json]
  nodes status [--json]
  nodes join --name <name> --principal <id> --principal-name <name>   (owner only)
  nodes leave --principal <id>                                        (owner only)
  nodes attended on|off                                               (owner only)
      A node is unattended by default: nobody answers prompts here, so managers decide or queue them. "attended on" says a person sits at this machine.\n${LABEL_USAGE}\n${FEEDBACK_TOKEN_USAGE}\n${FEEDBACK_URL_USAGE}\n${CLAUDE_UPDATE_USAGE}\n${TELEGRAM_LINK_USAGE}\n`;
const USAGE = `${NODE_USAGE}\nOn the laptop:\n${LAPTOP_USAGE}`;
const NODE_VERBS = new Set(["report", "outbox", "status", "join", "leave", "attended", "label", "feedback-token", "feedback-url", "claude-update", "telegram-link", "telegram-unlink"]);

const OPTIONS = {
  kind: { type: "string" }, title: { type: "string" }, body: { type: "string" }, ref: { type: "string", multiple: true }, thread: { type: "string" }, telegram: { type: "string" }, milestone: { type: "boolean", default: false },
  since: { type: "string" }, instance: { type: "string" }, principal: { type: "string" }, follow: { type: "boolean", default: false },
  json: { type: "boolean", default: false }, name: { type: "string" }, "principal-name": { type: "string" },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

const out = (v: Values, data: unknown, text: string) => console.log(v.json ? JSON.stringify(data) : text);
const need = (v: string | undefined, flag: string): string => v ?? (() => { throw new CliError(`--${flag} is required\n${NODE_USAGE}`); })();
const ownerOnly = (what: string) => { if (callerOf().agent) throw new CliError(`nodes ${what} is owner-only: run it in your own terminal, not from a manager session`, 1, "conflict"); };
const roleOrFail = () => readRole() ?? (() => { throw new CliError("this machine is not a node (no role record); run `nodes join` first", 1, "conflict"); })();

function report(v: Values): number {
  roleOrFail();
  const db = openNodesDb();
  try {
    const caller = callerOf();
    if (v.kind === "done") { const refusal = doneGate(caller.id, `${v.title ?? ""}\n${v.body ?? ""}`); if (refusal) throw new CliError(refusal, 1, "conflict"); }
    const { label } = callerIdentity(caller.id, process.cwd(), "nodes report");
    const item = appendReport(db, { kind: need(v.kind, "kind"), title: need(v.title, "title"), body: v.body, refs: v.ref, thread: v.thread, telegram: v.telegram, milestone: v.milestone, managerId: caller.id ?? undefined, project: projectRootOf(process.cwd()), label });
    const note = bodyCutNote(v.body);
    out(v, item, `Reported ${item.kind} ${item.id}${note ? ` (${note})` : ""}`);
  } finally {
    db.close();
  }
  return 0;
}

async function outbox(v: Values): Promise<number> {
  roleOrFail();
  const since = v.since === undefined ? 0 : Number(v.since);
  if (!Number.isInteger(since) || since < 0) throw new CliError(`invalid --since ${JSON.stringify(v.since)}: expected a rowid`);
  const db = openNodesDb();
  try {
    if (v.follow) {
      const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
      await follow(db, { since, instance: v.instance, principalId: v.principal, role: readRole() }, {
        write: (line) => void process.stdout.write(line, (err) => err && lines.return?.()),
        stdin: { [Symbol.asyncIterator]: () => lines }, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        link: callerOf().agent ? undefined : hostLink(), // an agent must not speak for a laptop
      });
      return 0;
    }
    const env = readSince(db, { since, instance: v.instance, principalId: v.principal, limit: BATCH_MAX });
    out(v, env, env.items.map((i) => `${i.rowid}  ${i.kind.padEnd(8)} ${i.title}`).join("\n") || "No reports.");
  } finally {
    db.close();
  }
  return 0;
}

async function status(v: Values): Promise<number> {
  const role = readRole();
  const { data, total, undelivered } = await nodeStatus(role);
  out(v, data, `${role ? `Node ${role.nodeName}` : "Not a node"} · protocol ${PROTOCOL} · v${pkg.version}\nOutbox: ${total} reports, ${undelivered} undelivered · host ${data.hostRunning ? "running" : "stopped"} · Claude ${data.claudeSignedIn === null ? "sign-in unknown" : data.claudeSignedIn ? "signed in" : "not signed in"}\n${managersLine(data.managers)}`);
  return 0;
}

function join(v: Values): number {
  ownerOnly("join");
  // Create nodes.db (WAL, schema) before role.json exists: every node-side opener waits for the role, so they never race
  // on a fresh file, where SQLite fails the WAL switch with "database is locked" instead of waiting out busy_timeout.
  openNodesDb().close();
  const role = joinRole(need(v.name, "name"), { id: need(v.principal, "principal"), name: need(v["principal-name"], "principal-name") });
  out(v, role, `Joined as node ${role.nodeName}; principals: ${role.principals.map((p) => p.name).join(", ")}`);
  return 0;
}

function leave(v: Values): number {
  ownerOnly("leave");
  const id = need(v.principal, "principal");
  if (!leaveRole(id)) throw new CliError(`principal ${id} is not listed on this node`);
  out(v, { left: id }, `Principal ${id} removed.`);
  return 0;
}

function attended(positionals: string[]): number {
  ownerOnly("attended");
  const [state, extra] = positionals;
  if ((state !== "on" && state !== "off") || extra !== undefined) throw new CliError(`nodes attended: expected "on" or "off"\n${NODE_USAGE}`);
  setUnattended(state === "off");
  console.log(state === "on" ? "Attended: prompts of managers on this node wait for you again." : "Unattended: managers on this node decide or queue every prompt; blockers go out with nodes report --kind blocker.");
  return 0;
}

async function run(args: string[]): Promise<number> {
  const [verb, ...rest] = args;
  if (!verb || verb === "help" || verb === "--help") return console.log(USAGE), 0;
  if (process.platform === "win32") throw new CliError("nodes: not supported on Windows yet");
  const routed = runRouted(verb, rest); if (routed) return routed;
  if (!NODE_VERBS.has(verb)) throw new CliError(`unknown nodes subcommand "${verb}"\n${USAGE}`);
  const { values, positionals } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
  switch (verb) {
    case "report": return report(values);
    case "outbox": return outbox(values);
    case "status": return status(values);
    case "join": return join(values);
    case "attended": return attended(positionals);
    case "label": return ownerOnly("label"), runLabel(positionals, values.json);
    case "feedback-token": return runFeedbackToken(positionals);
    case "feedback-url": return runFeedbackUrl(positionals);
    case "claude-update": return runNodeClaudeUpdate(positionals);
    case "telegram-link": return runTelegramLink(positionals);
    case "telegram-unlink": return runTelegramUnlink(positionals);
    default: return leave(values);
  }
}

export const nodesCommand: Command = {
  name: "nodes",
  summary: "Report from a node to the laptop manager, and manage nodes from the laptop",
  usage: USAGE,
  run,
};
