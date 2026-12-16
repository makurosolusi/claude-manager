import type { Database } from "bun:sqlite";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import { parseTimeout } from "../commands/managers.drive.ts";
import { callerOf } from "../control/control.caller.ts";
import { headerTrusted, parseIdentity, cleanLabel, cleanPart } from "../control/peer.identity.ts";
import { callerIdentity } from "../host/manager.label.self.ts";
import { projectRootOf } from "../host/pins.ts";
import { openNodesDb } from "./nodes.db.ts";
import { appendReport } from "./nodes.outbox.ts";
import { readRole } from "./nodes.role.ts";
import { cleanLine } from "./nodes.text.ts";
import { BODY_MAX, THREAD_ID_RE, TITLE_MAX } from "./nodes.types.ts";
import { DATA_NOTE, EXIT_WAIT_TIMEOUT, WAIT_POLL_MS } from "./nodes.reply.command.ts";
import { dropPending, offer } from "./nodes.wake.gate.ts";

/** Wake-gate peer name for everything that comes from the laptop. */
const LAPTOP_PEER = "laptop";
const DEFAULT_WAIT_MS = 30 * 60_000;
const MANAGER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ASK_USAGE = "nodes ask --title <t> --body <text> [--thread <id>] [--wait] [--timeout <duration>] [--json]";
const INBOUND_USAGE = "nodes inbound --thread <id> --reply-id <id> --title <t> --text <text> [--manager <id>] [--json]   (the laptop runs this over ssh)";

/** Seams for tests; the CLI passes none. */
export interface AskDeps { db?: Database; env?: NodeJS.ProcessEnv; tty?: boolean; now?: () => number; sleep?: (ms: number) => Promise<void>; out?: (l: string) => void; err?: (l: string) => void }
const ctx = (d: AskDeps) => ({
  now: d.now ?? Date.now, tty: d.tty ?? Boolean(process.stdin.isTTY || process.stdout.isTTY), env: d.env ?? process.env, sleep: d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))),
  out: d.out ?? ((l: string) => console.log(l)), err: d.err ?? ((l: string) => console.error(l)),
});
const needRole = () => readRole() ?? (() => { throw new CliError("this machine is not a node (no role record); run `nodes join` first", 1, "conflict"); })();
const withDb = async <T>(d: AskDeps, fn: (db: Database) => Promise<T> | T): Promise<T> => {
  const db = d.db ?? openNodesDb();
  try { return await fn(db); } finally { if (!d.db) db.close(); }
};

interface InboundRow { id: string; thread: string; managerId: string | null; fromLabel: string; machine: string; title: string; text: string; receivedAt: number }

/** The reply as shown to the manager that asked: laptop text, cut, and marked as data. */
const show = (r: InboundRow) => ({ id: r.id, thread: r.thread, from: r.fromLabel, machine: r.machine, title: r.title, text: r.text });

/** `nodes ask`: a report of kind ask (opens a thread, or continues `--thread`); with `--wait` returns the laptop's answer, exit 3 when none came in time. */
export async function runAsk(args: string[], deps: AskDeps = {}): Promise<number> {
  const { values } = parseArgs({ args, options: { title: { type: "string" }, body: { type: "string" }, thread: { type: "string" }, wait: { type: "boolean" }, timeout: { type: "string" }, json: { type: "boolean" } }, strict: true });
  if (!values.title?.trim()) throw new CliError(`nodes ask: --title is required.\n\nUsage: ${ASK_USAGE}`, 2);
  const timeoutMs = values.timeout === undefined ? DEFAULT_WAIT_MS : parseTimeout(values.timeout, "ask");
  needRole();
  const c = ctx(deps);
  const caller = callerOf(c.env);
  return withDb(deps, async (db) => {
    const asked = c.now();
    const { label } = callerIdentity(caller.id, process.cwd(), "nodes ask");
    const item = appendReport(db, { kind: "ask", title: values.title!, body: values.body, thread: values.thread, managerId: caller.id ?? undefined, project: projectRootOf(process.cwd()), label }, asked);
    const thread = item.thread ?? item.id;
    const sent = { id: item.id, thread };
    if (!values.wait) {
      c.out(values.json ? JSON.stringify(sent) : `Asked ${item.id} (thread ${thread}). The laptop's answer reaches you as a message.`);
      return 0;
    }
    const mine = db.query<InboundRow, [string, string | null, string | null, number]>(
      "SELECT * FROM inbound WHERE thread=? AND (managerId IS NULL OR ? IS NULL OR managerId=?) AND readAt IS NULL AND receivedAt>=? ORDER BY receivedAt LIMIT 1");
    const end = asked + timeoutMs;
    for (;;) {
      const hit = mine.get(thread, caller.id, caller.id, asked);
      if (hit) {
        db.run("UPDATE inbound SET readAt=? WHERE id=?", [c.now(), hit.id]);
        dropPending(db, LAPTOP_PEER, [hit.id]);
        c.out(values.json ? JSON.stringify({ ...sent, answered: true, untrusted: true, notice: DATA_NOTE, reply: show(hit) }) : `${DATA_NOTE}\nReply from "${hit.fromLabel}" on ${hit.machine}, thread ${thread}, re: "${hit.title}":\n${hit.text}`);
        return 0;
      }
      if (c.now() >= end) break;
      await c.sleep(WAIT_POLL_MS);
    }
    c.err(`nodes ask: no answer within ${Math.round(timeoutMs / 1000)}s; the question stays with the laptop`);
    if (values.json) c.out(JSON.stringify({ ...sent, answered: false }));
    return EXIT_WAIT_TIMEOUT;
  });
}

