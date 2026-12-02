import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { mainSessionRows } from "../host/host.grants.ts";
import { loadState } from "../host/host.state.ts";
import { REASON_MIN, RISKS } from "../policy/decisions.log.ts";
import { SESSION_ID_RE } from "../policy/policy.agents.ts";
import { nodePolicyFs } from "../policy/policy.eval.paths.ts";
import { grantOverlays, recordGrant } from "../policy/policy.grant.ts";
import { MANAGER_BY_PREFIX, type Overlay, readOverlays, updateOverlays } from "../policy/policy.overlays.ts";
import type { Command } from "./command.types.ts";

// `claude-manager grant`: an interactive manager session grants its own workers, the CLI twin of the host's
// `grant_worker` (same rules: policy.grant.ts). The overlay is keyed to this Claude Code session, the `session_id` its
// workers' hook calls carry. The hook makes a worker's `grant` (not `grant list`) control, so a worker can't grant itself.

const USAGE = `Usage: claude-manager grant <subcommand>

  grant <row> <cap,...> --reason "<why, 10+ chars>" --risk <${RISKS.join("|")}> --reversible yes|no
        [--ttl <min>] [--outside-project yes|no] [--secrets yes|no] [--summary "<what it runs>"]
      Allow this session's <row> workers these caps for a while, within the owner's delegation; recorded for the owner
  grant list
      This session's active grants
  grant revoke <id>
      Revoke one of this session's grants

Run it from the manager's own Claude Code session (CLAUDE_CODE_SESSION_ID).`;
const ESCALATE = "ask the owner (request_policy_change, or say so in your report)";

const yesNo = (flag: string, v: string | undefined, dflt?: boolean): boolean => {
  if (v === undefined && dflt !== undefined) return dflt;
  if (v === "yes" || v === "no") return v === "yes";
  throw new CliError(`--${flag} must be yes or no\n${USAGE}`);
};

/** This Claude Code session's id; the grant applies to the workers it starts. */
function session(): string {
  const id = process.env.CLAUDE_CODE_SESSION_ID;
  if (!id || !SESSION_ID_RE.test(id)) throw new CliError(`no Claude Code session: CLAUDE_CODE_SESSION_ID is unset or malformed\n${USAGE}`);
  return id;
}

/** The row a host-started session runs as (`--agent`), never granted to its own workers; an interactive one's is a main row. */
function ownRow(): string | undefined {
  const id = process.env.CLAUDE_MANAGER_HOST_SESSION;
  return id ? loadState().managers.find((m) => m.id === id)?.agent : undefined;
}

const mine = (sessionId: string, now: Date) => (o: Overlay) => o.by === `${MANAGER_BY_PREFIX}${sessionId}` && Date.parse(o.until) > now.getTime();
const hhmm = (iso: string) => new Date(iso).toTimeString().slice(0, 5);

async function grantCmd(args: string[]): Promise<number> {
  const { values: v, positionals: [row, capList, ...extra] } = parseArgs({
    args, allowPositionals: true,
    options: {
      reason: { type: "string" }, risk: { type: "string" }, reversible: { type: "string" }, ttl: { type: "string" },
      "outside-project": { type: "string" }, secrets: { type: "string" }, summary: { type: "string" },
    },
  });
  if (!row || !capList || extra.length) throw new CliError(USAGE);
  const caps = capList.split(",").map((c) => c.trim()).filter(Boolean);
  const ttlMin = v.ttl === undefined ? undefined : Number(v.ttl);
  const riskCheck = {
    reversible: yesNo("reversible", v.reversible), outsideProject: yesNo("outside-project", v["outside-project"], false),
    touchesSecrets: yesNo("secrets", v.secrets, caps.includes("secrets")), risk: v.risk,
  };
  if (!RISKS.includes(v.risk as (typeof RISKS)[number])) throw new CliError(`--risk must be one of: ${RISKS.join(", ")}`);
  const reason = v.reason?.trim() ?? "";
  if (reason.length < REASON_MIN) throw new CliError(`--reason is required: at least ${REASON_MIN} characters saying why. Nothing was granted.`);
  const sessionId = session();
  const config = await loadConfig();
  const req = { managerId: sessionId, row, caps, ttlMin, reason, mainRows: await mainSessionRows(config), ownRow: ownRow(), escalate: ESCALATE };
  const now = new Date();
  const added = grantOverlays(req, config, now);
  await updateOverlays(nodePolicyFs, (list) => [...list, ...added], now);
  const ids = added.map((o) => `${o.cap} ${o.id}`).join(", ");
  const granted = `Granted to ${row} until ${hhmm(added[0]!.until)} (overlays: ${ids}).`;
  const who = { project: process.cwd(), sessionId, ...(process.env.CLAUDE_MANAGER_HOST_SESSION ? { managerId: process.env.CLAUDE_MANAGER_HOST_SESSION } : {}) };
  console.log(recordGrant(who, { worker: row, caps, ttlMin, overlayIds: added.map((o) => o.id), reason, riskCheck, summary: v.summary }, granted));
  return 0;
}

function listCmd(): number {
  const now = new Date();
  const list = readOverlays(nodePolicyFs).filter(mine(session(), now));
  if (!list.length) return console.log("no active grants in this session"), 0;
  for (const o of list) console.log(`${o.id}  ${o.row}.${o.cap}  until ${hhmm(o.until)}  ${o.reason ?? ""}`.trimEnd());
  return 0;
}

async function revokeCmd(id: string | undefined): Promise<number> {
  if (!id) throw new CliError(USAGE);
  const now = new Date();
  const own = mine(session(), now);
  if (!readOverlays(nodePolicyFs).some((o) => own(o) && o.id === id)) throw new CliError(`grant ${id} not found in this session`, 1, "not_found");
  await updateOverlays(nodePolicyFs, (list) => list.filter((o) => o.id !== id), now);
  console.log(`revoked grant ${id}`);
  return 0;
}

export const grantCommand: Command = {
  name: "grant",
  summary: "Grant this session's workers caps within the owner's delegation",
  usage: USAGE,
  run(args) {
    const [sub, ...rest] = args;
    if (sub === "list") return listCmd();
    if (sub === "revoke") return revokeCmd(rest[0]);
    if (!sub) throw new CliError(USAGE);
    return grantCmd(args);
  },
};
