import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { testConnection } from "../claude/connection.check.ts";
import { entryFp } from "../claude/connection.fingerprint.ts";
import { readList } from "../claude/connection.store.ts";
import { findEntry } from "../claude/connections.use.ts";
import { connectionsView } from "../claude/connections.view.ts";
import type { ConnectionsView, ConnEntryView, ConnTestResult } from "../claude/connections.types.ts";
import { callerOf } from "../control/control.caller.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { useConnection } from "../server/claude.connection.api.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager connection [list] [--json]
       claude-manager connection test <name> [--json]
       claude-manager connection use <name>

This machine's Claude connections in failover order. Never shows a token; the owner edits the list in
Settings › Claude › Connections.
  list   name, fingerprint, state, until and expiry (also: claude-manager connections)
  test   one real request through <name>: fingerprint, latency and error class (spends a few tokens)
  use    owner only: make <name> the current connection; new chats use it at once, running ones at their next turn`;

/** "active", "ok", "exhausted until <time>", "rejected", "billing". */
function stateOf(e: ConnEntryView, active: string | null): string {
  if (e.health.status === "dead") return e.health.reason === "billing" ? "billing" : "rejected";
  if (e.health.status === "exhausted") return "exhausted";
  return e.id === active ? "active" : "ok";
}

/** The plain-text table; `view` carries fingerprints only. */
export function renderConnections(view: ConnectionsView): string {
  if (!view.entries.length) return "No connections saved: chats use the environment as before. Add one in Settings › Claude › Connections.";
  const rows = view.entries.map((e, i) => [
    `${i + 1}. ${e.name}`, e.kind === "login" ? "Claude login" : (e.fingerprint ?? "-"), stateOf(e, view.active), e.health.until ?? "-",
    e.expiresOn ? `${e.expiresOn} (${e.expiresInDays}d)` : "-",
  ]);
  const head = ["NAME", "FINGERPRINT", "STATE", "UNTIL", "EXPIRES"];
  const widths = head.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c]!.length)));
  const line = (r: string[]) => r.map((v, c) => v.padEnd(widths[c]!)).join("  ").trimEnd();
  const mode = view.mode === "manual" ? `manual (preferred: ${view.entries.find((e) => e.id === view.preferred)?.name ?? "-"})` : "auto";
  const notes = [`Mode: ${mode}`, ...(view.allUnusable ? ["All connections are exhausted or rejected."] : [])];
  return [line(head), ...rows.map(line), "", ...notes].join("\n");
}

/** One line for a test result: fingerprint, latency, error class; never the token. */
export const renderTest = (name: string, r: ConnTestResult): string =>
  `${name} ${r.fp ?? ""}: ${r.ok ? "ok" : `failed (${r.errorClass})`} in ${r.latencyMs} ms. ${r.message}`;

/** Runs `connection <sub>`; `connections` is `connection list`. */
export async function runConnection(args: string[], out: (text: string) => void = console.log): Promise<number> {
  const sub = args[0] && !args[0].startsWith("-") ? args[0] : "list";
  const rest = sub === args[0] ? args.slice(1) : args;
  let parsed: { values: { json?: boolean }; positionals: string[] };
  try {
    parsed = parseArgs({ args: rest, options: { json: { type: "boolean" } }, allowPositionals: true });
  } catch (err) {
    throw new CliError(`${(err as Error).message}\n${USAGE}`);
  }
  const { values: { json }, positionals } = parsed;
  if (sub === "list") {
    if (positionals.length) throw new CliError(`connection list takes no name\n${USAGE}`);
    const view = connectionsView();
    out(json ? JSON.stringify(view, null, 2) : renderConnections(view));
    return 0;
  }
  if (sub !== "test" && sub !== "use") throw new CliError(`connection: unknown subcommand "${sub}"\n${USAGE}`);
  if (positionals.length !== 1) throw new CliError(`connection ${sub} needs one connection name\n${USAGE}`);
  if (sub === "use") {
    ownerOnly(callerOf(), "connection use");
    const entry = findEntry(readList(), positionals[0]);
    await useConnection(entry.id);
    out(`Current connection: ${entry.name} ${entryFp(entry) ?? ""}`.trimEnd() + ". New chats use it now; running chats move at their next turn.");
    return 0;
  }
  const entry = findEntry(readList(), positionals[0]);
  const r = await testConnection({ id: entry.id });
  out(json ? JSON.stringify(r, null, 2) : renderTest(entry.name, r));
  return r.ok ? 0 : 1;
}

export const connectionCommand: Command = {
  name: "connection",
  summary: "List, test or pick the Claude connections (fingerprints and health, never tokens)",
  usage: USAGE,
  run: (args) => runConnection(args),
};

export const connectionsCommand: Command = {
  name: "connections",
  summary: "List the Claude connections (same as `connection list`)",
  usage: "Usage: claude-manager connections [--json]\n\nSame as: claude-manager connection list",
  run: (args) => runConnection(["list", ...args]),
};
