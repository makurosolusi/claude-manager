import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { openDb } from "../src/db/db.schema.ts";
import { readText } from "../src/peers/peers.chat.actions.ts";
import { cliReader } from "../src/peers/peers.chat.command.ts";
import { managerSender, postMessage } from "../src/peers/peers.chat.ts";
import type { ChatCtx, ChatMsg, LocalManager } from "../src/peers/peers.chat.types.ts";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { recordMessage } from "../src/peers/peers.db.ts";
import { managerHandle } from "../src/peers/peers.directory.ts";
import { attachment, filePath, keepAttachment, PRUNE_FILE_MIN_AGE_MS, pruneFiles, serveFile } from "../src/peers/peers.files.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pruneChat, referencedFiles } from "../src/peers/peers.prune.ts";
import { raiseAsk, redirect, reject } from "../src/peers/peers.review.ts";
import { newId, openThread, readThread, routeMessage } from "../src/peers/peers.thread.ts";
import { chatTick } from "../src/peers/peers.wake.ts";
import { peersApiDeps, peersModule, THREAD_PAGE } from "../src/server/peers.api.ts";
import { applyPeers } from "../src/server/peers.api.write.ts";
import { fileLine, isSafeImage, PeerFileBlock, readPeerFile } from "../src/web/components/peers.chat.file.tsx";
import { ReviewList } from "../src/web/pages/messages.review.tsx";
import { call, h, LOOP, PORT, req, TOKEN } from "./managers.api.fixture.ts";
import { cleanDirs, makeDevice } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// A file travels inside a message: the owner attaches it, every device keeps it under peers/files after checking it again, the
// owner's page fetches it by hash, and a manager is only told it exists.

useTempHome();
const dirs: string[] = [];
const realDeps = { ...peersApiDeps };
beforeEach(() => { h.db = openDb(); });
afterEach(() => { Object.assign(peersApiDeps, realDeps); cleanDirs(dirs); h.db.close(); });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const enc = (s: string) => new TextEncoder().encode(s);
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const T = { "x-cm-token": TOKEN };
const FRIEND = "7K3QABCDEFGH0000";

async function setup() {
  const dev = await makeDevice("files", "http://127.0.0.1:1", dirs);
  const me = await ensureIdentity(dev.dir);
  const m1: LocalManager = { id: "m1", label: "files · web", project: "web", status: "waiting" };
  const m2: LocalManager = { id: "m2", label: "files · api", project: "api", status: "waiting" };
  const wakes: string[] = [];
  const ctx: ChatCtx = { ...dev.ctx, managers: () => [m1, m2], inject: async (_id, text) => (wakes.push(text), "turn") };
  const thread = openThread(dev.db, managerHandle(me.deviceId, m1.label), [managerHandle(me.deviceId, m2.label)], "files");
  peersApiDeps.ctx = () => dev.ctx;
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
});

