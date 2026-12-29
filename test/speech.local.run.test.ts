// `speechFetch` against real engine processes with a stand-in recogniser: starting, sharing, replacing and ending them.
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pidAlive } from "../src/storage/file.lock.owner.ts";
import { createSpeechClient, isLocalBase, LOCAL_BASE, type SpeechClientDeps } from "../src/speech/local/local.run.ts";
import { engineDir, enginePath, readRecord, writeRecord, type EngineRecord } from "../src/speech/local/local.state.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const WRITE = `${LOCAL_BASE}/audio/transcriptions`;
const module = (name: string) => JSON.stringify(import.meta.resolve(`../src/speech/local/${name}`));

/** Every engine notes its pid in starts.txt. It answers with its pid, the language and the size; "slow" takes 1 s. */
const ENGINE = `
  import { appendFileSync } from "node:fs";
  import { runEngine } from ${module("local.engine.ts")};
  appendFileSync(import.meta.dir + "/starts.txt", process.pid + "\\n");
  await runEngine({
    version: process.argv[3],
    recognizer: {
      close() {},
      async live(_, onWords) {
        return { push: async () => onWords("cek"), commit: async () => String(process.pid), close() {} };
      },
      async transcribe({ language, bytes }, signal) {
        if (language === "slow") await Bun.sleep(1000);
        if (language === "crash") process.kill(process.pid, "SIGKILL"); // as a broken native library would
        return [process.pid, language, bytes.length].join(" ");
      },
    },
  });
  process.exit(0);`;

const starts = async () => {
  const file = Bun.file(join(ctx.home, "starts.txt"));
  return (await file.exists()) ? (await file.text()).trim().split("\n").map(Number) : [];
};
const gone = async (pid: number) => {
  for (let i = 0; i < 400 && pidAlive(pid); i++) await Bun.sleep(10);
  return !pidAlive(pid);
};

afterEach(async () => {
  for (const pid of await starts()) {
    if (pidAlive(pid)) process.kill(pid, "SIGKILL");
    expect(await gone(pid)).toBe(true);
  }
});

function client(deps: Partial<SpeechClientDeps> = {}) {
  const file = join(ctx.home, "engine.ts");
  writeFileSync(file, ENGINE);
  const c = createSpeechClient({ version: "2.0.0", argv: (version) => [process.execPath, file, "speech-engine", version], ...deps });
  const ask = async (language = "id", signal?: AbortSignal) => {
    const body = new FormData();
    body.append("file", new Blob([new Uint8Array(7)]), "a.wav");
    body.append("language", language);
    const res = await c.speechFetch(WRITE, { method: "POST", body, signal });
    const { text } = (await res.json()) as { text: string };
    const [pid, ...rest] = text.split(" ");
    return { pid: Number(pid), said: rest.join(" ") };
  };
  return { ...c, ask };
}

const recordOf = (o: Partial<EngineRecord>): EngineRecord => ({ pid: process.pid, port: 9, token: "old", version: "2.0.0", at: new Date().toISOString(), ...o });

test("only the address of this computer is ours; any other goes to fetch with the very same arguments", async () => {
  expect([LOCAL_BASE, WRITE].map(isLocalBase)).toEqual([true, true]);
  expect(["https://api.openai.com/v1", `${LOCAL_BASE}x`, "http://127.0.0.1/v1", ""].map(isLocalBase)).toEqual([false, false, false, false]);
  const answer = new Response("elsewhere");
  const real = spyOn(globalThis, "fetch").mockImplementation((async () => answer) as unknown as typeof fetch);
  try {
    const init = { method: "POST", body: "x", headers: { authorization: "Bearer key" } };
    const { speechFetch } = client();
    expect(await speechFetch("https://api.openai.com/v1/models", init)).toBe(answer);
    expect(real.mock.calls).toHaveLength(1);
    expect(real.mock.calls[0]![0]).toBe("https://api.openai.com/v1/models");
    expect(real.mock.calls[0]![1]).toBe(init);
  } finally {
    real.mockRestore();
  }
  expect(await starts()).toEqual([]);
});

test("the first call starts the engine, the next one uses it; looking at its state never starts one", async () => {
  const { ask, engineState } = client();
  expect(await engineState()).toEqual({ running: false });
  expect(await starts()).toEqual([]);
  const first = await ask();
  expect(first.said).toBe("id 7");
  expect(await ask("ms")).toEqual({ pid: first.pid, said: "ms 7" });
  expect(await starts()).toEqual([first.pid]);
  expect(await engineState()).toEqual({ running: true, pid: first.pid, version: "2.0.0", since: readRecord()!.at });
});

test("ten calls at once, from two programs, start one engine", async () => {
  const [a, b] = [client(), client()]; // two clients share nothing but the files
  const all = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b).ask()));
  expect(new Set(all.map((x) => x.pid)).size).toBe(1);
  expect(await starts()).toEqual([all[0]!.pid]);
});

test("an engine that was killed, before or during a call, is replaced and the caller sees no error", async () => {
  const { ask } = client();
  const first = await ask();
  process.kill(first.pid, "SIGKILL");
  expect(await gone(first.pid)).toBe(true);
  const second = await ask();
  expect(second.pid).not.toBe(first.pid);
  const running = ask("slow");
  await Bun.sleep(300);
  process.kill(second.pid, "SIGKILL");
  const third = await running;
  expect(third.said).toBe("slow 7");
  expect(await starts()).toEqual([first.pid, second.pid, third.pid]);
});

