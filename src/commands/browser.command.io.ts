import { CliError } from "../cli.error.ts";
import { callerOf, type Caller } from "../control/control.caller.ts";
import { realDeps, type BrowserDeps } from "../browser/browser.deps.ts";
import { assertMine } from "./browser.command.guard.ts";
import { isSessionId, readSessions } from "../browser/browser.registry.ts";

/** What every `browser` verb needs: the wiring, who is calling, and where text goes (a fake of each in tests). */
export interface BrowserIo {
  deps: BrowserDeps;
  caller: Caller;
  out(text: string): void;
  err(text: string): void;
}

export const realIo = (): BrowserIo => ({
  deps: realDeps(),
  caller: callerOf(),
  out: (t) => console.log(t.replace(/\n$/, "")),
  err: (t) => console.error(t.replace(/\n$/, "")),
});

/** The caller's most recent live session; an error that says how to open one when there is none. */
export function defaultSession(caller: Caller): string {
  const mine = readSessions()
    .filter((s) => (s.owner.callerId ?? null) === caller.id)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!mine) throw new CliError("You have no open browser. Run `browser open` with a page address first.", 1, "not_found");
  return mine.id;
}

/** The id as given; a not-found error when it cannot be a session id (so nothing odd reaches a file path), forbidden when an agent targets another session. */
export function sessionIdArg(id: string, caller: Caller, verb: string): string {
  if (!isSessionId(id)) throw new CliError(`There is no browser session ${JSON.stringify(id.slice(0, 40))}. List them with \`claude-manager browser list\`.`, 1, "not_found");
  assertMine(id, caller, verb);
  return id;
}