describe("the owner's routes", () => {
  test("the thread view lists a reference only; the file comes from GET /api/peers/files/<sha> typed by its bytes", async () => {
    const s = await setup();
    const img = attachment("a.png", PNG);
    await postMessage(s.ctx, s.dev.db, s.thread.id, managerSender(s.me, s.m1), "pic", img);
    const view = await call(req("GET", `/api/peers/threads/${s.thread.id}`, undefined, T));
    expect(view.status).toBe(200);
    expect(JSON.stringify(view.body)).not.toContain(b64(PNG));
    expect((view.body as { messages: { file: unknown }[] }).messages[0]!.file).toEqual({ name: "a.png", type: "image/png", sha256: img.sha256, size: PNG.length });
    const fileReq = req("GET", `/api/peers/files/${img.sha256}`, undefined, T);
    const r = await peersModule.read!(h.db, new URL(fileReq.url), fileReq, LOOP, PORT) as Response;
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PNG);
    expect((await call(req("GET", `/api/peers/files/${"0".repeat(64)}`, undefined, T))).status).toBe(404);
    expect((await call(req("GET", `/api/peers/files/${img.sha256}`))).status).toBe(403); // no page token
    const agent = req("GET", `/api/peers/files/${img.sha256}`, undefined, T);
    markActor(agent, "manager:abc");
    expect((await call(agent)).status).toBe(403); // an agent holding the page token is refused too
  });

  test("a stored file bigger than any we keep is refused without being read", async () => {
    const s = await setup();
    const sha = "b".repeat(64);
    keepAttachment({ file: attachment("x.txt", enc("x")) }, s.dev.dir); // makes the folder
    writeFileSync(filePath(sha, s.dev.dir), new Uint8Array(40_000));
    expect(serveFile(sha, s.dev.dir)).toBeNull();
  });

  test("the thread view holds the newest page and says when there is more", async () => {
    const s = await setup();
    const from = managerSender(s.me, s.m1);
    for (let i = 0; i < THREAD_PAGE + 2; i++) s.dev.db.query("UPDATE threads SET auto_turns = 0 WHERE id = ?").run(s.thread.id), await postMessage(s.ctx, s.dev.db, s.thread.id, from, `m${i}`);
    const page = (await call(req("GET", `/api/peers/threads/${s.thread.id}`, undefined, T))).body as { more: boolean; messages: { text: string }[] };
    expect(page.messages).toHaveLength(THREAD_PAGE);
    expect(page.more).toBe(true);
    expect(page.messages.at(-1)!.text).toBe(`m${THREAD_PAGE + 1}`);
    const all = (await call(req("GET", `/api/peers/threads/${s.thread.id}?limit=${THREAD_PAGE * 2}`, undefined, T))).body as { more: boolean; messages: unknown[] };
    expect(all.messages).toHaveLength(THREAD_PAGE + 2);
    expect(all.more).toBe(false);
  });

  test("POST post: a checked file is sent; renamed, oversized or malformed ones are refused with the reason", async () => {
    const s = await setup();
    const post = (body: Record<string, unknown>) => applyPeers(s.ctx, s.dev.db, "post", { thread: s.thread.id, ...body }, []);
    expect((await post({ text: "", file: { name: "a.png", b64: b64(PNG) } })).status).toBe(200);
    const renamed = await post({ text: "x", file: { name: "a.png", b64: b64(enc("<html>")) } });
    expect(renamed.status).toBe(400);
    expect(((await renamed.json()) as { error: string }).error).toContain("is not png");
    expect((await post({ text: "x", file: { name: "big.txt", b64: "A".repeat(50_000) } })).status).toBe(400);
    expect((await post({ text: "x", file: "nope" })).status).toBe(400);
    expect((await post({ text: "" })).status).toBe(400);
    const r = await call(req("POST", "/api/peers/post", { thread: s.thread.id, text: "ü".repeat(4000), file: { name: "max.txt", b64: b64(enc("a".repeat(32 * 1024))) } }, T));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("too large to send");
  });
});