test("live words get the running engine's own address; one killed in mid-session drops the line, and the next session has a new one", async () => {
  const { liveAddress } = client();
  const session = async () => {
    const { base, key } = await liveAddress();
    const ws = new WebSocket(`${base.replace("http", "ws")}/realtime`, { headers: { authorization: `Bearer ${key}` } } as unknown as string[]);
    const closed = new Promise((r) => { ws.onclose = r; });
    await new Promise((r) => { ws.onmessage = r; });
    return { base, ws, closed };
  };
  const first = await session();
  expect((await liveAddress()).base).toBe(first.base);
  expect(await starts()).toHaveLength(1);
  process.kill((await starts())[0]!, "SIGKILL");
  await first.closed;
  const second = await session();
  expect(second.base).not.toBe(first.base);
  second.ws.close();
  expect(await starts()).toHaveLength(2);
});

test("a call that crashes the engine fails after a second try, and the next one gets a new engine", async () => {
  const { ask } = client();
  expect(await ask("crash").then(() => "answered", () => "failed")).toBe("failed");
  expect(await starts()).toHaveLength(2);
  expect((await ask()).said).toBe("id 7");
  expect(await starts()).toHaveLength(3);
});

test("a state file of a dead process, of another program or that makes no sense is replaced", async () => {
  const dead = Bun.spawn([process.execPath, "-e", ""]);
  await dead.exited;
  const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ ok: true }) }); // no engine, though it answers
  const { ask, engineState } = client();
  try {
    const files = [JSON.stringify(recordOf({ pid: dead.pid })), JSON.stringify(recordOf({ port: other.port })), "{broken", "null", '{"pid":-1,"port":80}', ""];
    for (const text of files) {
      mkdirSync(engineDir(), { recursive: true });
      writeFileSync(enginePath(), text);
      expect(await engineState()).toEqual({ running: false });
      const { pid, said } = await ask();
      expect(said).toBe("id 7");
      expect(readRecord()!.pid).toBe(pid);
      process.kill(pid, "SIGKILL");
      expect(await gone(pid)).toBe(true);
    }
    expect(await starts()).toHaveLength(files.length); // and this test process, named in one of them, is still here
  } finally {
    await other.stop(true);
  }
});

test("an engine that hangs is ended and replaced", async () => {
  const { ask } = client({ answerMs: 1_500 });
  const first = await ask();
  process.kill(first.pid, "SIGSTOP");
  const second = await ask();
  expect(second.pid).not.toBe(first.pid);
  expect(await gone(first.pid)).toBe(true);
}, 15_000);

test("an older engine is told to end and finishes its call; a newer one is used as it is", async () => {
  const old = client({ version: "1.9.0" });
  const first = await old.ask();
  const running = old.ask("slow");
  await Bun.sleep(200);
  const next = await client().ask();
  expect(next.pid).not.toBe(first.pid);
  expect(readRecord()).toMatchObject({ pid: next.pid, version: "2.0.0" });
  expect(await running).toEqual({ pid: first.pid, said: "slow 7" });
  expect(await gone(first.pid)).toBe(true);
  expect(readRecord()!.pid).toBe(next.pid); // the old one left the new one's file alone
  expect((await old.ask()).pid).toBe(next.pid);
  expect(await starts()).toEqual([first.pid, next.pid]);
});

test("the caller's signal ends the wait for a start and for an answer", async () => {
  const never = client({ argv: () => [process.execPath, "-e", "setTimeout(() => {}, 3000)", "speech-engine"], answerMs: 400 });
  const began = performance.now();
  const failsWith = (work: Promise<unknown>) => work.then(() => "nothing", (err: Error) => err.name);
  expect(await failsWith(never.ask("id", AbortSignal.timeout(50)))).toBe("TimeoutError");
  expect(performance.now() - began).toBeLessThan(400); // not when the start gave up
  expect(await failsWith(never.ask("id", AbortSignal.abort()))).toBe("AbortError");
  expect(await never.ask("id").catch((err: Error & { cls?: string }) => [err.name, err.cls, err.message])).toEqual(["SpeechCallError", "network", expect.stringContaining("did not start")]);
  expect(performance.now() - began).toBeLessThan(4_000);

  const { ask } = client();
  await ask();
  expect(await failsWith(ask("slow", AbortSignal.timeout(100)))).toBe("TimeoutError");
});

test("neither the engine's command line nor an error names the token", async () => {
  const { ask } = client();
  const { pid } = await ask();
  const { token } = readRecord()!;
  if (process.platform !== "win32") expect(Bun.spawnSync(["ps", "-ww", "-o", "command=", "-p", String(pid)]).stdout.toString()).not.toContain(token);
  writeRecord(recordOf({ pid, token })); // its port answers no more
  const broken = client({ argv: () => [process.execPath, "-e", "", "speech-engine"], answerMs: 500 });
  const err = await broken.ask().catch((e: Error) => e);
  expect(err).toBeInstanceOf(Error);
  expect(`${err} ${(err as Error).stack} ${JSON.stringify(err)}`).not.toContain(token);
});
