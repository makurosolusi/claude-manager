import { parseArgs } from "node:util";
import { pageLine, pageState } from "../browser/browser.observe.ts";
import { withNext } from "../browser/browser.hints.ts";
import { execVerb } from "../browser/browser.session.ts";
import { defaultSession, printFail, sessionIdArg, type BrowserIo } from "./browser.command.io.ts";

// `browser wait --text|--selector|--url|--idle`: waits for the page itself (agent-browser's wait) and prints the page line
// and what matched. Bare `browser wait` is another thing (waiting for the owner) and lives in browser.command.attention.ts.

const CONDITION_FLAG_RE = /^--(text|selector|url|idle|state|timeout)(=|$)/;
const STATES = ["visible", "hidden", "attached", "detached"];
const DEFAULT_TIMEOUT_S = 10;
const MAX_TIMEOUT_S = 60;
const MS = 1000;
const SHOWN_MAX = 80;
const OPTIONS = {
  text: { type: "string" }, selector: { type: "string" }, url: { type: "string" }, idle: { type: "boolean" },
  state: { type: "string" }, timeout: { type: "string" }, session: { type: "string" },
} as const;

type Usage = (problem: string) => Error;

/** True when the args ask to wait for the page, not for the owner. */
export const isPageWait = (args: string[]): boolean => args.some((a) => CONDITION_FLAG_RE.test(a));

const shown = (s: string) => JSON.stringify(s.length > SHOWN_MAX ? `${s.slice(0, SHOWN_MAX)}…` : s);

/** One wait: the agent-browser words, and how to say it matched or did not. */
interface Cond {
  words: string[];
  ok: string;
  no: string;
}

function condition(v: { text?: string; selector?: string; url?: string; idle?: boolean; state?: string }, usage: Usage): Cond {
  const given = [v.text !== undefined, v.selector !== undefined, v.url !== undefined, !!v.idle].filter(Boolean).length;
  if (given !== 1) throw usage(given ? "wait: give one condition only: --text, --selector, --url or --idle" : "wait: say what to wait for: --text, --selector, --url or --idle");
  if (v.state !== undefined && v.selector === undefined) throw usage("wait: --state goes with --selector");
  if (v.state !== undefined && !STATES.includes(v.state)) throw usage(`wait: --state is one of ${STATES.join(", ")}`);
  if (v.text !== undefined) return { words: ["--text", v.text], ok: `text ${shown(v.text)} appeared`, no: `text ${shown(v.text)} did not appear` };
  if (v.url !== undefined) return { words: ["--url", v.url], ok: `url matched ${shown(v.url)}`, no: `url did not match ${shown(v.url)}` };
  if (v.selector !== undefined) {
    const state = v.state ?? "visible";
    return { words: [v.selector, ...(v.state ? ["--state", v.state] : [])], ok: `${shown(v.selector)} is ${state}`, no: `${shown(v.selector)} did not become ${state}` };
  }
  return { words: ["--load", "networkidle"], ok: "network went idle", no: "network did not go idle" };
}

/** Runs the wait; exit 0 when it matched, 1 when the time ran out (with the page line and a Next: step). */
export async function runWaitFor(args: string[], io: BrowserIo, usage: Usage): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  if (positionals.length) throw usage(`wait: unexpected "${positionals[0]}"`);
  const cond = condition(values, usage);
  const secs = values.timeout === undefined ? DEFAULT_TIMEOUT_S : Number(values.timeout);
  if (!Number.isFinite(secs) || secs <= 0 || secs > MAX_TIMEOUT_S) throw usage(`wait: --timeout is a number of seconds, 1 to ${MAX_TIMEOUT_S}`);
  const id = sessionIdArg(values.session ?? defaultSession(io.caller), io.caller, "wait");
  const start = Date.now();
  const r = await execVerb(id, ["wait", ...cond.words, "--timeout", String(Math.round(secs * MS))], io.caller, io.deps);
  const took = ((Date.now() - start) / MS).toFixed(1);
  if (r.code === 0) {
    io.out(`✓ ${cond.ok} after ${took} s\n${r.out}`.trimEnd());
    return 0;
  }
  if (r.code !== 1 || r.err.startsWith("refused:")) return printFail(r, io); // paused, a closed session, or the loop refusal
  const page = await pageState(id, io.deps);
  io.err(withNext(`✗ ${cond.no} within ${secs} s. ${page.url ? pageLine(page.url, page.title) : "page: unknown"}`, r.err));
  return 1;
}
