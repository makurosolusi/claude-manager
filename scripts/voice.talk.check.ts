// Holds a real spoken conversation with a copy of the dashboard in a real Chrome, with recordings as the microphone, and says for
// each case what was sent to the manager and what happened to the reply. macOS only: its ringtones, Chrome and the local voices.
// How to run it, from the repository:
//   bun scripts/voice.talk.check.ts                          all talks once, about 40 s each
//   bun scripts/voice.talk.check.ts --only 7,14 --rounds 2   only these cases, twice
//   bun scripts/voice.talk.check.ts --tones --rounds 10      single tones and short sentences into a silent room
//   --json <file>   per turn what was heard, asked, answered and sent, and every event
//   --shots <dir>   pictures of the held words, wide and narrow
// It needs nothing else: it starts its own copy (port 5897) and its own Chrome (port 9584) under /tmp/claude/talk584 and ends both.
// The manager and the quick judge are a stand-in (voice.talk/claude.ts): no login is used, and the real model judges nothing here.
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { launchQaChrome, stopQaChrome, type QaChrome } from "./qa.chrome.ts";
import { CASES, lay, sceneOf, type Case, type Moments, type Slot } from "./voice.talk/cases.ts";
import { PROBE } from "./voice.talk/claude.ts";
import { logLines, makeCopy, publicEnv, setScene, startApp, type App, type Copy } from "./voice.talk/home.ts";
import { heardSounds, judge, ownWords, turnsOf, type Outcome, type PageEvent, type Played, type Turn } from "./voice.talk/judge.ts";
import { openPage, SELECTORS, type TalkPage } from "./voice.talk/page.ts";
import { isSpeech, loadSounds, render, RATE, wavOf, type Sound } from "./voice.talk/sounds.ts";
import { TONE_CASES, toneResult, toneTable } from "./voice.talk/tones.ts";

const DIR ="/tmp/claude/talk584";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CDP_PORT = 9584;
/** A microphone file is this long; no turn of a case listens longer. */
const MIC_S = 60;
/** After the last sound: 3 s of silence end a turn, then the judge and the countdown of 3 s before a message is sent. */
const QUIET_MS = 12_000;
/** After a tone that the page did not take for speech. */
const TONE_QUIET_MS = 3_000;
/** After an answer was spoken to its end. */
const AFTER_REPLY_MS = 1_500;
const CASE_MS = 100_000;
const WIDE = [1440, 900] as const, PHONE = [390, 844] as const;
/** How long Chrome takes to open the microphone; measured at every opening. */
let openMs = 300;

interface Result { round: number; id: string; title: string; status: "PASS" | "FAIL" | "LATER"; outcome: Outcome | null; played: Played[]; note: string; turns: Turn[]; events: PageEvent[] }

const { values: opt } = parseArgs({ options: { rounds: { type: "string", default: "1" }, only: { type: "string" }, json: { type: "string" }, shots: { type: "string" }, tones: { type: "boolean", default: false }, help: { type: "boolean", short: "h" } } });
if (opt.help) {
  console.log("Usage: bun scripts/voice.talk.check.ts [--tones] [--rounds <n>] [--only <case,case>] [--json <file>] [--shots <dir>]\n--tones: single tones and short sentences into a silent room, instead of the talks.\nExit code 1: a case that is not marked \"later\" failed or could not run.");
  process.exit(0);
}
const rounds = Number(opt.rounds);
const only = opt.only?.split(",").map((s) => s.trim());
const all = opt.tones ? TONE_CASES : CASES;
const chosen = all.filter((c) => !only || only.some((o) => c.id === o || c.id.replace(/\D+$/, "") === o));
if (!Number.isInteger(rounds) || rounds < 1 || !chosen.length) {
  console.error(`--rounds is a whole number from 1; --only names cases of ${all.map((c) => c.id).join(", ")}`);
  process.exit(1);
}
const clock = (t: number) => new Date(t).toLocaleTimeString("en-GB", { hour12: false });
const say = (line: string) => console.log(`${clock(Date.now())} ${line}`);

async function startChrome(mic: string): Promise<QaChrome> {
  // The launcher of the QA scripts takes the browser from CHROME_BIN: this one adds the microphone.
  const bin = join(DIR, "chrome");
  writeFileSync(bin, `#!/bin/sh\nexec '${CHROME}' --use-fake-ui-for-media-stream --use-fake-device-for-media-stream '--use-file-for-fake-audio-capture=${mic}%noloop' --autoplay-policy=no-user-gesture-required --mute-audio --disable-features=AudioServiceSandbox,AudioServiceOutOfProcess --disable-background-timer-throttling "$@"\n`);
  chmodSync(bin, 0o755);
  for (const name of Object.keys(process.env)) if (!(name in publicEnv(process.env))) delete process.env[name];
  process.env.CHROME_BIN = bin;
  const chrome = await launchQaChrome({ port: CDP_PORT, profileDir: join(DIR, "chrome-profile") });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => r.ok, () => false)) return chrome;
    await Bun.sleep(100);
  }
  await stopQaChrome(chrome.pid);
  throw new Error("Chrome did not start");
}

