/**
 * Measures video.stream.ts on this computer. Run only with a temporary HOME and CLAUDE_MANAGER_HOME:
 *   bun src/browser/video.stream.proof.ts <url> <tab title part> [seconds]
 * Both browsers are windowless, muted (--mute-audio) and on throwaway profiles.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome } from "./browser.chrome.ts";
import { buildLaunchArgs, ensureLaunchConfig, runtimeDir } from "./browser.launch.ts";
import { realRunner } from "./browser.runner.ts";
import { captureChromeArgs, ELEMENT_SENDER_JS, startSignal } from "./video.stream.ts";

const PANEL = { width: 400, height: 710 };
const [url, title, secondsArg] = process.argv.slice(2);
if (!url || !title) throw new Error("usage: video.stream.proof.ts <url> <tab title part> [seconds]");
const seconds = Number(secondsArg ?? 60);

const run = realRunner();
const chrome = await findChrome();
if (!chrome) throw new Error("no Chrome found");
ensureLaunchConfig();
const root = mkdtempSync(join(tmpdir(), "vstream-"));
const stamp = Date.now().toString(36).slice(-4);
const SRC = `v-src-${stamp}`;
const DST = `v-dst-${stamp}`;
const signal = startSignal();

async function ab(session: string, ...args: string[]): Promise<string> {
  const r = await run(["--session", session, ...args]);
  if (r.code !== 0) throw new Error(`${session} ${args[0]} failed (${r.code}): ${(r.err || r.out).slice(0, 300)}`);
  return r.out.trim();
}
/** Evaluates an expression in the session's current tab and returns its value. */
async function js<T>(session: string, expr: string): Promise<T> {
  const out = await ab(session, "eval", `(async () => JSON.stringify(await (${expr})))()`);
  return JSON.parse(JSON.parse(out.split("\n").at(-1)!)) as T;
}
const open = async (session: string, address: string, extra: string[]) => {
  const flags = buildLaunchArgs({ session, profileDir: join(root, session), chrome, extraChromeArgs: extra });
  const r = await run([...flags, "open", address]);
  if (r.code !== 0) throw new Error(`open ${session} failed: ${(r.err || r.out).slice(0, 300)}`);
};

/** The daemon of a session and everything it started, from ps (read only, nothing is signalled). */
async function processes(session: string): Promise<{ cpuSeconds: number; muted: boolean; count: number }> {
  const daemon = Number(readFileSync(join(runtimeDir(), `${session}.pid`), "utf8").trim());
  const rows = (await Bun.$`ps -axo pid=,ppid=,time=,command=`.text()).split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/.exec(l)).filter((m) => m !== null);
  const mine = new Set([daemon]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const m of rows) if (mine.has(Number(m[2])) && !mine.has(Number(m[1]))) (mine.add(Number(m[1])), (grew = true));
  }
  const own = rows.filter((m) => mine.has(Number(m[1])));
  const cpuSeconds = own.reduce((sum, m) => sum + m[3]!.split(":").reduce((t, part) => t * 60 + Number(part), 0), 0);
  const browsers = own.filter((m) => m[4]!.includes("--remote-debugging") && !m[4]!.includes("--type="));
  return { cpuSeconds, count: own.length, muted: browsers.length > 0 && browsers.every((m) => m[4]!.includes("--mute-audio")) };
}

/** In the video tab: unmute, and add up how far the playing video moves against the clock (survives next and loop). */
const WATCH = `(() => {
  const w = window.watch = { media: 0, wall: 0, hidden: 0, samples: 0 };
  let el, at, clock;
  clearInterval(window.watchTimer);
  window.watchTimer = setInterval(() => {
    const seen = (v) => { const r = v.getBoundingClientRect(); return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)); };
    const v = [...document.querySelectorAll("video")].sort((a, b) => (b.paused ? 0 : 1) - (a.paused ? 0 : 1) || seen(b) - seen(a))[0];
    const now = performance.now();
    if (!v) return;
    v.muted = false; v.volume = 1;
    if (el === v) { const d = v.currentTime - at; if (d >= 0 && d < 5) { w.media += d; w.wall += (now - clock) / 1000; } }
    el = v; at = v.currentTime; clock = now; w.samples++; if (document.hidden) w.hidden++;
    w.paused = v.paused; w.src = (v.currentSrc || "").slice(-40); w.size = v.videoWidth + "x" + v.videoHeight;
    const q = v.getVideoPlaybackQuality(); w.decoded = q.totalVideoFrames; w.dropped = q.droppedVideoFrames; w.time = v.currentTime;
  }, 250);
  return true;
})()`;
const CURRENT = `(() => ({ src: window.watch?.src, path: location.pathname }))()`;

