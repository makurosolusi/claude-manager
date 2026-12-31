// Holds a real spoken conversation with a copy of the dashboard in a real Chrome, with recordings as the microphone, and says for
// each case what was sent to the manager and what happened to the reply. macOS only: its ringtones, Chrome and the local voices.
// How to run it, from the repository:
//   bun scripts/voice.talk.check.ts                          all talks once, about 40 s each
//   bun scripts/voice.talk.check.ts --only 7,14 --rounds 2   only these cases, twice
//   bun scripts/voice.talk.check.ts --tones --rounds 10      single tones and short sentences into a silent room
//   --tv <folder>   the recordings in it (wav, m4a, mp3, flac) are the television of cases 5, 16 and 19 to 21: made voices sound too alike
//   --json <file>   per turn what was heard, asked, answered and sent, and every event
//   --shots <dir>   pictures of the held words, wide and narrow
// It judges a page that opens a microphone for each turn and one that keeps it alike; how many a case opened stands in the table.
// The page gets the sounds as they are, as loud as they were made: Chrome's own gain control, noise suppression and echo canceller
// never touch them. So this proves nothing about those three, nor about how loud a quiet voice would be made.
// It needs nothing else: it starts its own copy (port 5897) and its own Chrome (port 9584) under /tmp/claude/talk584 and ends both.
// The manager and the quick judge are a stand-in (voice.talk/claude.ts): no login is used, and the real model judges nothing here.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { launchQaChrome, stopQaChrome, type QaChrome } from "./qa.chrome.ts";
import { CASES, casesOf, lay, overFrom, overReply, sceneOf, type Case, type Moments, type Slot, type Step } from "./voice.talk/cases.ts";
import { promptsOf } from "./voice.talk/claude.ts";
import { logLines, makeCopy, publicEnv, setScene, startApp, type App, type Copy } from "./voice.talk/home.ts";
import { heardSounds, judge, lastIsWhole, micUse, replyCell, seconds, turnsOf, type Outcome, type PageEvent, type Played, type Turn } from "./voice.talk/judge.ts";
import { openPage, SELECTORS, type TalkPage } from "./voice.talk/page.ts";
import { gainOf, isSpeech, loadSounds, recordings, room, RATE, type Sound } from "./voice.talk/sounds.ts";
import { TONE_CASES, toneResult, toneTable } from "./voice.talk/tones.ts";

const DIR ="/tmp/claude/talk584";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CDP_PORT = 9584;
/** The noise of the room is this long and then begins again. */
const ROOM_S = 10;
/** A sound that is laid later than this lost its beginning. */
const LATE_MS = 50;
/** After the last sound: 3 s of silence end a turn, then the judge and the countdown of 3 s before a message is sent. */
const QUIET_MS = 12_000;
/** After a tone that the page did not take for speech. */
const TONE_QUIET_MS = 3_000;
/** After an answer was spoken to its end. */
const AFTER_REPLY_MS = 1_500;
/** A reply that is silent this long with sentences left will not go on; a busy computer takes up to 12 s for one. */
const GIVE_UP_MS = 20_000;
/** After the start button was pressed, End stands in its place in this time. */
const BEGIN_MS = 5_000;
/** After End was pressed in the header: a talk that did not end begins another turn in this time. */
const ENDED_MS = 4_000;
/** The longest case: 45 s of television over a reply, which may take the rest of its 15 s only then. */
const CASE_MS = 140_000;
const WIDE = [1440, 900] as const, PHONE = [390, 844] as const;

interface Result { round: number; id: string; title: string; status: Outcome["result"]; outcome: Outcome | null; mic: ReturnType<typeof micUse> | null; played: Played[]; note: string; turns: Turn[]; events: PageEvent[] }

