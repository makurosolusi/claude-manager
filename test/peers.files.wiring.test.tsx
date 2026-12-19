import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { readText } from "../src/peers/peers.chat.actions.ts";
import { managerSender, postMessage } from "../src/peers/peers.chat.ts";
import type { ChatCtx, LocalManager } from "../src/peers/peers.chat.types.ts";
import { managerHandle } from "../src/peers/peers.directory.ts";
import { attachment, fileView, filePath } from "../src/peers/peers.files.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { openThread, readThread } from "../src/peers/peers.thread.ts";
import { chatTick } from "../src/peers/peers.wake.ts";
import { applyPeers } from "../src/server/peers.api.write.ts";
import { PeerFileBlock, readPeerFile, safeImageSrc } from "../src/web/components/peers.chat.file.tsx";
import { cleanDirs, makeDevice } from "./peers.link.helpers.ts";
import { peersApiDeps } from "../src/server/peers.api.ts";
import { call, h, req, TOKEN } from "./managers.api.fixture.ts";
import { openDb } from "../src/db/db.schema.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const realDeps = { ...peersApiDeps };
beforeEach(() => { h.db = openDb(); });
afterEach(() => h.db.close());

// A file travels inside a message: the owner attaches it, every device keeps it under peers/files after checking it again, the
// owner's view shows it, and a manager is only told it exists.

const dirs: string[] = [];
afterEach(() => cleanDirs(dirs));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const enc = (s: string) => new TextEncoder().encode(s);
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

async function setup() {
  const dev = await makeDevice("files", "http://127.0.0.1:1", dirs);
  const me = await ensureIdentity(dev.dir);
  const m1: LocalManager = { id: "m1", label: "files · web", project: "web", status: "waiting" };
  const m2: LocalManager = { id: "m2", label: "files · api", project: "api", status: "waiting" };
  const wakes: string[] = [];
  const ctx: ChatCtx = { ...dev.ctx, managers: () => [m1, m2], inject: async (_id, text) => (wakes.push(text), "turn") };
  const thread = openThread(dev.db, managerHandle(me.deviceId, m1.label), [managerHandle(me.deviceId, m2.label)], "files");
  return { dev, me, m1, m2, ctx, wakes, thread };
}

describe("a file in a message", () => {
  test("is kept under peers/files, carried as a reference, and a manager is told it exists, never its content", async () => {
    const s = await setup();
    const file = attachment("plan.txt", enc("SECRET CONTENT"));
    await postMessage(s.ctx, s.dev.db, s.thread.id, managerSender(s.me, s.m1), "see file", file);
    expect(existsSync(filePath(file.sha256, s.dev.dir))).toBe(true);
    const [m] = readThread(s.dev.db, s.thread.id, s.me.deviceId, false);
    expect(m!.file).toEqual({ name: "plan.txt", type: "text/plain", sha256: file.sha256, size: 14 });
    await chatTick(s.ctx, s.dev.db, Date.now() + 60_000);
    expect(s.wakes).toHaveLength(1);
    expect(s.wakes[0]).toContain("plan.txt");
    expect(s.wakes[0]).toContain("not opened");
    expect(s.wakes[0]).not.toContain("SECRET CONTENT");
    const read = await readText(s.ctx, s.dev.db, s.thread.id, managerHandle(s.me.deviceId, s.m2.label));
    expect(read).toContain("plan.txt");
    expect(read).not.toContain("SECRET CONTENT");
  });

  test("the owner's view shows an image as a checked data URL and a text file as text", async () => {
    const s = await setup();
    const img = attachment("a.png", PNG);
    await postMessage(s.ctx, s.dev.db, s.thread.id, managerSender(s.me, s.m1), "pic", img);
    expect(fileView(img, s.dev.dir).image).toStartWith("data:image/png;base64,");
    expect(fileView(attachment("n.md", enc("# hi")), s.dev.dir)).toMatchObject({ missing: true }); // never stored here
  });
});

describe("POST /api/peers/post with a file", () => {
  test("a checked file is sent; a renamed or oversized one is refused with the reason", async () => {
    const s = await setup();
    const post = (body: Record<string, unknown>) => applyPeers(s.ctx, s.dev.db, "post", { thread: s.thread.id, ...body }, []);
    expect((await post({ text: "", file: { name: "a.png", b64: b64(PNG) } })).status).toBe(200);
    const renamed = await post({ text: "x", file: { name: "a.png", b64: b64(enc("<html>")) } });
    expect(renamed.status).toBe(400);
    expect(((await renamed.json()) as { error: string }).error).toContain("is not png");
    expect((await post({ text: "x", file: { name: "big.txt", b64: "A".repeat(50_000) } })).status).toBe(400);
    expect((await post({ text: "x", file: "nope" })).status).toBe(400);
    expect((await post({ text: "" })).status).toBe(400);
    const max = { name: "max.txt", b64: b64(enc("a".repeat(32 * 1024))) };
    await expect(post({ text: "ü".repeat(4000), file: max })).rejects.toThrow("too large to send"); // a CliError: withPeers answers 400
  });

  test("through the route, a message too large for the relay is a 400 naming the limit", async () => {
    const s = await setup();
    const dev = s.dev;
    peersApiDeps.ctx = () => dev.ctx;
    try {
      const r = await call(req("POST", "/api/peers/post", { thread: s.thread.id, text: "ü".repeat(4000), file: { name: "max.txt", b64: b64(enc("a".repeat(32 * 1024))) } }, { "x-cm-token": TOKEN }));
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toContain("too large to send");
    } finally {
      Object.assign(peersApiDeps, realDeps);
    }
  });
});

describe("the owner's thread view", () => {
  test("an image renders only from a png or jpeg data URL", () => {
    expect(safeImageSrc("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(safeImageSrc("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(safeImageSrc("javascript:alert(1)")).toBeNull();
    const bad = renderToStaticMarkup(<PeerFileBlock file={{ name: "x.png", type: "image/png", size: 10, image: "javascript:alert(1)" }} />);
    expect(bad).not.toContain("<img");
    const good = renderToStaticMarkup(<PeerFileBlock file={{ name: "x.png", type: "image/png", size: 10, image: "data:image/png;base64,iVBORw0KGgo=" }} />);
    expect(good).toContain('<img src="data:image/png;base64,iVBORw0KGgo="');
  });

  test("a text file shows as escaped plain text, collapsed until the owner opens it", () => {
    const html = renderToStaticMarkup(<PeerFileBlock file={{ name: "n.md", type: "text/markdown", size: 20, text: "<script>alert(1)</script>" }} />);
    expect(html).toContain("<details");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  test("the picker refuses other kinds and files over 32 KiB before upload", async () => {
    const f = (name: string, size: number) => ({ name, size, arrayBuffer: async () => new ArrayBuffer(size) });
    await expect(readPeerFile(f("page.html", 10))).rejects.toThrow("only png, jpg, txt, md and json");
    await expect(readPeerFile(f("big.txt", 40_000))).rejects.toThrow("at most 32 KiB");
    expect(await readPeerFile({ name: "a.txt", size: 2, arrayBuffer: async () => enc("hi").buffer as ArrayBuffer })).toEqual({ name: "a.txt", b64: "aGk=" });
  });
});
