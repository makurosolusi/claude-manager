import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createRepair, ensureFiles, fetchState, localFilesDir, readyFiles } from "../src/speech/local/local.files.ts";
import { filesOf, localSupported, type LocalFile } from "../src/speech/local/local.pins.ts";

// Every file here is made up and served from 127.0.0.1: no real model is ever fetched.

const noise = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const sha256 = (b: Uint8Array) => `sha256:${new Bun.CryptoHasher("sha256").update(b).digest("hex")}` as const;

type Serve = { body: Uint8Array; mode?: "half" | "stall" | "slow" | "no-range"; wrong?: number };
const served = new Map<string, Serve>();
let asked: { name: string; range: string | null }[] = [];
let server: ReturnType<typeof Bun.serve>;
let home = "";
const before = process.env.CLAUDE_MANAGER_HOME;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      const name = new URL(req.url).pathname.slice(1);
      const s = served.get(name)!;
      const range = req.headers.get("range");
      asked.push({ name, range });
      const from = s.mode === "no-range" ? 0 : Number(/bytes=(\d+)-/.exec(range ?? "")?.[1] ?? 0);
      let body = s.body.slice(from);
      if (s.wrong) {
        s.wrong--;
        body = noise(body.length);
      }
      const headers: Record<string, string> = from ? { "content-range": `bytes ${from}-${s.body.length - 1}/${s.body.length}` } : {};
      const status = from ? 206 : 200;
      if (s.mode === "slow") await Bun.sleep(700);
      if (s.mode === "half" || s.mode === "stall") {
        const mode = s.mode;
        s.mode = undefined; // only the first request is cut short
        const stream = new ReadableStream({
          async start(ctl) {
            ctl.enqueue(body.slice(0, body.length / 2));
            if (mode === "half") {
              await Bun.sleep(100);
              ctl.close();
            }
          },
        });
        return new Response(stream, { status, headers });
      }
      return new Response(body, { status, headers });
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "cm-local-"));
  process.env.CLAUDE_MANAGER_HOME = home;
  served.clear();
  asked = [];
});
afterEach(() => {
  process.env.CLAUDE_MANAGER_HOME = before;
  rmSync(home, { recursive: true, force: true });
});

const pinOf = (b: Uint8Array) => ({ bytes: b.length, sum: sha256(b) });

function give(name: string, body: Uint8Array, unpack?: "tgz", extra: Partial<Serve> = {}): LocalFile {
  served.set(name, { body, ...extra });
  return { name, url: `http://127.0.0.1:${server.port}/${name}`, ...pinOf(body), ...(unpack ? { unpack } : {}) };
}
/** `plain` served packed. */
const givePacked = (name: string, plain: Uint8Array<ArrayBuffer>, extra: Partial<Serve> = {}): LocalFile =>
  ({ ...give(name, Bun.gzipSync(plain), undefined, extra), unpack: "gz", unpacked: pinOf(plain) });

function tgz(entries: Record<string, string>): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const [name, text] of Object.entries(entries)) {
    const data = new TextEncoder().encode(text);
    const header = new Uint8Array(512);
    header.set(new TextEncoder().encode(name), 0);
    header.set(new TextEncoder().encode(data.length.toString(8).padStart(11, "0")), 124);
    header[156] = "0".charCodeAt(0);
    const body = new Uint8Array(Math.ceil(data.length / 512) * 512);
    body.set(data);
    blocks.push(header, body);
  }
  blocks.push(new Uint8Array(1024));
  return Bun.gzipSync(new Uint8Array(Buffer.concat(blocks)));
}

const stored = () => readdirSync(localFilesDir()).sort();

test("fetches everything once, reports rising progress, then asks for nothing", async () => {
  const plain = noise(200_000);
  const packed = noise(5_000);
  const files = [give("a.bin", plain), givePacked("b.tzf.gz", packed)];
  expect(readyFiles("listen", files)).toBeNull();
  expect(fetchState("listen", files).state).toBe("missing");
  const seen: number[] = [];
  const got = await ensureFiles("listen", { files, onProgress: (done) => seen.push(done) });
  expect(new Uint8Array(readFileSync(got["a.bin"]!))).toEqual(plain);
  expect(new Uint8Array(readFileSync(got["b.tzf.gz"]!))).toEqual(packed);
  expect(got["b.tzf.gz"]!.endsWith(`${files[1]!.sum.slice(7, 23)}-b.tzf`)).toBe(true);
  expect(seen).toEqual([...seen].sort((x, y) => x - y));
  expect(seen.at(-1)).toBe(files[0]!.bytes + files[1]!.bytes);
  expect(fetchState("listen", files).state).toBe("ready");
  asked = [];
  expect(await ensureFiles("listen", { files })).toEqual(got);
  expect(asked).toEqual([]);
  expect(stored()).toHaveLength(2);
});

