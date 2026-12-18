import { parseArgs } from "node:util";
import { auditBrowser } from "../browser/browser.audit.ts";
import { autoReason, clearNeedsYou, markNeedsYou, NEEDS_YOU_POLL_MS, waitForPickUp } from "../browser/browser.attention.ts";
import { PAUSED_EXIT, waitForAgent, WAIT_MAX_MS } from "../browser/browser.control.ts";
import { readSession, type StoredSession } from "../browser/browser.registry.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostResult } from "../host/host.types.ts";
import { defaultSession, sessionIdArg, type BrowserIo } from "./browser.command.io.ts";
import { isPageWait, runWaitFor } from "./browser.command.waitfor.ts";

// `browser needs-you`, the challenge check after a page loads, and `browser wait`, which also waits for the owner to
// pick up a session that needs them. Telling the owner is best effort: with the host down the session is still marked
// (the Browser page shows it) and the agent still gets the wait instruction.

/** What the agent is told once the owner was asked. */
export const WAIT_LINE = "Waiting for the owner; run `claude-manager browser wait`. Never try to solve a CAPTCHA yourself.";

/** The host call that tells the owner, and the poll rate of the wait; tests replace both. */
export const attentionDeps = {
  notify: (session: string): Promise<HostResult<"browser.needsYou">> => hostCall({ verb: "browser.needsYou", args: { session } }, { gapRetry: false }),
  pollMs: NEEDS_YOU_POLL_MS,
};

type Usage = (problem: string) => Error;
const SESSION_FLAG = { session: { type: "string" } } as const;

const sessionOf = (value: unknown, io: BrowserIo, verb: string) => sessionIdArg((value as string | undefined) ?? defaultSession(io.caller), io.caller, verb);

function audit(rec: StoredSession, io: BrowserIo, note: string): void {
  const failed = auditBrowser({ verb: "needs-you", decision: "allow", session: rec.id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: io.caller.id, by: io.caller.id, note });
  if (failed) io.err(`note: ${failed}`);
}

/** Asks the host to tell the owner; says so when it could not, never fails the command. */
async function tellOwner(id: string, io: BrowserIo): Promise<void> {
  try {
    await attentionDeps.notify(id);
  } catch (err) {
    io.err(`note: the owner was not notified (${(err as Error).message}); the dashboard's Browser page still shows it.`);
  }
}

/** `browser needs-you "<reason>" [--session id]`: marks the session, tells the owner once, says to wait. */
export async function runNeedsYou(args: string[], io: BrowserIo, usage: Usage): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: SESSION_FLAG, allowPositionals: true });
  if (positionals.length > 1) throw usage(`needs-you: unexpected "${positionals[1]}"; quote the reason`);
  if (!positionals[0]?.trim()) throw usage('needs-you: say why, e.g. browser needs-you "a CAPTCHA on the login page"');
  const id = sessionOf(values.session, io, "needs-you");
  const { rec } = markNeedsYou(id, positionals[0], io.deps.now());
  if (!rec) throw usage(`needs-you: browser session ${id} is closed`);
  audit(rec, io, "asked");
  await tellOwner(id, io); // every time: the host tells once per state, and catches up if it was down before
  io.out(WAIT_LINE);
  return 0;
}

/** After a page load: a page whose title looks like a human check marks the session and tells the owner. Uses the `title` it is given, else one `get title`. */
export async function checkPage(id: string, io: BrowserIo, title?: string): Promise<void> {
  const rec = readSession(id);
  if (!rec || rec.attention) return;
  let text = title;
  if (text === undefined) {
    const r = await io.deps.run(["--session", id, "get", "title"]);
    text = r.code === 0 ? r.out.trim() : "";
  }
  const reason = autoReason(rec, text);
  if (!reason) return;
  const { rec: marked } = markNeedsYou(id, reason, io.deps.now());
  if (!marked) return;
  audit(marked, io, "auto");
  await tellOwner(id, io);
  io.err(`${reason}; the owner was asked to take over. ${WAIT_LINE}`);
}

/** `browser wait`: blocks while the session needs the owner and they have not taken over, then while they hold it. */
export async function runWait(args: string[], io: BrowserIo, usage: Usage): Promise<number> {
  if (isPageWait(args)) return runWaitFor(args, io, usage);
  const { values, positionals } = parseArgs({ args, options: SESSION_FLAG, allowPositionals: true });
  if (positionals.length) throw usage(`wait: unexpected "${positionals[0]}"`);
  const id = sessionOf(values.session, io, "wait");
  const start = Date.now();
  const stillWaiting = () => io.err(`The owner still has not handed ${id} back after ${Math.round(WAIT_MAX_MS / 60_000)} minutes. Run \`claude-manager browser wait\` again.`);
  const pick = await waitForPickUp(id, WAIT_MAX_MS, attentionDeps.pollMs);
  if (pick === "timeout") return (stillWaiting(), PAUSED_EXIT);
  const r = pick === "gone" ? { reason: "gone" as const } : await waitForAgent(id, { pollMs: attentionDeps.pollMs, maxMs: Math.max(0, WAIT_MAX_MS - (Date.now() - start)) });
  const secs = Math.round((Date.now() - start) / 1000);
  if (r.reason === "gone") io.out(`Browser session ${id} is closed.`);
  else if (r.reason === "agent") {
    clearNeedsYou(id);
    io.out(`The owner handed ${id} back (waited ${secs}s). Run snapshot to see the page.`);
  } else return (stillWaiting(), PAUSED_EXIT);
  return 0;
}
