import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { AD_BLOCK_NOTE } from "../browser/browser.adblock.ts";
import { isReadOnly } from "../browser/browser.control.ts";
import { withNext } from "../browser/browser.hints.ts";
import { reap } from "../browser/browser.reap.ts";
import { readSessions } from "../browser/browser.registry.ts";
import { closeById, closeMine, execVerb, openSession } from "../browser/browser.session.ts";
import { parseVerb } from "../browser/browser.verb.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { defaultSession, printFail, realIo, SEVERAL_BROWSERS, sessionIdArg, takeSecret, type BrowserIo } from "./browser.command.io.ts";
import { runShot } from "./browser.command.shot.ts";
import { runQcCommand } from "./browser.command.qc.ts";
import { runSlowScroll } from "./browser.command.scroll.ts";
import { runRecord } from "./browser.command.record.ts";
import { guardVerb } from "./browser.command.guard.ts";
import { checkPage, runNeedsYou, runWait } from "./browser.command.attention.ts";
import { runDownloads } from "./browser.command.downloads.ts";
import { runLogin } from "./browser.command.login.ts";
import { runCheck, runInstall, runProfiles } from "./browser.command.profiles.ts";

const USAGE = `Usage: claude-manager browser <verb> [args]

A real Chrome with named, logged-in profiles for your agents. Headless by default; the owner watches and can take over
on the dashboard's Browser page. Anything not listed below goes to agent-browser (snapshot, click, fill, get url, ...).

  browser open http://localhost:3000/ [--profile p] [--task t] [--agent a] [--headed] [--with-ads]
                                 Start a browser on an http(s) page; prints its session id. Without a window it blocks ads
                                 and trackers; --with-ads loads them (setting browserBlockAds)
  browser fill @e3 --secret-env NAME
                                 Type a secret that is never on any command line: the value comes from env var NAME (or
                                 --secret-stdin); run it under "secret exec <name> --env NAME -- ..."
  browser snapshot [--session id]
                                 Run any agent-browser verb in your session (name it when several are open). While the
                                 owner has control it exits 75; run "browser wait", then snapshot again
  browser scroll down --slow [--session id]
                                 Scroll a page (or the given pixels) in small steps over about 2 s; prints scrollY per step
  browser list                   Every open browser: id, profile, agent, who has control, page, task
  browser close [id|--mine]      Close one session, or --mine: all of this chat, helpers' too
  browser shot [--session id]    Save a screenshot under browser/shots/; prints its path and size, open it with Read
                                 (evidence only: to see what a click changed, read what the click printed)
  browser qc [<url>] [--sizes phone,tablet,desktop] [--theme light|dark|both] [--no-picture] [--json] [--session id]
                                 Check a page at three sizes in light and dark in one go: sideways scroll, cut or covered
                                 text, contrast, small or nameless controls, broken pictures, errors. Names each fault and
                                 saves one small picture of all views; the page is put back as it was
  browser record [--seconds 20] [--session id]
                                 Record the page as a .webm under browser/shots/; prints its path, size and length. 10 s by
                                 default, 120 at most; over 30 s the owner must order it: --owner-ordered "<their words>"
  browser downloads [--session id] [--json]
                                 What the page downloaded (never into ~/Downloads): size, time and a path you can read
  browser upload <ref> <file>    Put a file (or several) into a file input; the page's own chooser does nothing for you
  browser wait --text "Saved" [--timeout 10]
                                 Wait for the page (seconds, 60 at most); prints the page line and what matched
  browser wait --selector "#x" [--state hidden]    or    browser wait --url "**/done"    or    browser wait --idle
  browser wait [--session id]    Block (10 minutes at most) while the owner has control or is asked to take over
  browser needs-you "a CAPTCHA" [--session id]
                                 A CAPTCHA, login wall or anything a person must do: tells the owner; then run wait
  browser login admin [http://localhost:3000/login]
                                 Open a visible window; log in by hand, then close it, and the login is kept.
                                 With no display (a VPS) or --headless: log in in the dashboard's live view and press Done
                                 [--headed | --headless] [--timeout minutes]
  browser profiles [list|note <name> <text>|rm <name>]
                                 The saved logins; note a profile or delete it
  browser check                  Visit the bot-detection pages and save screenshots (nothing is scored)
  browser install [--with-deps]  Download the pinned agent-browser if it is missing; --with-deps (Linux, root or sudo)
                                 also installs Chrome and the system libraries it needs

Sessions you open are yours: the id is b-<your session>-<n>. At most a few run at once; idle ones are closed after 15 minutes.`;

const usage = (problem: string) => usageError("browser", problem, USAGE);

const parse = (args: string[], options: Record<string, { type: "string" | "boolean" }>, maxPositionals: number, name: string) => {
  const r = parseArgs({ args, options, allowPositionals: true });
  if (r.positionals.length > maxPositionals) throw usage(`${name}: unexpected "${r.positionals[maxPositionals]}"`);
  return r;
};

