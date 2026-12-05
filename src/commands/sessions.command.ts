import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { archivesEmpty, loadConfig } from "../config/config.store.ts";
import { openDb } from "../db/db.schema.ts";
import { archiveSessions, assertIdCount, forgetSessions, sessionIds, unarchiveSessions } from "../db/sessions.archive.repository.ts";
import { sessionsPage } from "../db/sessions.repository.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

/** Rows `sessions list` prints before it points to the dashboard for the rest. */
const LIST_LIMIT = 200;
const ALL_TIME = new Date(0).toISOString();
const SUBCOMMANDS = ["list", "archive", "unarchive", "forget"];

function withDb<T>(fn: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb();
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function list(archived: boolean, archiveEmpty: boolean): void {
  withDb((db) => {
    const page = sessionsPage(db, { since: ALL_TIME, archived: archived ? "only" : "exclude", archiveEmpty }, { page: 1, pageSize: LIST_LIMIT }, undefined, undefined, { extras: false }); // the CLI prints id, time and title: no per-row lookups
    for (const s of page.items) console.log([s.id, s.last_ts ?? "-", s.archived_reason ?? "", s.title ?? ""].filter(Boolean).join("  "));
    if (!page.items.length) console.log(archived ? "(no archived sessions)" : "(no sessions)");
    if (page.total > page.items.length) console.log(`... and ${page.total - page.items.length} more (see the dashboard)`);
    if (!archived && page.archived_count) console.log(`(${page.archived_count} archived; run "claude-manager sessions list --archived")`);
  });
}

/** Asks on a TTY; a non-TTY must pass --yes. */
function confirmed(yes: boolean, count: number): boolean {
  if (yes) return true;
  if (!process.stdin.isTTY) throw new CliError("forget deletes sessions from claude-manager's database; pass --yes when not on a terminal");
  return prompt(`Delete ${count} archived session(s) from claude-manager's database? Transcripts are kept. [y/N]`)?.trim().toLowerCase() === "y";
}

const USAGE = `Usage: claude-manager sessions <list|archive|unarchive|forget> [options]

  sessions list [--archived]       Sessions (all time), archived ones left out; --archived lists only those
  sessions archive <id...>         Hide sessions from the dashboard (reversible)
  sessions unarchive <id...>       Show them again
  sessions forget <id...> [--yes]  Delete archived sessions from claude-manager's database for good;
                                   sync never re-imports them. Needs --yes when not on a terminal.

Empty sessions (0 requests) count as archived while config "archiveEmptySessions" is on (default).
Claude Code transcripts are never touched, so "claude --resume" keeps working.

Example:
  claude-manager sessions archive 1111-2222 3333-4444`;

export const sessionsCommand: Command = {
  name: "sessions",
  summary: "Archive, unarchive or forget dashboard sessions",
  usage: USAGE,
  async run(args) {
    const { values, positionals } = parseArgs({
      args,
      options: { archived: { type: "boolean", default: false }, yes: { type: "boolean", default: false } },
      allowPositionals: true,
    });
    const [sub, ...rawIds] = positionals;
    if (!sub || !SUBCOMMANDS.includes(sub)) throw usageError("sessions", sub ? `unknown subcommand "${sub}"` : "missing subcommand", USAGE);
    const archiveEmpty = archivesEmpty(await loadConfig());
    if (sub === "list") {
      if (rawIds.length) throw new CliError('"sessions list" takes no ids');
      list(values.archived, archiveEmpty);
      return 0;
    }
    if (values.archived) throw new CliError('--archived only applies to "sessions list"');
    if (values.yes && sub !== "forget") throw new CliError('--yes only applies to "sessions forget"');
    const ids = sessionIds(rawIds, "ids");
    if (!ids.length) throw usageError(`sessions ${sub}`, "missing session ids", USAGE);
    assertIdCount(ids.length);
    if (sub === "archive") console.log(`Archived ${withDb((db) => archiveSessions(db, ids))} session(s).`);
    else if (sub === "unarchive") console.log(`Unarchived ${withDb((db) => unarchiveSessions(db, ids))} session(s).`);
    else if (!confirmed(values.yes, ids.length)) {
      console.log("Nothing deleted.");
      return 1;
    } else console.log(`Forgot ${withDb((db) => forgetSessions(db, ids, archiveEmpty))} session(s).`);
    return 0;
  },
};