describe("pruning files", () => {
  test("a rejected friend's file and an unreferenced one go; a kept message's file stays", async () => {
    const s = await setup();
    saveContact(s.dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
    const kept = attachment("keep.txt", enc("keep"));
    await postMessage(s.ctx, s.dev.db, s.thread.id, managerSender(s.me, s.m1), "mine", kept);
    const bad = attachment("bad.txt", enc("bad"));
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread: newId(), members: [`${FRIEND}/x`, managerHandle(s.me.deviceId, s.m1.label)], text: "hi", from: { handle: `${FRIEND}/x`, name: "x" }, data: { file: bad } };
    recordMessage(s.dev.db, { id: m.id, thread: m.thread, from: FRIEND, body: JSON.stringify(m), at: Date.now() });
    routeMessage(s.dev.db, s.me.deviceId, FRIEND, m);
    keepAttachment(m.data, s.dev.dir);
    const orphan = attachment("orphan.txt", enc("orphan"));
    keepAttachment({ file: orphan }, s.dev.dir);
    reject(s.dev.db, FRIEND, m.id);
    s.dev.db.query("INSERT INTO delivery (msg_id, to_device, state, at) VALUES ('GONEGONEGONEGONE', ?, 'sent', 0)").run(FRIEND);
    pruneChat(s.dev.db, Date.now(), s.dev.dir);
    expect(existsSync(filePath(orphan.sha256, s.dev.dir))).toBe(true); // younger than an hour: its message may still be on its way
    pruneChat(s.dev.db, Date.now() + 2 * PRUNE_FILE_MIN_AGE_MS, s.dev.dir);
    expect(existsSync(filePath(kept.sha256, s.dev.dir))).toBe(true);
    expect(existsSync(filePath(bad.sha256, s.dev.dir))).toBe(false);
    expect(existsSync(filePath(orphan.sha256, s.dev.dir))).toBe(false);
    expect(s.dev.db.query("SELECT 1 FROM delivery WHERE msg_id = 'GONEGONEGONEGONE'").get()).toBeNull();
  });

  test("referencedFiles: an own sent file is kept; a rejected, limited or emptied message's file is not", async () => {
    const s = await setup();
    saveContact(s.dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
    const own = attachment("own.txt", enc("own"));
    await postMessage(s.ctx, s.dev.db, s.thread.id, managerSender(s.me, s.m1), "mine", own);
    const friend = (name: string) => {
      const file = attachment(name, enc(name));
      const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread: newId(), members: [`${FRIEND}/x`, managerHandle(s.me.deviceId, s.m1.label)], text: "hi", from: { handle: `${FRIEND}/x`, name: "x" }, data: { file } };
      recordMessage(s.dev.db, { id: m.id, thread: m.thread, from: FRIEND, body: JSON.stringify(m), at: Date.now() });
      routeMessage(s.dev.db, s.me.deviceId, FRIEND, m);
      return { m, file };
    };
    const waiting = friend("waiting.txt");
    const rejected = friend("rejected.txt");
    reject(s.dev.db, FRIEND, rejected.m.id);
    const limited = friend("limited.txt");
    s.dev.db.query("UPDATE review SET state = 'limited' WHERE msg_id = ?").run(limited.m.id);
    const emptied = friend("emptied.txt");
    s.dev.db.query("UPDATE messages SET body = '{}' WHERE id = ?").run(emptied.m.id);
    const refs = referencedFiles(s.dev.db);
    expect(refs.has(own.sha256)).toBe(true);
    expect(refs.has(waiting.file.sha256)).toBe(true); // still waiting: the owner may yet forward it
    expect(refs.has(rejected.file.sha256)).toBe(false);
    expect(refs.has(limited.file.sha256)).toBe(false);
    expect(refs.has(emptied.file.sha256)).toBe(false);
  });

  test("pruneFiles leaves writes in flight and young files alone", async () => {
    const s = await setup();
    const folder = join(s.dev.dir, "peers", "files");
    const young = attachment("young.txt", enc("young"));
    keepAttachment({ file: young }, s.dev.dir);
    writeFileSync(join(folder, `${young.sha256}.1.2.tmp`), "partial");
    expect(pruneFiles(new Set(), s.dev.dir)).toBe(0);
    expect(pruneFiles(new Set(), s.dev.dir, Date.now() + 2 * PRUNE_FILE_MIN_AGE_MS)).toBe(1);
    expect(existsSync(join(folder, `${young.sha256}.1.2.tmp`))).toBe(true);
  });
});

describe("the review list", () => {
  test("each item carries its message's text and file, however deep it sits in a busy thread", async () => {
    const s = await setup();
    saveContact(s.dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
    const file = attachment("plan.md", enc("# plan"));
    const thread = newId();
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread, members: [`${FRIEND}/x`, managerHandle(s.me.deviceId, s.m1.label)], text: "old ask", from: { handle: `${FRIEND}/x`, name: "x" }, data: { file } };
    recordMessage(s.dev.db, { id: m.id, thread, from: FRIEND, body: JSON.stringify(m), at: Date.now() - 1000 });
    routeMessage(s.dev.db, s.me.deviceId, FRIEND, m);
    raiseAsk(s.dev.db, FRIEND, m.id, "Asks for work.");
    const later = s.dev.db.query("INSERT INTO messages (id, thread_id, from_device, body, at) VALUES (?, ?, ?, ?, ?)");
    for (let i = 0; i < THREAD_PAGE + 20; i++) later.run(newId(), thread, s.me.deviceId, JSON.stringify({ k: "msg", text: `n${i}`, from: { handle: "x/y", name: "y" } }), Date.now() + i);
    const r = await call(req("GET", "/api/peers/review", undefined, T));
    expect(r.status).toBe(200);
    expect((r.body as { items: unknown[] }).items).toEqual([expect.objectContaining({ msgId: m.id, text: "old ask", file: { name: "plan.md", type: "text/markdown", sha256: file.sha256, size: 6 } })]);
  });
});

