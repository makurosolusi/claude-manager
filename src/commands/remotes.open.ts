import type { Database } from "bun:sqlite";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { localDashboard, remoteIpUrl, remoteRows, remoteUrl } from "../nodes/remotes.service.ts";
import { openUrl, type BrowserProbe } from "./remotes.browser.ts";

// `claude-manager remotes open <name> [--print]`: browse a remote's dashboard through its tunnel, by name when the remote and the browser allow it.

/** What `remotes open` needs from the `remotes` command. */
export interface OpenCtx { db: Database; out: (line: string) => void; err: (line: string) => void; open: (url: string) => void; probe: BrowserProbe; /** This laptop's dashboard port; the remote page links back to it. Defaults to the configured one. */ homePort?: () => Promise<number> }
/** The `remotes` command's owner check and usage error. */
export interface OpenHooks { ownerOnly(): void; usage(problem: string): Error }

/** Runs `remotes open`; `--print` prints the addresses (name first when the remote accepts it, then 127.0.0.1) without opening. */
export async function runOpen(c: OpenCtx, args: string[], h: OpenHooks): Promise<number> {
  h.ownerOnly();
  const { values, positionals } = parseArgs({ args, options: { print: { type: "boolean" } }, allowPositionals: true, strict: true });
  if (positionals.length !== 1) throw h.usage("expects <name>");
  const r = remoteRows(c.db).find((x) => x.name === positionals[0]);
  if (!r) throw new CliError(`remote ${positionals[0]} not found; list them with: claude-manager remotes list`, 1, "not_found");
  if (!r.tunnelOn) throw new CliError(`the tunnel of ${r.name} is off; turn it on: claude-manager remotes tunnel up ${r.name}`, 1, "conflict");
  if (values.print) {
    new Set([remoteUrl(r), remoteIpUrl(r)]).forEach((u) => c.out(u));
    return 0;
  }
  const pick = await openUrl(r, c.probe);
  if (pick.note) c.err(`note: ${pick.note}`);
  const home = await (c.homePort ?? (async () => (await localDashboard()).port))();
  const url = `${pick.url}?home=${home}`; // the remote page keeps it to link back to this dashboard (remote.only.ts)
  c.open(url);
  c.out(url);
  return 0;
}
