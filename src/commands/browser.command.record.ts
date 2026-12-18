import { parseArgs } from "node:util";
import { auditBrowser } from "../browser/browser.audit.ts";
import { RECORD_FREE_SECONDS, recordClip, recordSeconds, recordSummary } from "../browser/browser.record.ts";
import { readSession } from "../browser/browser.registry.ts";
import { execVerb } from "../browser/browser.session.ts";
import { appendDecision } from "../policy/decisions.log.ts";
import { defaultSession, printFail, sessionIdArg, type BrowserIo } from "./browser.command.io.ts";

/** Records what the owner's order was, in the audit log and the decision log (the quote is the reason, stored as given). */
function auditOrder(id: string, seconds: number, quote: string, io: BrowserIo): void {
  const rec = readSession(id);
  auditBrowser({ verb: "record", decision: "allow", session: id, profile: rec?.profile ?? "", agent: rec?.owner.agent ?? "agent", target: rec?.url ?? "", callerId: io.caller.id, by: io.caller.id, note: `owner-ordered ${seconds}s` });
  appendDecision({
    project: process.cwd(), worker: io.caller.managerAgent ?? "browser record", decision: "granted", reason: quote,
    summary: `recorded the browser ${id} for ${seconds} s on the owner's order`,
    riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" },
  });
}

/** `browser record`: records the session's screen for `--seconds` (10 by default, 120 at most; over 30 needs `--owner-ordered "<quote>"`) and prints the file, its size and length. */
export async function runRecord(args: string[], io: BrowserIo, usage: (problem: string) => Error): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { session: { type: "string" }, seconds: { type: "string" }, "owner-ordered": { type: "string" } }, allowPositionals: true });
  if (positionals.length) throw usage(`record: unexpected "${positionals[0]}"`);
  const raw = values.seconds as string | undefined;
  const quote = values["owner-ordered"] as string | undefined;
  const seconds = recordSeconds(raw === undefined ? undefined : /^\d+$/.test(raw) ? Number(raw) : Number.NaN, quote);
  const id = sessionIdArg((values.session as string | undefined) ?? defaultSession(io.caller), io.caller, "record");
  if (quote?.trim() && seconds > RECORD_FREE_SECONDS) auditOrder(id, seconds, quote.trim(), io); // before it starts: the order is on record even if the clip fails
  let refused = 0;
  const clip = await recordClip(id, seconds, {
    start: async (path) => {
      const r = await execVerb(id, ["record", "start", path], io.caller, io.deps);
      if (r.code !== 0) refused = printFail(r, io);
      return r;
    },
    stop: () => io.deps.run(["--session", id, "record", "stop"]),
    now: io.deps.now,
    sleep: io.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
  }).catch((err) => {
    if (refused) return null; // the verb's own message (paused, looped) is printed already
    throw err;
  });
  if (!clip) return refused;
  io.out(`${clip.path}\n${recordSummary(clip)}. Send it to the owner with the telegram_video tool or \`claude-manager telegram video <path>\`.`);
  return 0;
}
