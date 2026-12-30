// The job "voice" of desktop.ci.ts: the whole way of a spoken order on a real Mac, measured. Words go to the dashboard as the
// page sends them, a stand-in session answers them (desktop.ci.claude.ts), the steps move TextEdit, and what TextEdit then shows
// is read by itself, not taken from the answer. The times are without the model's own.
import { join } from "node:path";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { ORDERS, WRITE_STEPS, WRITTEN } from "./desktop.ci.claude.ts";
import type { VoiceRow } from "./desktop.ci.report.ts";
import type { Machine } from "./desktop.ci.ts";

export const ROUNDS = 3;
export const CASE_MS = 60_000;
const STOP_AFTER_MS = 1_000, STOP_MAX_MS = 2_000, CLEAN_MS = 5_000;
/** The Mac may for a moment still be held by the voice itself; `desktop` then ends with this. */
const LATER = 75, BUSY_PAUSE_MS = 1_000, SHOWN = 300;
const MANAGER = "ci-voice", PAGE = "ci-voice-page";

const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
/** The `claude` of this job. launchd's PATH is short, so bun is named in full. */
export const claudeShim = (bun = process.execPath): string => `#!/bin/sh\nexec ${quoted(bun)} ${quoted(join(import.meta.dir, "desktop.ci.claude.ts"))} "$@"\n`;

const brief = (v: unknown) => JSON.stringify(v)?.slice(0, SHOWN) ?? "nothing";

interface Times { first: number | null; end: number | null }
interface Shows { app: string; title: string; text: string }

function caseRun(mac: Machine, turns: { n: number }) {
  const until = mac.now() + CASE_MS;
  const left = (): number => {
    const ms = until - mac.now();
    if (ms > 0) return ms;
    throw new Error(`the case did not end in ${CASE_MS / 1000} s`);
  };

  async function quick(what: QuickCall["do"], text?: string, limitMs = left()): Promise<QuickOut> {
    const call: QuickCall = { do: what, managerId: MANAGER, page: PAGE, turn: turns.n, ...(text ? { text } : {}) };
    const { status, body } = await mac.api("POST", "/api/quick", call, undefined, limitMs).catch((err: unknown) => {
      throw new Error(`POST /api/quick ${what}: no answer: ${(err as Error).message}`, { cause: err });
    });
    if (status !== 200) throw new Error(`POST /api/quick ${what} answered ${status}: ${brief(body)}`);
    return body as QuickOut;
  }

  async function desktop(args: string[]): Promise<string> {
    for (;;) {
      const { code, out, err, late } = await mac.run(["claude-manager", "desktop", ...args], { limitMs: left() });
      if (code === 0 && !late) return out;
      if (code !== LATER || late) throw new Error(`desktop ${args.join(" ")} ${late ? "did not end in time" : `ended with ${code}`}: ${`${err}\n${out}`.trim().slice(-SHOWN)}`);
      await mac.sleep(BUSY_PAUSE_MS);
    }
  }
  /** The last line that is JSON; a line before it says that the screen's words are data. */
  const json = <T>(out: string): T => JSON.parse(out.trim().split("\n").at(-1) ?? "") as T;

  /** What the front window really shows. `see` names what is in it but not what a text area holds, so `read` gets that. */
  async function shows(): Promise<Shows> {
    try {
      const snap = json<{ app: string; title: string }>(await desktop(["see", "--no-image", "--json"]));
      const read = json<{ done: { text?: string }[] }>(await desktop(["do", "read", "--json"]));
      return { app: snap.app, title: snap.title, text: (read.done[0]?.text ?? "").trim() };
    } finally {
      await mac.run(["claude-manager", "desktop", "release"], { limitMs: CLEAN_MS });
    }
  }

  /** `start`, `hint`, `go` as the page sends them, for a new turn. */
  async function order(words: string, times: Times): Promise<{ first: QuickOut; at: number }> {
    turns.n++;
    await quick("start");
    await quick("hint", words);
    const at = mac.now();
    const first = await quick("go", words);
    times.first = mac.now() - at;
    return { first, at };
  }

  async function answers(first: QuickOut): Promise<QuickOut[]> {
    const all = [first];
    while (all.at(-1)!.more === true) all.push(await quick("more"));
    return all;
  }

  async function writes(times: Times): Promise<void> {
    // An empty page first: text left by a round before would pass for this one's.
    await mac.run(["claude-manager", "desktop", "do", 'app "TextEdit"', "key cmd+a", "key delete"], { limitMs: left() });
    if ((await shows()).text === WRITTEN) throw new Error(`"${WRITTEN}" stood there before the order was spoken, so nothing can be told`);
    const { first, at } = await order(ORDERS.write, times);
    const all = await answers(first);
    times.end = mac.now() - at;
    const wrong = all.find((a) => a.kind !== "steps" || a.note !== undefined);
    if (wrong) throw new Error(`an answer is not plain steps: ${brief(wrong)}`);
    // An unsure step counts: what TextEdit shows below decides.
    const { did = [], unsure = [] } = all.at(-1)!;
    const lacks = WRITE_STEPS.filter((step) => ![...did, ...unsure].some((d) => d.startsWith(step)));
    if (lacks.length) throw new Error(`the last answer does not name ${lacks.join(", ")} as done: ${brief(all.at(-1))}`);
    const now = await shows();
    if (now.app !== "TextEdit" || now.text !== WRITTEN) throw new Error(`the answer says done, but the Mac shows ${brief(now)}`);
  }

  async function handsOver(times: Times): Promise<void> {
    const before = await shows();
    if (before.app !== "TextEdit") throw new Error(`TextEdit is not in front, so there is nothing to compare: ${brief(before)}`);
    const { first, at } = await order(ORDERS.hand, times);
    times.end = mac.now() - at;
    if (first.kind !== "pass" || first.note !== undefined || first.more === true) throw new Error(`not a plain pass: ${brief(first)}`);
    const after = await shows();
    if (brief(after) !== brief(before) || after.text !== before.text) throw new Error(`TextEdit changed: it showed ${brief(before)}, now ${brief(after)}`);
  }

  async function stops(times: Times): Promise<void> {
    const { first, at } = await order(ORDERS.wait, times);
    if (first.kind !== "steps" || first.more !== true) throw new Error(`there is nothing running to stop: ${brief(first)}`);
    await mac.sleep(STOP_AFTER_MS);
    const asked = mac.now();
    const stopped = await quick("stop");
    const took = mac.now() - asked;
    if (stopped.kind !== "steps" || took > STOP_MAX_MS) throw new Error(`stop answered after ${took} ms: ${brief(stopped)}`);
    const over = await quick("more");
    times.end = mac.now() - at;
    if (over.more === true) throw new Error(`it goes on after stop: ${brief(over)}`);
    await writes({ first: null, end: null }).catch((err: unknown) => {
      throw new Error(`the next order after stop: ${(err as Error).message}`, { cause: err });
    });
  }

  return {
    cases: [writes, handsOver, stops],
    /** After a failure: what still moves is stopped, so that the next case begins on a free Mac. */
    async clean(): Promise<void> {
      await quick("stop", undefined, CLEAN_MS);
    },
  };
}