test("a connection that dies at half is resumed with a range request", async () => {
  const body = noise(100_000);
  const files = [give("a.bin", body, undefined, { mode: "half" })];
  await expect(ensureFiles("listen", { files })).rejects.toThrow("Could not fetch a.bin");
  expect(readyFiles("listen", files)).toBeNull();
  const got = await ensureFiles("listen", { files });
  expect(asked.at(-1)!.range).toBe("bytes=50000-");
  expect(new Uint8Array(readFileSync(got["a.bin"]!))).toEqual(body);
});

test("a server that ignores the range starts over", async () => {
  const body = noise(100_000);
  const files = [give("a.bin", body, undefined, { mode: "half" })];
  await expect(ensureFiles("listen", { files })).rejects.toThrow();
  served.get("a.bin")!.mode = "no-range";
  const got = await ensureFiles("listen", { files });
  expect(new Uint8Array(readFileSync(got["a.bin"]!))).toEqual(body);
});

test("wrong bytes are fetched again once; twice fails and leaves no file", async () => {
  const once = [give("a.bin", noise(10_000), undefined, { wrong: 1 })];
  await ensureFiles("listen", { files: once });
  expect(asked).toHaveLength(2);

  asked = [];
  const twice = [give("c.bin", noise(10_000), undefined, { wrong: 2 })];
  await expect(ensureFiles("speak", { files: twice })).rejects.toThrow("not the expected one");
  expect(asked).toHaveLength(2);
  expect(stored().filter((n) => n.includes("c.bin"))).toEqual([]);
  const state = fetchState("speak", twice);
  expect(state.state).toBe("failed");
  expect(state.why).toBe("Could not fetch c.bin: the downloaded file is not the expected one.");
});

test("only libraries come out of an archive, never outside its folder", async () => {
  const archive = tgz({ "package/sherpa-onnx.node": "addon", "package/libx.so.1": "so", "../evil.so": "e1", "/abs/evil.dylib": "e2", "../evil": "e3", "package/index.js": "js" });
  const files = [give("sherpa-onnx.tgz", archive, "tgz")];
  const got = await ensureFiles("speak", { files });
  const dir = got["sherpa-onnx.tgz"]!;
  expect(readdirSync(dir).sort()).toEqual(["evil.dylib", "evil.so", "libx.so.1", "sherpa-onnx.node"]);
  expect(stored()).toHaveLength(1);
  expect(existsSync(join(localFilesDir(), "..", "evil.so"))).toBe(false);
  expect(existsSync("/abs/evil.dylib")).toBe(false);
});

test("an abort keeps the part and releases the lock", async () => {
  const files = [give("a.bin", noise(100_000), undefined, { mode: "stall" })];
  const stop = new AbortController();
  const run = ensureFiles("listen", { files, signal: stop.signal, onProgress: (done) => done && stop.abort(new Error("enough")) });
  await expect(run).rejects.toThrow("enough");
  expect(stored().some((n) => n.endsWith("a.bin.part"))).toBe(true);
  expect(existsSync(join(localFilesDir(), "..", "listen.lock"))).toBe(false);
  expect(fetchState("listen", files)).toMatchObject({ state: "missing", done: 50_000 });
});

function otherProcess(files: LocalFile[]) {
  const module = join(import.meta.dir, "../src/speech/local/local.files.ts");
  const code = `const { ensureFiles } = await import(${JSON.stringify(module)});
    console.log(JSON.stringify(await ensureFiles("listen", { files: ${JSON.stringify(files)} })));`;
  return Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "inherit", env: { ...process.env } });
}
const until = async (ok: () => boolean) => {
  for (const end = Date.now() + 5_000; !ok(); await Bun.sleep(20)) if (Date.now() > end) throw new Error("did not happen within 5 s");
};

test("two processes at once share one download", async () => {
  const files = [give("a.bin", noise(20_000), undefined, { mode: "slow" })];
  const [one, two] = [otherProcess(files), otherProcess(files)];
  const [a, b] = await Promise.all([new Response(one.stdout).text(), new Response(two.stdout).text()]);
  expect([await one.exited, await two.exited]).toEqual([0, 0]);
  expect(a).toBe(b);
  expect(asked).toHaveLength(1);
}, 20_000);