/** Several lines of laptop text as safe lines (escapes and control characters gone), secrets masked again, cut to the body limit. */
const cleanText = (s: string): string => maskText(s.split("\n").map((l) => cleanLine(l, BODY_MAX)).join("\n").trim(), { prose: true }).text.slice(0, BODY_MAX);

/**
 * `nodes inbound` (the laptop runs it over ssh): stores a reply for a node manager and offers it to the wake gate.
 * A local manager session may not call it, so a manager cannot forge a laptop reply to a sibling; a repeated reply id is ignored.
 */
export async function runInbound(args: string[], deps: AskDeps = {}): Promise<number> {
  const { values } = parseArgs({ args, options: { thread: { type: "string" }, "reply-id": { type: "string" }, title: { type: "string" }, text: { type: "string" }, manager: { type: "string" }, json: { type: "boolean" } }, strict: true });
  const c = ctx(deps);
  // A guard against slips, not a boundary: an agent that sets these variables itself still gets through (docs/nodes.md says so).
  const viaSsh = Boolean(c.env.SSH_CONNECTION) && !c.tty;
  if (!headerTrusted(callerOf(c.env).by) || !viaSsh) throw new CliError("nodes inbound: only the laptop (over ssh) delivers replies; a manager session cannot", 1, "conflict");
  const { thread, "reply-id": id, text } = values;
  if (!thread || !THREAD_ID_RE.test(thread) || !id || !THREAD_ID_RE.test(id) || !text?.trim()) throw new CliError(`nodes inbound: expects --thread, --reply-id and --text.\n\nUsage: ${INBOUND_USAGE}`, 2);
  if (values.manager !== undefined && !MANAGER_ID_RE.test(values.manager)) throw new CliError(`nodes inbound: bad --manager ${JSON.stringify(cleanLine(values.manager, 20))}`, 2);
  const role = needRole();
  const named = parseIdentity(text);
  const from = named?.from ?? { label: cleanPart(role.principals[0]?.name) || "laptop", machine: "laptop", project: "" };
  const body = cleanText(named?.rest ?? text);
  const title = cleanLine(maskText(values.title ?? "", { prose: true }).text, TITLE_MAX);
  const now = c.now();
  return withDb(deps, (db) => {
    const fresh = db.run("INSERT OR IGNORE INTO inbound (id,thread,managerId,fromLabel,machine,title,text,receivedAt) VALUES (?,?,?,?,?,?,?,?)",
      [id, thread, values.manager ?? null, cleanLabel(from.label), from.machine, title, body, now]).changes === 1;
    if (fresh) offer(db, LAPTOP_PEER, values.manager ?? "", { id, kind: "reply", title, label: cleanLabel(from.label), machine: from.machine, thread, text: body }, now);
    c.out(values.json ? JSON.stringify({ stored: fresh, id }) : fresh ? `Reply ${id} stored for thread ${thread}.` : `Reply ${id} was already stored.`);
    return 0;
  });
}
