// Fake agent-browser CLI for tests. Run via the wrapper that fake.ab.helper.ts writes; state lives in $FAKE_AB_DIR.
// Each session has a detached daemon (this script with --daemon, fake.ab.daemon.ts) that hosts a control HTTP server and the stream WebSocket.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tabVerb } from "./fake.ab.tabs";
import { batchSteps, fieldValue, observation, tree, waitVerb } from "./fake.ab.verbs";
import { daemon, knobs, readJson, sdir, type SessionState, sfile, stateDir } from "./fake.ab.daemon";

export { homeDir, type Knobs, type SessionState, TINY_JPEG, writeJsonAtomic } from "./fake.ab.daemon";
export const FAKE_VERSION = "0.45.1";
// 8x8 PNG, so screenshots decode as real images.
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAD0lEQVR4nGNowAEYhpYEAILzYAGc7g8kAAAAAElFTkSuQmCC", "base64");

function writePng(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, TINY_PNG);
}

/** The EBML header every webm starts with, then filler: a recording as far as the checks look. */
const TINY_WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2048, 7)]);

export const FAKE_CDP_URL = "ws://127.0.0.1:9/devtools/browser/FAKE"; // what `get cdp-url` says unless <id>.cdpurl.json (a JSON string) holds another

// Errors print like the real CLI: JSON on stdout under --json, else "✗ msg" on stderr; exit 1.
let jsonMode = false;
const fail = (m: string): never => {
  if (jsonMode) process.stdout.write(`${JSON.stringify({ success: false, error: m })}\n`); else process.stderr.write(`✗ ${m}\n`);
  process.exit(1);
};
const ok = (data: unknown, text: string) => console.log(jsonMode ? JSON.stringify({ success: true, data }) : text);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function loadSession(id: string): SessionState | null {
  const s = readJson<SessionState | null>(sfile(id), null);
  return s && alive(s.pid) ? s : null;
}

async function ctl(id: string, path: string): Promise<any> {
  const s = loadSession(id) ?? fail(`no session ${id}`);
  const r = await fetch(`http://127.0.0.1:${s.ctl}${path}`, { method: "POST" });
  return r.json();
}

// ---- cookie jar + page fetch (so a profile really keeps a login between runs) ----
async function visit(url: string, jarPath: string): Promise<{ status: number; text: string; url: string }> {
  const jar = readJson<Record<string, string>>(jarPath, {});
  let cur = url;
  for (let hop = 0; hop < 5; hop++) {
    // The browser's own empty page: nothing to fetch. Bun's fetch looks it up as a host name, which only some name servers answer.
    if (cur === "about:blank") return { status: 200, text: "", url: cur };
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(cur, { redirect: "manual", headers: cookie ? { cookie } : {} });
    for (const sc of res.headers.getSetCookie()) {
      const [kv = "", ...attrs] = sc.split(";");
      const [k = "", ...v] = kv.split("=");
      if (attrs.some((a) => /max-age=0/i.test(a))) delete jar[k.trim()]; else jar[k.trim()] = v.join("=");
    }
    writeFileSync(jarPath, JSON.stringify(jar));
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) { cur = new URL(loc, cur).href; continue; }
    return { status: res.status, text: await res.text(), url: cur };
  }
  return fail(`too many redirects from ${url}`);
}
const textOf = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

// ---- CLI ----
type Parsed = { session: string; profile: string | null; headed: boolean; executablePath: string | null; args: string[]; json: boolean; observe: boolean; rest: string[] };
function parse(argv: string[]): Parsed {
  const p: Parsed = { session: "default", profile: null, headed: false, executablePath: null, args: [], json: false, observe: false, rest: [] };
  const next = (i: number) => argv[i] ?? fail("missing flag value");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--session") p.session = next(++i);
    else if (a === "--profile") p.profile = next(++i);
    else if (a === "--executable-path") p.executablePath = next(++i);
    else if (a === "--args") p.args = next(++i).split("\n").filter(Boolean);
    else if (a === "--headed") p.headed = true;
    else if (a === "--json") p.json = true;
    else if (a === "--observe") p.observe = true;
    else if (a === "--config" || a === "--download-path" || a === "--init-script") next(++i); // accepted and ignored; it stays in calls.jsonl
    else p.rest.push(a ?? "");
  }
  return p;
}