async function talk(c: Case, copy: Copy, app: App, mic: string, sound: (s: Sound) => Float32Array, shots: string | null, round: number): Promise<{ outcome: Outcome; played: Played[]; events: PageEvent[]; turns: Turn[] }> {
  const began = Date.now();
  const events: PageEvent[] = [];
  const mics: number[] = [], moments: Moments & { mics: number[] } = { mics };
  const sounding = new Set<number>();
  let slots: Slot[] = [], lastPost = 0, lastClipOver = 0, asked = 0, shot = false, pressed = false;
  const jobs: Promise<unknown>[] = [];
  const lengthMs = (s: Sound) => (sound(s).length / RATE) * 1000;
  const heldNow = async (text: string) => {
    if (shots && !shot) {
      shot = true;
      const name = join(shots, `case-${c.id}-round-${round}`);
      await page.picture(`${name}-1440x900.png`, ...WIDE);
      await page.picture(`${name}-390x844.png`, ...PHONE);
    }
    if (c.pressSend && !pressed) { pressed = true; say(`  Kirim pressed ${c.pressSend} times on "${text}"`); await page.press(SELECTORS.send, c.pressSend); }
  };
  const on = (e: PageEvent) => {
    events.push(e);
    if (e.ev === "clip") sounding.add(e.clip);
    else if (e.ev === "clipOver") { if (sounding.delete(e.clip)) lastClipOver = e.t; } // a clip that ended is also stopped afterwards
    else if (e.ev === "open") openMs = e.t - asked;
    else if (e.ev === "post") lastPost = e.t;
    else if (e.ev === "held" && e.text) jobs.push(heldNow(e.text));
    else if (e.ev === "mic") {
      // The file begins when the microphone is open, not now; it takes as long as the last time.
      const now = Date.now() + openMs;
      asked = Date.now();
      if (e.over) {
        if (c.home && moments.over === undefined) jobs.push(page.goHome());
        moments.over ??= now;
      } else {
        mics.push(now);
        moments.listen ??= now;
        if (moments.over !== undefined && lastClipOver && !sounding.size) moments.replied ??= lastClipOver;
      }
      slots = lay(c.steps, moments, lengthMs);
      // Chrome reads the file from its beginning each time a microphone opens, so it holds what sounds from now on.
      writeFileSync(`${mic}.new`, wavOf(render(slots.map((s) => ({ at: s.from, samples: sound(s.step.sound) })), now, MIC_S)));
      renameSync(`${mic}.new`, mic);
      jobs.push(page.letOpen(e.id));
    }
  };
  setScene(copy, sceneOf(c));
  const page: TalkPage = await openPage({ port: CDP_PORT, url: app.url, companion: c.home ?? "on", on, say });
  try {
    await page.waitFor(SELECTORS.start, 30_000);
    await page.press(SELECTORS.start);
    const over = () => {
      const now = Date.now(), end = slots.at(-1)?.to ?? Infinity;
      if (opt.tones) return lastPost ? now > lastPost + 300 : now > end + (events.some((e) => (e.ev === "words" && e.text) || (e.ev === "voice" && e.p >= 0.5)) ? QUIET_MS : TONE_QUIET_MS);
      const answered = !lastPost || (lastClipOver > lastPost && !sounding.size && now - lastClipOver > AFTER_REPLY_MS);
      // The last word of a case without friends is its order; nothing comes after the answer.
      return slots.length === c.steps.length && answered && now > (c.steps.length === 1 && lastPost ? end : end + QUIET_MS);
    };
    while (!over() && Date.now() - began < CASE_MS) await Bun.sleep(100);
    if (Date.now() - began >= CASE_MS) say(`  the case took longer than ${CASE_MS / 1000} s`);
    await Promise.all(jobs);
    await page.press(SELECTORS.end).catch(() => undefined); // it may have ended by itself
  } finally {
    await page.close();
  }
  const ended = Date.now();
  const runs = await app.probe();
  const played = heardSounds(events, c.steps.map((step) => {
    const s = slots.find((x) => x.step === step);
    return { name: step.name, from: s?.from ?? ended, to: s?.to ?? ended, over: step.after === "over", text: isSpeech(step.sound) ? step.sound.text : null };
  }));
  const log = logLines(copy).filter((l) => l.at >= began);
  const prompts = log.flatMap((l) => (l.kind === "prompt" && !l.text.includes(PROBE) ? [{ at: l.at, text: ownWords(l.text) }] : []));
  return { outcome: judge(c.expect, events, played, prompts, runs), played, events, turns: turnsOf(events, log.flatMap((l) => (l.kind === "quick" ? [l] : []))) };
}

