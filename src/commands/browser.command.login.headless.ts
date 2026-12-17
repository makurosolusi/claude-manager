import { CliError } from "../cli.error.ts";
import { openAsOwner } from "../browser/browser.owner.ts";
import { listProfiles } from "../browser/browser.profiles.ts";
import { readSession, updateSession } from "../browser/browser.registry.ts";
import { closeById } from "../browser/browser.session.ts";
import { isHeadless } from "../machine/machine.headless.ts";
import type { BrowserIo } from "./browser.command.io.ts";
import { runOpen } from "./open.command.ts";

/** How long the owner has in the dashboard before a headless login is given up, in minutes. */
export const HEADLESS_LOGIN_MINUTES = 15;
const POLL_MS = 2_000;

export interface HeadlessOpts {
  /** Test seams: poll interval, time limit and the dashboard address of the Browser page. */
  pollMs?: number;
  maxMs?: number;
  dashboard?: () => Promise<string>;
}

/** True when a login must run without a window: --headless, or no display on Linux (macOS and Windows always have one); --headed forces a window. */
export function wantHeadless(flags: { headed?: boolean; headless?: boolean }, platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): boolean {
  if (flags.headed && flags.headless) throw new CliError("login: use either --headed or --headless, not both.", 2);
  return flags.headless ?? (flags.headed ? false : isHeadless(platform, env));
}

/** The Browser page address, starting the dashboard when it is not running (same helper as `open browser --print --start`). */
async function browserPageBase(): Promise<string> {
  let json = "";
  await runOpen(["browser", "--print", "--start", "--json"], { out: (t) => void (json = t) });
  const url = (JSON.parse(json) as { url?: string }).url;
  if (!url) throw new CliError("login: could not get the dashboard address. Start it with: claude-manager dashboard");
  return url.split("#")[0]!;
}

/**
 * Headless login: a dashboard-held headless browser on the profile, opened on the Browser page's live view. The owner logs in
 * there and presses Done (which closes it and records the login); this waits for that. Only the session it opened is closed.
 */
export async function runHeadlessLogin(profile: string, url: string | undefined, minutes: number, io: BrowserIo, o: HeadlessOpts = {}): Promise<number> {
  const maxMs = o.maxMs ?? minutes * 60_000;
  const rec = await openAsOwner({ profile, url, login: true }, io.caller, io.deps);
  const { hashHref } = await import("../web/lib/hash.route.ts");
  let link: string;
  try {
    link = o.dashboard ? await o.dashboard() : `${await browserPageBase()}${hashHref("/browser", { session: rec.id })}`;
  } catch (err) {
    await closeById(rec.id, io.caller, io.deps);
    throw err;
  }
  io.out(`No display here, so the browser for ${profile} runs headless. Open ${link} , log in on the page, then press Done. Waiting up to ${Math.round((maxMs / 60_000) * 10) / 10} minutes.`);
  const started = io.deps.now();
  while (io.deps.now() - started < maxMs) {
    // Done (the dashboard) closes the session and removes its record; the beat keeps an idle reap off meanwhile.
    if (!updateSession(rec.id, (s) => void (s.lastBeat = io.deps.now()))) break;
    await Bun.sleep(o.pollMs ?? POLL_MS);
  }
  if (readSession(rec.id)) {
    await closeById(rec.id, io.caller, io.deps);
    throw new CliError(`Done was not pressed in time, so the browser of ${profile} was closed and no login was recorded. Run login again.`);
  }
  const at = listProfiles().find((p) => p.name === profile)?.lastLoginAt;
  if (!at || Date.parse(at) < started) throw new CliError(`The browser of ${profile} closed without Done, so no login was recorded. Run login again.`);
  io.out(`Saved the login for ${profile}. Use it with: browser open <url> --profile ${profile}`);
  return 0;
}