async function openSession(p: Parsed, url: string, script: string) {
  if (loadSession(p.session)) return;
  if (p.profile) {
    mkdirSync(p.profile, { recursive: true });
    const lock = join(p.profile, "SingletonLock");
    const holder = readJson<{ pid: number; session: string } | null>(lock, null);
    if (holder && alive(holder.pid)) fail(`Browser launch failed: Failed to create a ProcessSingleton for your profile directory (profile in use by ${holder.session}, pid ${holder.pid})`);
  }
  const init = { id: p.session, url, profile: p.profile, headed: p.headed, executablePath: p.executablePath, args: p.args, createdAt: Date.now() };
  // The state dir in argv lets a test tell this daemon from a process that reused its pid.
  const child = Bun.spawn([process.execPath, script, "--daemon", p.session, JSON.stringify(init), stateDir()], { env: process.env, stdio: ["ignore", "ignore", "ignore"], detached: true });
  child.unref();
  for (let i = 0; i < 200 && !loadSession(p.session); i++) await Bun.sleep(25);
  const s = loadSession(p.session) ?? fail(`daemon for ${p.session} did not start`);
  if (p.profile) writeFileSync(join(p.profile, "SingletonLock"), JSON.stringify({ pid: s.pid, session: p.session }));
}

export async function main(argv = process.argv.slice(2), script = process.argv[1] ?? ""): Promise<void> {
  mkdirSync(sdir(), { recursive: true });
  if (argv[0] === "--daemon") return daemon(argv[1] ?? "", JSON.parse(argv[2] ?? "{}"));
  appendFileSync(join(stateDir(), "calls.jsonl"), `${JSON.stringify({ argv, pid: process.pid })}\n`);
  if (argv.includes("--version")) return void console.log(`agent-browser ${process.env.FAKE_AB_VERSION ?? FAKE_VERSION}`);
  const p = parse(argv);
  jsonMode = p.json;
  const [verb, ...args] = p.rest;
  const jar = (id: string, prof: string | null) => (prof ? join(prof, "fake-cookies.json") : join(sdir(), `${id}.jar.json`));
  const state = () => loadSession(p.session) ?? fail(`session ${p.session} is not running`);

  if (verb === "open") {
    const url = args[0] ?? fail("open needs a url");
    await openSession(p, url, script);
    const s = state();
    await Bun.sleep(knobs().navMs ?? 0);
    const r = await visit(url, jar(s.id, s.profile));
    await ctl(s.id, `/url?u=${encodeURIComponent(r.url)}`); // the daemon keeps the url and tells the stream
    writeFileSync(join(sdir(), `${s.id}.page.txt`), textOf(r.text));
    console.log(`${r.status} ${r.url}`);
    if (p.observe) console.log(observation(s.id));
  } else if (verb === "back" || verb === "forward" || verb === "reload") {
    state();
    await Bun.sleep(knobs().navMs ?? 0); // a slow page, for the loading flag and the timeout
    appendFileSync(join(sdir(), `${p.session}.nav.jsonl`), `${JSON.stringify({ verb })}\n`);
    if (knobs().navFail) fail(knobs().navFail!);
    console.log(verb);
  } else if (verb === "snapshot") {
    state();
    console.log(tree(p.session));
  } else if (verb === "get") {
    const s = state();
    const text = readFileSync(join(sdir(), `${s.id}.page.txt`), "utf8");
    if (args[0] === "url") ok({ url: s.url }, s.url);
    else if (args[0] === "title") ok({ title: "test page" }, "test page");
    else if (args[0] === "text") ok({ text: args[1] ? text : fail("get text requires a selector") }, text);
    else if (args[0] === "attr") { const v = args[1]?.startsWith("@pw") && args[2] === "type" ? "password" : "text"; ok({ value: v }, v); } // a selector starting @pw is a password field
    else if (args[0] === "value") ok({ value: fieldValue(s.id, args[1] ?? "") }, fieldValue(s.id, args[1] ?? ""));
    else if (args[0] === "cdp-url") { const u = readJson<string | null>(join(sdir(), `${s.id}.cdpurl.json`), null) ?? FAKE_CDP_URL; ok({ cdpUrl: u }, u); }
    else fail(`Unknown get subcommand: ${args[0]}`);
  } else if (verb === "tab") {
    state();
    tabVerb(p.session, args, ok, fail);
  } else if (verb === "click") {
    const s = state();
    appendFileSync(join(sdir(), `${p.session}.click.jsonl`), `${JSON.stringify({ target: args[0] })}\n`);
    if (p.observe) console.log(`✓ Done\n${observation(s.id)}`);
  } else if (verb === "wait") {
    const s = state();
    const timedOut = await waitVerb(s, args);
    if (timedOut) fail(timedOut);
    console.log(`✓ Done${p.observe ? `\n${observation(s.id)}` : ""}`);
  } else if (verb === "batch") {
    const s = state();
    const steps = batchSteps(s, JSON.parse(await Bun.stdin.text()), writePng);
    const failed = steps.some((x) => !x.success);
    console.log(p.json ? JSON.stringify(steps) : `✓ Done${p.observe && !failed ? `\n${observation(s.id)}` : ""}`);
    if (failed) process.exit(1);
  }
  else if (verb === "screenshot") {
    state();
    const out = args[0] ?? join(stateDir(), `${p.session}.png`);
    writePng(out);
    console.log(out);
  } else if (verb === "record") {
    // The frame source of `browser record` tests: `start <path>` remembers the file, `stop` writes a tiny webm there.
    state();
    const pending = join(sdir(), `${p.session}.record.txt`);
    if (args[0] === "start") { writeFileSync(pending, args[1] ?? ""); console.log("✓ Recording started"); }
    else if (args[0] === "stop") {
      const out = existsSync(pending) ? readFileSync(pending, "utf8") : fail("no recording in progress");
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, TINY_WEBM);
      rmSync(pending);
      console.log(`✓ Recording saved to ${out}`);
    } else fail(`Unknown record subcommand: ${args[0]}`);
  } else if (verb === "close") {
    const s = loadSession(p.session);
    if (s) await ctl(p.session, "/close");
    for (const d of [s?.profile, p.profile]) if (d) rmSync(join(d, "SingletonLock"), { force: true });
  } else if (verb === "stream") {
    const [sub] = args;
    if (sub !== "enable" && sub !== "disable" && sub !== "status") fail(`unknown stream subcommand ${sub}`);
    state();
    const r = await ctl(p.session, sub === "status" ? "/status" : `/${sub}`);
    if (sub === "disable") ok({ disabled: true }, "Stream disabled");
    else if (sub === "enable") ok({ enabled: true, port: r.port }, `Stream enabled on port ${r.port}`);
    else ok({ enabled: r.enabled, port: r.port, connected: r.clients > 0, screencasting: r.clients > 0 }, `Stream ${r.enabled ? `enabled on port ${r.port}` : "disabled"}`);
  } else if (verb === "session" && args[0] === "list") {
    const live = readdirSync(sdir()).filter((f) => /^[^.]+\.json$/.test(f)).map((f) => loadSession(f.slice(0, -5))).filter((s): s is SessionState => !!s);
    ok({ sessions: live.map((s) => s.id) }, live.map((s) => s.id).join("\n"));
  } else if (verb === "crash") {
    // The daemon exits mid-request, so the fetch is expected to reset; the session file stays stale on purpose.
    await ctl(p.session, "/crash").catch((e: Error) => void process.stderr.write(`crashed ${p.session}: ${e.message}\n`));
  }
  else fail(`Unknown command: ${verb}`);
}

if (import.meta.main) await main();