const seconds = (ms: number | null) => (ms === null ? "-" : `${(ms / 1000).toFixed(1)} s`);
function table(results: readonly Result[]): string {
  const rows = results.map((r) => {
    const o = r.outcome;
    const reply = !o ? "-" : o.reply.how + (o.reply.pausedMs ? ` ${seconds(o.reply.pausedMs)}` : "") + (o.reply.quietMs !== null ? ` (quiet after ${seconds(o.reply.quietMs)})` : "");
    return `| ${r.id}.${r.round} | ${r.title} | ${r.status} | ${o ? o.sent.map((s) => `"${s}"`).join("; ") || "nothing" : "-"} | ${o ? o.held.map((s) => `"${s}"`).join("; ") || "no" : "-"} | ${reply} | ${seconds(o?.answerMs ?? null)} | ${r.note} |`;
  });
  return ["| case.round | what | result | sent to the manager | held line | reply | answer after | why |", "|---|---|---|---|---|---|---|---|", ...rows].join("\n");
}

const shots = opt.shots ? resolve(opt.shots) : null;
if (shots) mkdirSync(shots, { recursive: true });
const results: Result[] = [];
let app: App | null = null, chrome: QaChrome | null = null, closing: Promise<void> | null = null;
const close = () => (closing ??= (async () => {
  if (chrome) {
    await stopQaChrome(chrome.pid);
    for (let i = 0; i < 50 && await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then(() => true, () => false); i++) await Bun.sleep(100);
  }
  const left = await app?.stop();
  if (left?.length) console.error(`still running: ${left.join(", ")}`);
  rmSync(join(DIR, "home"), { recursive: true, force: true });
  rmSync(join(DIR, "chrome-profile"), { recursive: true, force: true });
})());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void close().finally(() => process.exit(1)));

try {
  const copy = await makeCopy(DIR);
  process.env.CLAUDE_MANAGER_HOME = copy.app;
  const sound = await loadSounds(join(DIR, "sounds"), chosen.flatMap((c) => c.steps.map((s) => s.sound)));
  say("the sounds are ready");
  app = await startApp(copy);
  if (!(await app.probe())) throw new Error("the stand-in did not write down a message, so no case would prove anything");
  say("the copy of the app is ready");
  const mic = join(DIR, "mic.wav");
  writeFileSync(mic, wavOf(render([], 0, MIC_S)));
  chrome = await startChrome(mic);
  for (let round = 1; round <= rounds; round++) for (const c of chosen) {
    const base = { round, id: c.id, title: c.title };
    say(`case ${c.id}, round ${round}: ${c.title}`);
    try {
      const { outcome, played, events, turns } = await talk(c, copy, app, mic, sound, shots, round);
      const status = outcome.pass ? "PASS" : c.later ? "LATER" : "FAIL";
      results.push({ ...base, status, outcome, played, note: [c.later && `later: ${c.later}`, ...outcome.why].filter(Boolean).join("; "), turns, events });
    } catch (err) {
      results.push({ ...base, status: "FAIL", outcome: null, played: [], note: `the case broke off: ${(err as Error).message}`, turns: [], events: [] });
    }
    say(`  ${results.at(-1)!.status} ${results.at(-1)!.note}`);
    if (opt.json) await Bun.write(opt.json, JSON.stringify(results, null, 2)); // also what a run that is stopped has found
  }
} catch (err) {
  console.error((err as Error).stack);
  process.exitCode = 1;
} finally {
  await close();
}
if (opt.tones) {
  const rows = chosen.map((c) => {
    const runs = results.filter((r) => r.id === c.id && r.outcome);
    const p = runs[0]?.played[0];
    return { title: c.title, soundMs: p ? p.to - p.from : 0, runs: runs.map((r) => toneResult(r.events, r.outcome!.sent.map((text) => ({ at: 0, text })))) };
  });
  console.log(`\n${toneTable(rows)}`);
} else if (results.length) console.log(`\n${table(results)}`);
if (results.some((r) => r.status === "FAIL")) process.exitCode = 1;
process.exit();