/** TextEdit opens an empty page, not its file chooser, and macOS does not correct or capitalise what is typed. */
const SETTINGS = [
  ["com.apple.TextEdit", "NSShowAppCentricOpenPanelInsteadOfUntitledFile"],
  ["-g", "NSAutomaticCapitalizationEnabled"],
  ["-g", "NSAutomaticSpellingCorrectionEnabled"],
];

/** Each case three times. What is measured is kept after every case, so that a job that hangs still leaves it. */
export async function voice(mac: Machine, folder: string, got: (rows: VoiceRow[]) => void): Promise<number> {
  for (const [domain, key] of SETTINGS) {
    const { code, err } = await mac.run(["defaults", "write", domain!, key!, "-bool", "false"], { limitMs: CLEAN_MS });
    if (code !== 0) mac.say(`defaults write ${domain} ${key} ended with ${code}: ${err.trim()}`);
  }
  const rows: VoiceRow[] = [];
  const turns = { n: 0 };
  for (let round = 1; round <= ROUNDS; round++) {
    for (let n = 1; n <= 3; n++) {
      const times: Times = { first: null, end: null };
      const run = caseRun(mac, turns);
      const row: VoiceRow = { case: n, round, passed: true, first: null, end: null };
      try {
        await run.cases[n - 1]!(times);
      } catch (err) {
        row.passed = false;
        row.reason = (err as Error).message;
        await mac.run(["screencapture", "-x", join(folder, `voice-${n}-${round}.png`)], { limitMs: CLEAN_MS });
        await run.clean().catch((e: unknown) => mac.say(`case ${n}, round ${round}: not stopped: ${(e as Error).message}`));
      }
      rows.push(Object.assign(row, times));
      mac.say(`case ${n}, round ${round}: ${row.passed ? "passed" : `FAILED: ${row.reason}`}`);
      got(rows);
      await mac.write(join(folder, "voice.json"), `${JSON.stringify({ model: "stand-in, so the times are without the model's own", rows }, null, 2)}\n`);
    }
  }
  return rows.every((r) => r.passed) && rows.some((r) => r.end !== null) ? 0 : 1;
}
