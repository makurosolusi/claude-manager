import { join } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { downloadsDir, listDownloads } from "../browser/browser.downloads.ts";
import { readSession } from "../browser/browser.registry.ts";
import { defaultSession, sessionIdArg, type BrowserIo } from "./browser.command.io.ts";

// `browser downloads [--session id] [--json]`: what the pages of a session downloaded, with absolute paths the agent can
// read. Only the session's own agent (assertMine) or the owner; an agent's session must still be open.

const KB = 1024;
const MB = KB * KB;
const human = (n: number) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : n >= KB ? `${(n / KB).toFixed(1)} KB` : `${n} B`);

/** Lists one session's downloads, newest first; returns the exit code. */
export function runDownloads(args: string[], io: BrowserIo, usage: (problem: string) => Error): number {
  const { values, positionals } = parseArgs({ args, options: { session: { type: "string" }, json: { type: "boolean" } }, allowPositionals: true });
  if (positionals.length) throw usage(`downloads: unexpected "${positionals[0]}"`);
  const id = sessionIdArg((values.session as string | undefined) ?? defaultSession(io.caller), io.caller, "downloads");
  // assertMine lets anything through for a closed session (no record): an agent only ever reads an open one of its own.
  if (io.caller.agent && !readSession(id)) throw new CliError(`There is no browser session ${id}. List them with \`claude-manager browser list\`.`, 1, "not_found");
  const dir = downloadsDir(id);
  const { files, total } = listDownloads(id);
  const rows = files.map((f) => ({ ...f, path: join(dir, f.name) }));
  if (values.json) {
    io.out(JSON.stringify({ session: id, dir, total, files: rows }));
    return 0;
  }
  if (!rows.length) {
    io.out(`No downloads in ${id} yet. Files the page downloads go to ${dir}`);
    return 0;
  }
  io.out(rows.map((f) => `${human(f.size).padStart(9)}  ${new Date(f.mtime).toISOString()}  ${f.path}`).join("\n"));
  if (total > rows.length) io.out(`(${total - rows.length} older not shown)`);
  return 0;
}