async function open(args: string[], io: BrowserIo): Promise<number> {
  const { values, positionals } = parse(args, { profile: { type: "string" }, task: { type: "string" }, agent: { type: "string" }, headed: { type: "boolean" }, "with-ads": { type: "boolean" } }, 1, "open");
  if (!positionals[0]) throw usage("open: a URL is needed");
  guardVerb(["open", positionals[0]], io.caller); // the same scheme check, and its deny line, as a passed-on open
  const rec = await openSession({ url: positionals[0], profile: values.profile as string | undefined, task: values.task as string | undefined, agent: values.agent as string | undefined, headed: values.headed as boolean | undefined, withAds: values["with-ads"] as boolean | undefined }, io.caller, io.deps);
  io.out(`opened ${rec.id} on ${rec.url} (profile ${rec.profile}${rec.clone ? ", a copy" : ""})`);
  if (rec.warning) io.out(`note: ${rec.warning}`);
  if (rec.adsBlocked) io.out(`note: ${AD_BLOCK_NOTE}`);
  await checkPage(rec.id, io, rec.title);
  return 0;
}

function list(io: BrowserIo): number {
  const rows = readSessions().sort((a, b) => a.createdAt - b.createdAt);
  io.out(rows.length ? rows.map((s) => [s.id.padEnd(16), (s.profile + (s.clone ? " (copy)" : "")).padEnd(16), s.owner.agent.padEnd(14), (s.control === "owner" ? "owner" : "agent").padEnd(6), s.url, s.owner.task].join(" ").trimEnd()).join("\n") : "No browsers are open.");
  return 0;
}

async function close(args: string[], io: BrowserIo): Promise<number> {
  const { values, positionals } = parse(args, { mine: { type: "boolean" } }, 1, "close");
  if (values.mine) {
    const ids = await closeMine(io.caller, io.deps);
    io.out(ids.length ? `closed ${ids.join(", ")}` : "You have no open browsers.");
    return 0;
  }
  const id = sessionIdArg(positionals[0] ?? defaultSession(io.caller, false), io.caller, "close");
  if (!(await closeById(id, io.caller, io.deps))) throw new CliError(`There is no browser session ${id}. List them with \`claude-manager browser list\`.`);
  io.out(`closed ${id}`);
  return 0;
}

/** Everything else goes to agent-browser in a session: lock check, audit and the session default included. */
async function passthrough(all: string[], io: BrowserIo): Promise<number> {
  const { args, secret } = await takeSecret(all, io);
  guardVerb(args, io.caller);
  const id = sessionIdArg(parseVerb(args).sessions[0] ?? defaultSession(io.caller), io.caller, parseVerb(args).verb || "other");
  const r = await execVerb(id, args, io.caller, io.deps, secret);
  const code = printFail(r, io);
  if (r.code === 0 && !isReadOnly(parseVerb(args).verb)) await checkPage(id, io, r.title); // a click or goto may have loaded a check page
  return code;
}

/** Runs `claude-manager browser ...`; returns the exit code. `io` is for tests. */
export async function runBrowser(args: string[], io?: BrowserIo): Promise<number> {
  const [verb, ...rest] = args;
  if (verb === undefined || verb === "--help" || verb === "-h" || verb === "help") {
    (io?.out ?? console.log)(USAGE);
    return 0;
  }
  const use = io ?? realIo();
  await reap(use.deps, { throttleSweeps: true });
  try {
    return await dispatch(verb, rest, args, use);
  } catch (e) {
    throw e instanceof CliError && e.code !== SEVERAL_BROWSERS && !e.message.includes("Next:") ? new CliError(withNext(e.message), e.exitCode, e.reason, e.code) : e; // every error says what to do next
  }
}

async function dispatch(verb: string, rest: string[], args: string[], use: BrowserIo): Promise<number> {
  switch (verb) {
    case "open": return open(rest, use);
    case "list": return list(use);
    case "close": return close(rest, use);
    case "shot": return runShot(rest, use, usage);
    case "qc": return runQcCommand(rest, use);
    case "record": return runRecord(rest, use, usage);
    case "downloads": return runDownloads(rest, use, usage);
    case "wait": return runWait(rest, use, usage);
    case "needs-you": return runNeedsYou(rest, use, usage);
    case "login": return runLogin(rest, use);
    case "profiles": return runProfiles(rest, use);
    case "check": return runCheck(use);
    case "install": return runInstall(use, rest);
    case "scroll": return rest.includes("--slow") ? runSlowScroll(rest, use, usage) : passthrough(args, use);
    default: return passthrough(args, use);
  }
}

export const browserCommand: Command = {
  name: "browser",
  summary: "Give agents a real, logged-in Chrome they can drive and you can watch",
  usage: USAGE,
  run: (args) => runBrowser(args),
};
