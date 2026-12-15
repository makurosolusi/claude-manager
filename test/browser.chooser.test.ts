import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ensureDownloadsDir, listDownloads } from "../src/browser/browser.downloads.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { closeById, openSession } from "../src/browser/browser.session.ts";
import { markActor } from "../src/server/access.guard.ts";
import { browserApiDeps, browserModule } from "../src/server/browser.api.ts";
import { createBroker } from "../src/server/browser.broker.ts";
import type { CdpEvents } from "../src/server/browser.cdp.ts";
import { safeName, UPLOAD_MAX_BYTES, UPLOAD_MAX_FILES } from "../src/server/browser.chooser.ts";
import { keyboardIdOf, type TermWs } from "../src/server/managers.term.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { until } from "./managers.term.fixture.ts";

// The file chooser in the broker, the CDP watcher stubbed: bchooser goes to sockets with input rights only, an upload
// puts the written files into the chooser's input by its backend node, the caps and cancel hold, a navigation or a
// hand-back closes it; and bdownloads tells the watchers how many files the page downloaded.

// test-only values
const TOKEN = "k".repeat(64);
const PORT = 4567;
const SESSION: WriteSession = { token: TOKEN, readOnly: false };
const BASE = `http://127.0.0.1:${PORT}`;
const SLOW = 60_000;
const NODE = 42;
type Frame = Record<string, unknown>;

let rig: Rig;
let site: PageServer;
const stops: (() => void)[] = [];
const savedDeps = browserApiDeps.deps;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
  browserApiDeps.deps = () => rig.deps;
});
afterEach(async () => {
  for (const fn of stops.splice(0).reverse()) fn();
  browserApiDeps.deps = savedDeps;
  await Bun.sleep(50);
  await site.stop();
  rig.stop();
});

function sock(by: string) {
  const sent: Frame[] = [];
  const data = { deviceId: null, by, keyboard: keyboardIdOf(by), hello: true, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null };
  const ws = { data, readyState: 1, remoteAddress: "127.0.0.1", send: (m: string) => (sent.push(JSON.parse(m)), m.length), getBufferedAmount: () => 0, close: () => {} };
  return { ws: ws as unknown as TermWs, sent, of: (type: string) => sent.filter((f) => f.type === type) };
}

function setup() {
  const watchers: { on: CdpEvents; closed: boolean }[] = [];
  const filled: { session: string; node: number; files: string[] }[] = [];
  const fail = { setFiles: null as string | null };
  const sockets: TermWs[] = [];
  const broker = createBroker((ws, f) => void ws.send(JSON.stringify(f)), false, sockets, {
    deps: () => rig.deps, scanMs: 50, reapMs: SLOW, handBackMs: SLOW, downloadsMs: 30, terminalInput: () => "loopback",
    owner: {
      cdpUrlOf: async (_r, id) => `ws://127.0.0.1:9/devtools/browser/${id}`,
      watchCdp: (_id, _url, on) => {
        const w = { on, closed: false };
        watchers.push(w);
        return {
          close: () => void (w.closed = true),
          setFiles: async (session, node, files) => {
            if (fail.setFiles) throw new Error(fail.setFiles);
            filled.push({ session, node, files });
          },
        };
      },
      followPopup: async () => null,
      tabAction: async () => ({ ok: true }),
    },
  });
  stops.push(() => broker.stop());
  const add = (by: string) => {
    const s = sock(by);
    sockets.push(s.ws);
    return s;
  };
  return { broker, watchers, filled, fail, add };
}
type Setup = ReturnType<typeof setup>;

/** A session the holder watches and has taken over, a device (no input rights) watching too. */
async function owned(t: Setup) {
  const s = await openSession({ url: `${site.url}/account`, profile: "admin" }, caller(), rig.deps);
  const holder = t.add("loopback");
  const device = t.add("dev-1");
  for (const v of [holder, device]) t.broker.handle(v.ws, { type: "bsub", id: s.id, mode: "stage" });
  await until(() => holder.of("bstate").length > 0 && device.of("bstate").length > 0);
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner" && t.watchers.length === 1);
  return { s, holder, device, on: t.watchers[0]!.on };
}