test("the two listening sets fetch a shared file once", async () => {
  const shared = give("shared.wasm", noise(20_000), undefined, { mode: "slow" });
  const [a, b] = [give("a.bin", noise(1_000)), give("b.bin", noise(1_000))];
  const [id, en] = await Promise.all([ensureFiles("listen", { files: [shared, a] }), ensureFiles("listen-en", { files: [shared, b] })]);
  expect(id["shared.wasm"]).toBe(en["shared.wasm"]!);
  expect(asked.filter((r) => r.name === "shared.wasm")).toHaveLength(1);
});

test("the download of a killed process is taken over and resumed", async () => {
  const files = [give("a.bin", noise(100_000), undefined, { mode: "stall" })];
  const holder = otherProcess(files);
  await until(() => fetchState("listen", files).state === "fetching" && stored().some((n) => Bun.file(join(localFilesDir(), n)).size === 50_000));
  const waiter = ensureFiles("listen", { files });
  await Bun.sleep(300);
  expect(asked).toHaveLength(1);
  holder.kill("SIGKILL");
  await holder.exited;
  expect((await waiter)["a.bin"]).toBeDefined();
  expect(asked.map((r) => r.range)).toEqual([null, "bytes=50000-"]);
}, 20_000);

test("less than 1 GB free: nothing is fetched and the state says why", async () => {
  const files = [give("a.bin", noise(100))];
  await expect(ensureFiles("listen", { files, freeBytes: 1024 ** 3 - 1 })).rejects.toThrow("less than 1 GB is free");
  expect(asked).toEqual([]);
  expect(fetchState("listen", files).state).toBe("failed");
});

test("a plain http address elsewhere is refused", async () => {
  const files = [{ ...give("a.bin", noise(10)), url: "http://example.invalid/a.bin" }];
  await expect(ensureFiles("listen", { files })).rejects.toThrow("not https");
});

test("after a set is complete, old pins go and files of other current sets stay", async () => {
  mkdirSync(localFilesDir(), { recursive: true });
  const other = `${filesOf("listen-en")[1]!.sum.slice(7, 23)}-en-es-it-pt.tzf`;
  writeFileSync(join(localFilesDir(), other), "kept");
  writeFileSync(join(localFilesDir(), "0123456789abcdef-old.bin"), "old");
  writeFileSync(join(localFilesDir(), "0123456789abcdef-old.bin.part"), "old");
  await ensureFiles("listen", { files: [give("a.bin", noise(10))] });
  expect(stored()).toContain(other);
  expect(stored().filter((n) => n.includes("old"))).toEqual([]);
});

test("a clean-up keeps the voice-print model and the speaking voice beside each other", async () => {
  mkdirSync(localFilesDir(), { recursive: true });
  const names = [filesOf("voice")[0]!, filesOf("speak")[0]!].map((f) => `${f.sum.slice(7, 23)}-${f.name}`);
  for (const name of names) writeFileSync(join(localFilesDir(), name), "kept");
  await ensureFiles("listen", { files: [give("a.bin", noise(10))] });
  for (const name of names) expect(stored()).toContain(name);
});

const packedSet = (extra: Partial<Serve> = {}) => {
  const plain = noise(5_000);
  return { plain, files: [givePacked("b.tzf.gz", plain, extra)] };
};

// Case 9.
test("a model file cut to 10 bytes is deleted and fetched again, once; a right one stays", async () => {
  const files = [give("a.bin", noise(10_000))];
  const got = await ensureFiles("listen", { files });
  const repair = createRepair({ files });
  asked = [];
  expect(await repair("listen")).toBeNull();
  writeFileSync(got["a.bin"]!, noise(10));
  expect(asked).toEqual([]);
  expect(await repair("listen")).toEqual(got);
  expect(readFileSync(got["a.bin"]!)).toHaveLength(10_000);
  expect(asked).toHaveLength(1);
  writeFileSync(got["a.bin"]!, noise(10_000));
  await expect(repair("listen")).rejects.toThrow("wrong again");
  expect(asked).toHaveLength(1);
});

test("a packed file is stored only when the download and what came out of it are the pinned ones", async () => {
  const { files } = packedSet({ wrong: 2 });
  await expect(ensureFiles("listen", { files })).rejects.toThrow("not the expected one");
  expect(stored()).toEqual([]);
  const got = await ensureFiles("listen", { files });
  expect(stored()).toEqual([basename(got["b.tzf.gz"]!)]);
  const other = [{ ...givePacked("c.tzf.gz", noise(100)), unpack: "gz" as const, unpacked: pinOf(noise(100)) }];
  await expect(ensureFiles("listen", { files: other })).rejects.toThrow("not the expected one");
  expect(readyFiles("listen", other)).toBeNull();
});