describe("the CLI reader", () => {
  test("`peers read` from a manager's session reads as that manager, so a message redirected to it shows", async () => {
    const s = await setup();
    saveContact(s.dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
    const api = managerHandle(s.me.deviceId, s.m2.label);
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread: s.thread.id, members: [`${FRIEND}/x`, managerHandle(s.me.deviceId, s.m1.label), api], text: "for api", from: { handle: `${FRIEND}/x`, name: "x" } };
    s.dev.db.query("INSERT INTO members (thread_id, handle) VALUES (?, ?)").run(s.thread.id, `${FRIEND}/x`);
    recordMessage(s.dev.db, { id: m.id, thread: m.thread, from: FRIEND, body: JSON.stringify(m), at: Date.now() });
    routeMessage(s.dev.db, s.me.deviceId, FRIEND, m);
    redirect(s.dev.db, FRIEND, m.id, api);
    const reader = await cliReader(s.dev.ctx, [s.m1, s.m2], { CLAUDE_MANAGER_HOST_SESSION: "m2" });
    expect(reader).toBe(api);
    expect(await readText(s.dev.ctx, s.dev.db, s.thread.id, reader)).toContain("for api");
    expect(await cliReader(s.dev.ctx, [s.m1, s.m2], {})).toBeUndefined();
  });
});

describe("the owner's page", () => {
  test("an image is shown only when its bytes are a png or jpeg as typed", () => {
    expect(isSafeImage("image/png", PNG)).toBe(true);
    expect(isSafeImage("image/jpeg", PNG)).toBe(false);
    expect(isSafeImage("image/svg+xml", enc("<svg/>"))).toBe(false);
    expect(isSafeImage("text/plain", enc("hi"))).toBe(false);
  });

  test("a text file is collapsed and not fetched until the owner opens it", () => {
    const html = renderToStaticMarkup(<PeerFileBlock file={{ name: "n.md", type: "text/markdown", size: 20, sha256: "a".repeat(64) }} />);
    expect(html).toContain("<details");
    expect(html).toContain("n.md · 1 KiB");
  });

  test("the review row shows the file's name, type and size before the owner forwards it", () => {
    expect(fileLine({ name: "plan.md", type: "text/markdown", size: 3000 })).toBe("plan.md · text/markdown · 3 KiB");
    const row = { id: `${FRIEND}:M1`, fromDevice: FRIEND, msgId: "M1", threadId: "T1", target: "X/web", toHandle: null, state: "waiting" as const, at: 0, expiresAt: 1,
      decidedAt: null, decidedBy: null, tag: "7K3Q", name: "budi", title: "t", text: "see attached", file: { name: "<b>plan</b>.md", type: "text/markdown", size: 3000, sha256: "a".repeat(64) } };
    const html = renderToStaticMarkup(<ReviewList rows={[row]} now={0} managers={[]} busy={false} onAct={() => {}} />);
    expect(html).toContain("Attached: &lt;b&gt;plan&lt;/b&gt;.md · text/markdown · 3 KiB");
  });

  test("the picker refuses other kinds and files over 32 KiB before upload", async () => {
    const f = (name: string, size: number) => ({ name, size, arrayBuffer: async () => new ArrayBuffer(size) });
    await expect(readPeerFile(f("page.html", 10))).rejects.toThrow("only png, jpg, txt, md and json");
    await expect(readPeerFile(f("big.txt", 40_000))).rejects.toThrow("at most 32 KiB");
    expect(await readPeerFile({ name: "a.txt", size: 2, arrayBuffer: async () => enc("hi").buffer as ArrayBuffer })).toEqual({ name: "a.txt", b64: "aGk=" });
  });
});