function upload(id: string, files: File[], agent = false): Promise<Response> {
  const form = new FormData();
  for (const f of files) form.append("files", f, f.name);
  const r = new Request(`${BASE}/api/browser/sessions/${id}/upload`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN }, body: form });
  if (agent) markActor(r, "manager:abcdef123456");
  return browserModule.write(r, undefined as never, new URL(r.url).pathname, SESSION, PORT);
}
const file = (name: string, text: string) => new File([text], name);

test("a chooser goes to the holder only; an upload fills it by its backend node with the written files and closes it", async () => {
  const t = setup();
  const { s, holder, device, on } = await owned(t);
  on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: true });
  await until(() => holder.of("bchooser").length === 1);
  expect(holder.of("bchooser")[0]).toEqual({ type: "bchooser", id: s.id, multiple: true });
  expect(device.of("bchooser")).toEqual([]);

  const res = await upload(s.id, [file("a.txt", "alpha"), file("../../evil.txt", "beta")]);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect(t.filled).toHaveLength(1);
  expect(t.filled[0]!.session).toBe("S-P0");
  expect(t.filled[0]!.node).toBe(NODE);
  const paths = t.filled[0]!.files;
  expect(paths.map((p) => readFileSync(p, "utf8"))).toEqual(["alpha", "beta"]);
  const dir = ensureDownloadsDir(s.id);
  for (const p of paths) expect(p.startsWith(`${dir}/.upload-`)).toBe(true);
  expect(paths[1]!.endsWith("/evil.txt")).toBe(true);
  expect(listDownloads(s.id).total).toBe(0); // uploads are not downloads
  await until(() => holder.of("bchooser").length === 2);
  expect(holder.of("bchooser")[1]).toEqual({ type: "bchooser", id: s.id, closed: true });
  expect(device.of("bchooser")).toEqual([]);
  // Nothing open any more: a second upload is refused.
  const again = await upload(s.id, [file("b.txt", "b")]);
  expect(again.status).toBe(409);
  expect(((await again.json()) as { ok: boolean }).ok).toBe(false);
});

test("caps: no files, a second file for a single chooser, more than 20 files, more than 50 MB; Chrome's refusal comes back", async () => {
  const t = setup();
  const { s, on } = await owned(t);
  on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: false });
  const errorOf = async (r: Promise<Response>) => {
    const res = await r;
    return [res.status, ((await res.json()) as { error?: string }).error ?? ""] as const;
  };
  expect((await errorOf(upload(s.id, [])))[0]).toBe(400);
  expect(await errorOf(upload(s.id, [file("a", "a"), file("b", "b")]))).toEqual([400, "files: this chooser takes one file"]);
  on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: true });
  const many = Array.from({ length: UPLOAD_MAX_FILES + 1 }, (_, i) => file(`f${i}`, "x"));
  expect((await errorOf(upload(s.id, many)))[0]).toBe(413);
  const big = new File([new Uint8Array(UPLOAD_MAX_BYTES / 2 + 1)], "half");
  expect((await errorOf(upload(s.id, [big, big])))[0]).toBe(413);
  expect(t.filled).toEqual([]);
  t.fail.setFiles = "DOM.setFileInputFiles in b: No node found for given backend id";
  expect(await errorOf(upload(s.id, [file("a", "a")]))).toEqual([409, t.fail.setFiles]);
  expect((await upload(s.id, [file("a", "a")], true)).status).toBe(403); // agents never answer the owner's chooser
});