// A file put there by an earlier version has no note, or one that means nothing: only its own bytes count.
test.each([null, "1:abc"])("a right unpacked file with the note %p is used at once, nothing is fetched or removed", async (note) => {
  const { plain, files } = packedSet();
  const got = await ensureFiles("listen", { files });
  if (note) writeFileSync(`${got["b.tzf.gz"]!}.sum`, note);
  const before = stored();
  asked = [];
  expect(readyFiles("listen", files)).toEqual(got);
  expect(await createRepair({ files })("listen", "unpacked")).toBeNull();
  expect(asked).toEqual([]);
  expect(stored()).toEqual(before);
  expect(new Uint8Array(readFileSync(got["b.tzf.gz"]!))).toEqual(plain);
});

test("an unpacked file with one byte changed is removed and fetched again, once", async () => {
  const { plain, files } = packedSet();
  const path = (await ensureFiles("listen", { files }))["b.tzf.gz"]!;
  const damage = () => writeFileSync(path, plain.map((b, i) => (i === 2_500 ? b ^ 1 : b)));
  damage();
  const repair = createRepair({ files });
  asked = [];
  expect(await repair("listen", "unpacked")).toEqual({ "b.tzf.gz": path });
  expect(asked).toHaveLength(1);
  expect(new Uint8Array(readFileSync(path))).toEqual(plain);
  damage();
  await expect(repair("listen", "unpacked")).rejects.toThrow("wrong again");
  expect(asked).toHaveLength(1);
});

test("an unpacked file that lost its end is not ready, so it is fetched in the background like a missing one", async () => {
  const { files } = packedSet();
  const path = (await ensureFiles("listen", { files }))["b.tzf.gz"]!;
  writeFileSync(path, noise(10));
  expect(readyFiles("listen", files)).toBeNull();
  await ensureFiles("listen", { files });
  expect(readFileSync(path)).toHaveLength(5_000);
});

test("the notes earlier versions left are gone after the next clean-up", async () => {
  mkdirSync(localFilesDir(), { recursive: true });
  const kept = `${filesOf("listen")[1]!.sum.slice(7, 23)}-id-ms.tzf`;
  for (const name of [kept, `${kept}.sum`, `${kept}.sum.tmp`]) writeFileSync(join(localFilesDir(), name), "x");
  await ensureFiles("listen", { files: [give("a.bin", noise(10))] });
  expect(stored().filter((n) => n.includes("id-ms"))).toEqual([kept]);
});

test("the pinned sets and the machines they run on", () => {
  expect(filesOf("listen").map((f) => f.name)).toEqual(["tinyasr-relaxed.wasm", "id-ms.tzf.gz", "silero_vad.onnx.gz"]);
  expect(filesOf("listen-en")[1]!.name).toBe("en-es-it-pt.tzf.gz");
  const speak = filesOf("speak", "win32", "x64");
  expect(speak).toHaveLength(8);
  expect(speak.at(-1)!.url).toBe("https://registry.npmjs.org/sherpa-onnx-win-x64/-/sherpa-onnx-win-x64-2.0.4.tgz");
  for (const f of [...filesOf("listen"), ...filesOf("listen-en"), ...speak]) {
    expect(f.url.startsWith("https://")).toBe(true);
    expect(f.sum).toMatch(/^(sha256:[0-9a-f]{64}|sha512:[A-Za-z0-9+/]{86}==)$/);
    expect(f.unpack === "gz").toBe(f.name.endsWith(".gz"));
    if (f.unpack === "gz") expect(f.unpacked.sum).toMatch(/^sha256:[0-9a-f]{64}$/);
  }
  expect(filesOf("speak", "freebsd", "x64")).toEqual([]);
  const voice = filesOf("voice", "win32", "x64");
  expect(voice.map((f) => [f.name, f.bytes])).toEqual([["wespeaker_en_voxceleb_resnet34_LM.onnx", 26_530_589], ["sherpa-onnx.tgz", 9_321_134]]);
  expect(voice[1]).toEqual(speak.at(-1)!);
  expect(filesOf("voice", "freebsd", "x64")).toEqual([]);
  expect(localSupported("darwin", "arm64", false)).toBe(true);
  expect(localSupported("linux", "x64", true)).toBe(false);
  expect(localSupported("linux", "ia32", false)).toBe(false);
  expect(localSupported("freebsd", "x64", false)).toBe(false);
});