/** Reads the test page's clock strip (16 black or white blocks, /tmp/claude/vwidget/page.ts) from presented pictures. */
const DELAY = `new Promise((done) => {
  const v = document.getElementById("v"), c = document.createElement("canvas"), found = [];
  c.width = 320; c.height = 20;
  const g = c.getContext("2d", { willReadFrequently: true });
  const end = Date.now() + 8000;
  const read = () => {
    const k = v.videoWidth / ${PANEL.width};
    g.drawImage(v, 0, 0, 320 * k, 20 * k, 0, 0, 320, 20);
    let t = 0;
    for (let i = 0; i < 16; i++) if (g.getImageData(i * 20 + 10, 10, 1, 1).data[0] > 128) t |= 1 << i;
    const d = (Date.now() - t + 65536) % 65536;
    if (d < 3000) found.push(d);
    if (Date.now() < end) v.requestVideoFrameCallback(read);
    else { found.sort((a, b) => a - b); done({ reads: found.length, medianMs: found[found.length >> 1], p95Ms: found[Math.floor(found.length * 0.95)] }); }
  };
  v.requestVideoFrameCallback(read);
})`;

const STATS = `(async () => {
  const out = { at: performance.now(), presented: window.presented };
  for (const s of (await window.pc.getStats()).values()) {
    if (s.type !== "inbound-rtp") continue;
    if (s.kind === "video") Object.assign(out, { decoded: s.framesDecoded, dropped: s.framesDropped, width: s.frameWidth, height: s.frameHeight, freezes: s.freezeCount, bytes: s.bytesReceived, jbDelay: s.jitterBufferDelay, jbCount: s.jitterBufferEmittedCount });
    else Object.assign(out, { energy: s.totalAudioEnergy, level: s.audioLevel, audioSeconds: s.totalSamplesDuration, audioBytes: s.bytesReceived });
  }
  // The same sound read from the received track itself, not from the statistics.
  const track = document.getElementById("v").srcObject.getAudioTracks()[0];
  const context = new AudioContext(), analyser = context.createAnalyser(), data = new Float32Array(analyser.fftSize = 2048);
  context.createMediaStreamSource(new MediaStream([track])).connect(analyser);
  await context.resume();
  await new Promise((next) => setTimeout(next, 500));
  analyser.getFloatTimeDomainData(data);
  Object.assign(out, { peak: Math.max(...data.map(Math.abs)), context: context.state, trackMuted: track.muted });
  await context.close();
  return out;
})()`;
/** In the helper tab: what the capture itself delivers, before the network. */
const SENDING = `(async () => {
  const out = {};
  for (const s of (await window.pc.getStats()).values()) {
    if (s.type === "media-source" && s.kind === "audio") Object.assign(out, { capturedEnergy: s.totalAudioEnergy, capturedLevel: s.audioLevel });
    if (s.type === "media-source" && s.kind === "video") Object.assign(out, { capturedFps: s.framesPerSecond, captured: s.width + "x" + s.height });
    if (s.type === "outbound-rtp" && s.kind === "video") Object.assign(out, { sentFps: s.framesPerSecond, sent: s.frameWidth + "x" + s.frameHeight, limit: s.qualityLimitationReason, encoder: s.encoderImplementation });
  }
  return out;
})()`;
type Stats =Record<"at" | "presented" | "decoded" | "dropped" | "width" | "height" | "freezes" | "bytes" | "jbDelay" | "jbCount" | "energy" | "level" | "audioSeconds" | "audioBytes" | "peak", number> & { context: string; trackMuted: boolean };

/** A real dashboard tab has had a click; the windowless receiver gets this instead, so its sound may play (into the mute). */
const RECEIVER_ARGS = ["--autoplay-policy=no-user-gesture-required"];
const report = (name: string, value: unknown) => console.log(`${name} ${JSON.stringify(value)}`);
const sleep = (ms: number) => Bun.sleep(ms);
/** MODE=element captures the <video> element in the page; anything else captures the tab from a helper tab. */
const element = process.env.MODE === "element";
const video = async () => void (element || (await ab(SRC, "tab", "t1")));
const helper = async () => void (element || (await ab(SRC, "tab", "t2")));
/** Runs an expression where window.pc of the sending side lives, leaving the helper tab in front. */
const onSender = async (expr: string) => (await helper(), js(SRC, expr));