test("cancel needs input rights and clears the chooser; a navigation and a hand-back close it too", async () => {
  const t = setup();
  const { s, holder, device, on } = await owned(t);
  on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: false });
  await until(() => holder.of("bchooser").length === 1);
  t.broker.handle(device.ws, { type: "bchooser", id: s.id, cancel: true });
  await until(() => device.of("berror").length === 1);
  expect(device.of("berror")[0]!.status).toBe(403);
  t.broker.handle(holder.ws, { type: "bchooser", id: s.id, cancel: true });
  await until(() => holder.of("bchooser").length === 2);
  expect(holder.of("bchooser")[1]).toEqual({ type: "bchooser", id: s.id, closed: true });
  expect((await upload(s.id, [file("a", "a")])).status).toBe(409);

  on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: false });
  on.navigated!("S-OTHER"); // another page navigating leaves it open
  on.navigated!("S-P0");
  await until(() => holder.of("bchooser").length === 4);
  expect(holder.of("bchooser")[3]).toEqual({ type: "bchooser", id: s.id, closed: true });

  on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: false });
  await until(() => holder.of("bchooser").length === 5);
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: false });
  await until(() => holder.of("bchooser").length === 6);
  expect(holder.of("bchooser")[5]).toEqual({ type: "bchooser", id: s.id, closed: true });
  expect(t.watchers[0]!.closed).toBe(true);
});

test("uploaded files stay for the page to read, then go when that page navigates or the session ends, not on a hand-back", async () => {
  const t = setup();
  const { s, holder, on } = await owned(t);
  const give = async (n: number) => {
    on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: false });
    expect((await upload(s.id, [file("a.txt", "a")])).status).toBe(200);
    return t.filled[n - 1]!.files[0]!;
  };
  const first = await give(1);
  expect(readFileSync(first, "utf8")).toBe("a"); // Chrome reads it only when the page does
  on.navigated!("S-OTHER");
  expect(existsSync(first)).toBe(true);
  on.navigated!("S-P0");
  expect(existsSync(first)).toBe(false);

  const second = await give(2);
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: false });
  await until(() => readSession(s.id)?.control === "agent");
  await Bun.sleep(50);
  expect(existsSync(second)).toBe(true); // the agent may still send the form
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: true });
  await until(() => t.watchers.length === 2);
  t.watchers[1]!.on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: false });
  expect((await upload(s.id, [file("c.txt", "c")])).status).toBe(200);
  const path = t.filled[2]!.files[0]!;
  await closeById(s.id, caller(), rig.deps);
  await until(() => !existsSync(path));
});

test("a 200-emoji name is cut to 200 bytes with its extension; a file that cannot be saved is a 400 and the chooser stays", async () => {
  const t = setup();
  const { s, on } = await owned(t);
  on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: false });
  const long = `${"😀".repeat(200)}.pdf`;
  expect((await upload(s.id, [file(long, "pdf")])).status).toBe(200);
  const name = basename(t.filled[0]!.files[0]!);
  expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
  expect(name.endsWith(".pdf")).toBe(true);
  expect(name.startsWith("😀😀")).toBe(true);
  expect(safeName("../.hidden")).toBe("hidden");

  on.chooser!({ session: "S-P0", backendNodeId: NODE, multiple: false });
  const dir = ensureDownloadsDir(s.id);
  renameSync(dir, `${dir}.away`);
  writeFileSync(dir, "a file where the folder should be"); // test-only: makes the save fail
  try {
    const res = await upload(s.id, [file("x.txt", "x")]);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("could not save");
  } finally {
    rmSync(dir);
    renameSync(`${dir}.away`, dir);
  }
  expect(t.filled).toHaveLength(1);
  expect((await upload(s.id, [file("x.txt", "x")])).status).toBe(200); // still open
});

test("bdownloads: the count on joining and when the folder changes, to viewers with input rights", async () => {
  const t = setup();
  const s = await openSession({ url: `${site.url}/account`, profile: "admin" }, caller(), rig.deps);
  const holder = t.add("loopback");
  const device = t.add("dev-1");
  for (const v of [holder, device]) t.broker.handle(v.ws, { type: "bsub", id: s.id, mode: "thumb" });
  await until(() => holder.of("bdownloads").length === 1);
  expect(holder.of("bdownloads")[0]).toEqual({ type: "bdownloads", id: s.id, count: 0 });
  await Bun.write(join(ensureDownloadsDir(s.id), "x.pdf"), "pdf");
  await until(() => holder.of("bdownloads").length === 2);
  expect(holder.of("bdownloads")[1]).toEqual({ type: "bdownloads", id: s.id, count: 1 });
  await Bun.sleep(100);
  expect(holder.of("bdownloads")).toHaveLength(2); // no change, no frame
  expect(device.of("bdownloads")).toEqual([]);
});