const { values: opt } = parseArgs({ options: { rounds: { type: "string", default: "1" }, only: { type: "string" }, tv: { type: "string" }, json: { type: "string" }, shots: { type: "string" }, tones: { type: "boolean", default: false }, help: { type: "boolean", short: "h" } } });
if (opt.help) {
  console.log("Usage: bun scripts/voice.talk.check.ts [--tones] [--rounds <n>] [--only <case,case>] [--tv <folder>] [--json <file>] [--shots <dir>]\n--tones: single tones and short sentences into a silent room, instead of the talks.\n--tv: the recordings in this folder are the television, instead of made voices.\nSLOW: all was right, but a reply was silent for more than 2.5 s between two sentences.\nExit code 1: a case failed, was slow or could not run.");
  process.exit(0);
}
let tv: Sound[] | null = null;
try {
  if (opt.tv !== undefined) tv = recordings(opt.tv);
} catch (err) {
  console.error(`--tv: ${(err as Error).message}`);
  process.exit(1);
}
const rounds = Number(opt.rounds);
const only = opt.only?.split(",").map((s) => s.trim());
const all = opt.tones ? TONE_CASES : tv ? casesOf(tv) : CASES;
const chosen = all.filter((c) => !only || only.some((o) => c.id === o || c.id.replace(/\D+$/, "") === o));
if (!Number.isInteger(rounds) || rounds < 1 || !chosen.length) {
  console.error(`--rounds is a whole number from 1; --only names cases of ${all.map((c) => c.id).join(", ")}`);
  process.exit(1);
}
const clock = (t: number) => new Date(t).toLocaleTimeString("en-GB", { hour12: false });
const say = (line: string) => console.log(`${clock(Date.now())} ${line}`);