try {
  // CHROME_FLAGS: extra flags to try against the low repaint rate; the mute check below still has to pass.
  await open(SRC, url, [...captureChromeArgs(title), ...(process.env.CHROME_FLAGS?.split(" ") ?? [])]);
  if (!(await processes(SRC)).muted) throw new Error("the source Chrome is not muted; stopping before any sound can play");
  if (process.env.PROBE) {
    report("commandLine", (await Bun.$`ps -axo command=`.text()).split("\n").find((l) => l.includes(join(root, SRC)) && !l.includes("--type=")));
    report("probe", await js(SRC, process.env.PROBE));
  }
  await ab(SRC, "set", "viewport", String(PANEL.width), String(PANEL.height));
  await sleep(6000);
  await ab(SRC, "press", "ArrowDown");
  await sleep(3000);
  await js(SRC, WATCH);
  report("page", await js(SRC, `({ title: document.title, viewport: innerWidth + "x" + innerHeight, videos: document.querySelectorAll("video").length })`));

  if (element) {
    const offer = await js(SRC, ELEMENT_SENDER_JS);
    await fetch(`${signal.url}/signal/offer`, { method: "POST", body: JSON.stringify(offer) });
    await open(DST, `${signal.url}/recv`, RECEIVER_ARGS);
    let answer = await fetch(`${signal.url}/signal/answer`);
    for (let i = 0; answer.status !== 200; i++) {
      if (i > 100) throw new Error("the receiving page sent no answer in 20 s");
      await sleep(200);
      answer = await fetch(`${signal.url}/signal/answer`);
    }
    await js(SRC, `window.cmAnswer(${await answer.text()})`);
  } else {
    await ab(SRC, "tab", "new", `${signal.url}/send`);
    await open(DST, `${signal.url}/recv`, RECEIVER_ARGS);
    await ab(SRC, "click", "#go");
    await sleep(4000);
    report("sender", await js(SRC, "window.state"));
  }
  if (!(await processes(DST)).muted) throw new Error("the receiving Chrome is not muted");

  // Tab capture: the video tab stays behind the helper tab for the whole run, so nobody looks at it.
  await video();
  await js(SRC, WATCH);
  await helper();
  await sleep(8000); // the sender starts at a low bitrate and resolution and ramps up
  report("sending", await onSender(SENDING));
  if (element) report("elementSender", await js(SRC, "window.cmState"));
  const cpu0 = { src: await processes(SRC), dst: await processes(DST) };
  const a = await js<Stats>(DST, STATS);
  await sleep(seconds * 1000);
  const b = await js<Stats>(DST, STATS);
  const cpu1 = { src: await processes(SRC), dst: await processes(DST) };
  const secs = (b.at - a.at) / 1000;
  const round = (n: number) => Math.round(n * 100) / 100;
  report("stream", {
    seconds: round(secs), decodedFps: round((b.decoded - a.decoded) / secs), presentedFps: round((b.presented - a.presented) / secs), dropped: b.dropped - a.dropped, freezes: b.freezes - a.freezes,
    size: `${b.width}x${b.height}`, mbit: round(((b.bytes - a.bytes) * 8) / secs / 1e6), jitterBufferMs: round(((b.jbDelay - a.jbDelay) / (b.jbCount - a.jbCount)) * 1000),
    audioEnergy: b.energy - a.energy, audioLevel: b.level, audioSeconds: round(b.audioSeconds - a.audioSeconds), audioKbit: round(((b.audioBytes - a.audioBytes) * 8) / secs / 1e3), peak: b.peak, context: b.context, trackMuted: b.trackMuted,
  });
  report("cpuPercentOfOneCore", { sourceChrome: round(((cpu1.src.cpuSeconds - cpu0.src.cpuSeconds) / secs) * 100), receivingChrome: round(((cpu1.dst.cpuSeconds - cpu0.dst.cpuSeconds) / secs) * 100), processes: cpu1.src.count });

  report("sendingAtEnd", await onSender(SENDING));
  await video();
  const w = await js<{ media: number; wall: number }>(SRC, "window.watch");
  report("sourceVideo", { ...w, speed: round(w.media / w.wall) });

  for (const [name, args] of [["ArrowDown", ["press", "ArrowDown"]], ["wheel", ["mouse", "wheel", "700"]]] as const) {
    const before = await js(SRC, CURRENT);
    if (name === "wheel") await ab(SRC, "mouse", "move", String(PANEL.width / 2), String(PANEL.height / 2));
    await ab(SRC, ...args);
    await sleep(2500);
    const after = await js(SRC, CURRENT);
    const s0 = await js<Stats>(DST, STATS);
    await sleep(3000);
    const s1 = await js<Stats>(DST, STATS);
    report(name, { before, after, fpsAfter: round((s1.decoded - s0.decoded) / 3), audioEnergyAfter: s1.energy - s0.energy });
  }

  // Only the test page carries the clock strip in its picture; a site's video does not.
  if (title === "vtest") report("delay", await js(DST, DELAY));
} finally {
  for (const s of [SRC, DST]) {
    const r = await run(["--session", s, "close"]);
    console.log(`close ${s} ${r.code}`);
  }
  signal.stop();
  rmSync(root, { recursive: true, force: true });
}
