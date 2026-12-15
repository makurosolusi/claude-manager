import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { PROFILE_NAME_RE } from "../browser/browser.paths.ts";
import { noteProfile } from "../browser/browser.profiles.ts";
import { readSession, updateSession } from "../browser/browser.registry.ts";
import { closeById, openSession } from "../browser/browser.session.ts";
import { ownerOnly } from "./browser.command.guard.ts";
import type { BrowserIo } from "./browser.command.io.ts";

/** Where a login window starts when the owner gives no address; they navigate by hand from there. */
export const DEFAULT_LOGIN_URL = "https://example.com/";
/** How often the open window is checked, and how long the owner has before the login is given up. */
export const LOGIN_POLL_MS = 2_000;
export const LOGIN_MAX_MS = 30 * 60_000;

export interface LoginOpts { pollMs?: number; maxMs?: number }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True while the window answers; false once the owner closed it (or the session is gone). Keeps the session from looking idle. */
async function windowOpen(id: string, io: BrowserIo): Promise<boolean> {
  if (!updateSession(id, (s) => void (s.lastBeat = io.deps.now()))) return false;
  const r = await io.deps.run(["--session", id, "get", "url"]);
  return r.code === 0;
}

/**
 * `browser login <profile> [url]`: opens a visible window on the profile, waits for the owner to log in by hand and
 * close it, then records the login time. Exit 0 once recorded.
 */
export async function runLogin(args: string[], io: BrowserIo, o: LoginOpts = {}): Promise<number> {
  ownerOnly(io.caller, "browser login", "login");
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [profile, url = DEFAULT_LOGIN_URL, ...extra] = positionals;
  if (!profile || extra.length) throw new CliError("login: expected <profile> [url]. Example: claude-manager browser login admin https://example.com/login");
  if (!PROFILE_NAME_RE.test(profile)) throw new CliError(`login: "${profile}" is not a profile name. Use lowercase letters, digits, - or _ (up to 32).`);
  const maxMs = o.maxMs ?? LOGIN_MAX_MS;
  const rec = await openSession({ url, profile, task: "log in by hand", agent: "owner", headed: true }, io.caller, io.deps);
  if (rec.clone) {
    await closeById(rec.id, io.caller, io.deps);
    throw new CliError(`Profile ${profile} is in use by another browser right now, so a login would be lost. Close that browser, then log in again.`);
  }
  io.out(`A browser window is open on ${rec.url} (profile ${profile}). Log in by hand, then close the window. Waiting here for up to ${Math.round(maxMs / 60_000)} minutes.`);
  const started = io.deps.now();
  let closedByOwner = false;
  while (io.deps.now() - started < maxMs) {
    if (!(await windowOpen(rec.id, io))) {
      closedByOwner = true;
      break;
    }
    await sleep(o.pollMs ?? LOGIN_POLL_MS);
  }
  if (readSession(rec.id)) await closeById(rec.id, io.caller, io.deps);
  if (!closedByOwner) throw new CliError(`The window of ${profile} was not closed in time, so it was closed for you and no login was recorded. Run login again.`);
  await noteProfile(profile, { lastLoginAt: new Date(io.deps.now()).toISOString() });
  io.out(`Saved the login for ${profile}. Use it with: browser open <url> --profile ${profile}`);
  return 0;
}