async function startChrome(): Promise<QaChrome> {
  // The launcher of the QA scripts takes the browser from CHROME_BIN: this one adds what a talk needs. The page is given its sound by
  // voice.talk/page.ts; the fake device only keeps the real microphone out of reach.
  const bin = join(DIR, "chrome");
  writeFileSync(bin, `#!/bin/sh\nexec '${CHROME}' --use-fake-ui-for-media-stream --use-fake-device-for-media-stream --autoplay-policy=no-user-gesture-required --mute-audio --disable-features=AudioServiceSandbox,AudioServiceOutOfProcess --disable-background-timer-throttling "$@"\n`);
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

async function talk(c: Case, copy: Copy, app: App, sound: (s: Sound) => Float32Array, shots: string | null, round: number): Promise<{ outcome: Outcome; load: number | undefined; played: Played[]; events: PageEvent[]; turns: Turn[] }> {
  const began = Date.now();
  const events: PageEvent[] = [];
  const mics: number[] = [], moments: Moments & { mics: number[] } = { mics };
  const sounding = new Set<number>();
  let slots: Slot[] = [], lastPost = 0, lastClipOver = 0, lastClip = 0, overTurn: number | null = null, shot = false, pressed = false;
  /** The load average when a clip began. */
  const loads = new Map<number, number>();
  const jobs: Promise<unknown>[] = [], broken: string[] = [];
  const job = (work: Promise<unknown>) => jobs.push(work.catch((err: unknown) => broken.push(`the check could not do its part: ${(err as Error).message}`)));
  /** One at a time: a picture changes the size of the page, so a press must wait for it. */
  let screen: Promise<void> = Promise.resolve();
  const onScreen = (work: () => Promise<void>) => { const done = screen.then(work); screen = done.catch(() => undefined); return done; };
  const lengthMs = (s: Sound) => (sound(s).length / RATE) * 1000;
  const until = (t: number) => Bun.sleep(Math.max(0, t - Date.now()));
  const pauseReply = async (over: number, { afterMs, goOnMs }: NonNullable<Case["pause"]>) => {
    await until(over + afterMs);
    await onScreen(() => page.press(SELECTORS.pause, 1, "Jeda"));
    events.push({ t: Date.now(), ev: "press", what: "pause" });
    await until(slots.at(-1)!.to + goOnMs);
    await onScreen(async () => {
      events.push({ t: Date.now(), ev: "press", what: "go on" });
      await page.press(SELECTORS.pause, 1, "Lanjutkan");
    });
  };
  const heldNow = async (text: string) => {
    if (shots && !shot) {
      shot = true;
      const name = join(shots, `case-${c.id}-round-${round}`);
      await page.picture(`${name}-1440x900.png`, ...WIDE);
      await page.picture(`${name}-390x844.png`, ...PHONE);
    }
    if (c.pressSend && !pressed) { pressed = true; say(`  Kirim pressed ${c.pressSend} times on "${text}"`); await page.press(SELECTORS.send, c.pressSend); }
  };
  /** The number of each step's sound in the page, and the steps that were laid: each one sounds once, whether a turn runs then or not. */
  const loaded = new Map<Step, number>(), laid = new Set<Step>();
  const layNow = () => {
    slots = lay(c.steps, moments, lengthMs);
    const next = slots.filter((s) => !laid.has(s.step));
    const gain = gainOf(next.map((s) => ({ at: s.from, samples: sound(s.step.sound) })));
    for (const { step, from } of next) {
      laid.add(step);
      job(page.play(loaded.get(step)!, from, gain).then((late) => { if (late > LATE_MS) throw new Error(`"${step.name}" was laid ${Math.round(late)} ms too late`); }));
    }
  };
  /** The page listens over the reply, and the reply sounds. */
  const overBegins = () => {
    if (overTurn === null || moments.over !== undefined || !sounding.size) return;
    const at = moments.over = overFrom(overTurn, lastClip);
    if (c.elsewhere) job(until(at).then(() => page.goElsewhere()));
    if (c.pause) job(pauseReply(at, c.pause));
    layNow();
  };
  const on = (e: PageEvent) => {
    events.push(e);
    if (e.ev === "clip") { sounding.add(e.clip); lastClip = e.t; loads.set(e.t, loadavg()[0]!); overBegins(); }
    else if (e.ev === "clipOver") { if (sounding.delete(e.clip)) lastClipOver = e.t; } // a clip that ended is also stopped afterwards
    else if (e.ev === "post") lastPost = e.t;
    else if (e.ev === "held" && e.text) { const { text } = e; job(onScreen(() => heldNow(text))); }
    else if (e.ev === "mic") {
      if (e.over) { overTurn ??= e.t; return overBegins(); }
      mics.push(e.t);
      moments.listen ??= e.t;
      // Between two sentences of a slow reply the page listens too; the reply is not over then.
      if (moments.over !== undefined && !sounding.size && lastIsWhole(events)) moments.replied ??= lastClipOver;
      layNow();
    }
  };
  setScene(copy, sceneOf(c));
  const page: TalkPage = await openPage({ port: CDP_PORT, url: app.url, companion: c.elsewhere ?? "on", on, say });
  try {
    await page.waitFor(SELECTORS.start, 30_000);
    await page.load(room(ROOM_S));
    for (const step of c.steps) loaded.set(step, await page.load(sound(step.sound)));
    await page.waitFor(SELECTORS.replies, 30_000); // before that the start button still moves, and the press would switch the replies on
    await page.press(SELECTORS.start);
    await page.waitFor(SELECTORS.end, BEGIN_MS).catch(async () => {
      const file = join(DIR, `case-${c.id}-round-${round}-no-talk.png`);
      await page.picture(file, ...WIDE);
      throw new Error(`the talk did not begin after the press on its button, see ${file}`);
    });
    const over = () => {
      const now = Date.now(), end = slots.at(-1)?.to ?? Infinity;
      if (opt.tones) return lastPost ? now > lastPost + 300 : now > end + (events.some((e) => (e.ev === "words" && e.text) || (e.ev === "voice" && e.p >= 0.5)) ? QUIET_MS : TONE_QUIET_MS);
      const silentMs = lastClipOver > lastPost && !sounding.size ? now - lastClipOver : 0;
      if (silentMs > GIVE_UP_MS && now > end + QUIET_MS && !lastIsWhole(events)) return true; // what waits for the end of the reply never comes
      const answered = !lastPost || (silentMs > AFTER_REPLY_MS && lastIsWhole(events));
      // The last word of a case without friends is its order; nothing comes after the answer.
      return slots.length === c.steps.length && answered && now > (c.steps.length === 1 && lastPost ? end : end + QUIET_MS);
    };
    while (!over() && Date.now() - began < CASE_MS) await Bun.sleep(100);
    if (Date.now() - began >= CASE_MS) say(`  the case took longer than ${CASE_MS / 1000} s`);
    await Promise.all(jobs);
    if (c.expect.ended) {
      job(page.press(SELECTORS.headerEnd).then(() => { events.push({ t: Date.now(), ev: "press", what: "end" }); return Bun.sleep(ENDED_MS); }));
      await Promise.all(jobs);
    }
    await page.press(SELECTORS.end).catch(() => undefined); // it may have ended by itself
  } finally {
    await page.close();
  }
  const ended = Date.now();
  const runs = await app.probe();
  const played = heardSounds(events, c.steps.map((step) => {
    const s = slots.find((x) => x.step === step);
    return { name: step.name, from: s?.from ?? ended, to: s?.to ?? ended, over: overReply(c.steps, step), text: isSpeech(step.sound) ? step.sound.text : null };
  }));
  const log = logLines(copy).filter((l) => l.at >= began);
  const outcome = judge(c.expect, events, played, promptsOf(log, began), runs);
  if (broken.length) { outcome.result = "FAIL"; outcome.why.push(...broken); }
  return { outcome, load: outcome.slow ? loads.get(outcome.slow.until) : undefined, played, events, turns: turnsOf(events, log.flatMap((l) => (l.kind === "quick" ? [l] : []))) };
}

function table(results: readonly Result[]): string {
  const rows = results.map((r) => {
    const o = r.outcome;
    const reply = o ? replyCell(o.reply) : "-";
    return `| ${r.id}.${r.round} | ${r.title} | ${r.status} | ${o ? o.sent.map((s) => `"${s}"`).join("; ") || "nothing" : "-"} | ${o ? o.held.map((s) => `"${s}"`).join("; ") || "no" : "-"} | ${reply} | ${seconds(o?.answerMs ?? null)} | ${seconds(o?.sentMs ?? null)} | ${r.mic?.opened ?? "-"} | ${r.mic?.loudest?.toFixed(3) ?? "none"} | ${r.note} |`;
  });
  return ["| case.round | what | result | sent to the manager | held line | reply | answer after | sent after his last word (19, 20) | microphones opened | loudest level heard | why |", "|---|---|---|---|---|---|---|---|---|---|---|", ...rows].join("\n");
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

say(tv ? `the television is recorded: ${tv.length} files of ${opt.tv}` : "the television is made");
try {
  const copy = await makeCopy(DIR);
  process.env.CLAUDE_MANAGER_HOME = copy.app;
  const sound = await loadSounds(join(DIR, "sounds"), chosen.flatMap((c) => c.steps.map((s) => s.sound)));
  say("the sounds are ready");
  app = await startApp(copy);
  if (!(await app.probe())) throw new Error("the stand-in did not write down a message, so no case would prove anything");
  say("the copy of the app is ready");
  chrome = await startChrome();
  for (let round = 1; round <= rounds; round++) for (const c of chosen) {
    const base = { round, id: c.id, title: c.title };
    say(`case ${c.id}, round ${round}: ${c.title}`);
    try {
      const { outcome, load, played, events, turns } = await talk(c, copy, app, sound, shots, round);
      const slow = outcome.slow ? [`a reply was silent for ${seconds(outcome.slow.ms)} between two sentences, load average ${load?.toFixed(1) ?? "not known"}`] : [];
      results.push({ ...base, status: outcome.result, outcome, mic: micUse(events, played), played, note: [...outcome.why, ...slow].join("; "), turns, events });
    } catch (err) {
      results.push({ ...base, status: "FAIL", outcome: null, mic: null, played: [], note: `the case broke off: ${(err as Error).message}`, turns: [], events: [] });
    }
    const { status, mic, note } = results.at(-1)!;
    say(`  ${status}${mic ? `, microphones opened: ${mic.opened}, loudest level heard: ${mic.loudest?.toFixed(3) ?? "none"}` : ""} ${note}`);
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
if (results.some((r) => r.status !== "PASS")) process.exitCode = 1;
process.exit();
