import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DOWNLOADS_KEEP_MS, downloadsDir, downloadsRoot, ensureDownloadsDir, listDownloads, presetDownloadDir, sweepDownloads, UPLOAD_KEEP_MS } from "../src/browser/browser.downloads.ts";
import { rfc5987, UPLOAD_BODY_MAX } from "../src/server/browser.downloads.api.ts";
import { DOWNLOAD_PATH_FLAG } from "../src/browser/browser.launch.ts";
import { reap } from "../src/browser/browser.reap.ts";
import { closeById, openSession } from "../src/browser/browser.session.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import { markActor } from "../src/server/access.guard.ts";
import { isWriteRoute } from "../src/server/api.routes.ts";
import { browserApiDeps, browserModule } from "../src/server/browser.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// Downloads land in browser/downloads/<session> (never ~/Downloads): the launch flag, the owner-only list/file routes
// with their traversal refusals, the agent's `browser downloads` for its own session only, and the 7-day reap.

// test-only values
const TOKEN = "k".repeat(64);
const PORT = 4567;
const SESSION: WriteSession = { token: TOKEN, readOnly: false };
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = 24 * 3_600_000;

let rig: Rig;
let site: PageServer;
let said: string[];
const savedDeps = browserApiDeps.deps;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
  browserApiDeps.deps = () => rig.deps;
  said = [];
});
afterEach(async () => {
  browserApiDeps.deps = savedDeps;
  await site.stop();
  rig.stop();
});

const open = (who = caller()) => openSession({ url: `${site.url}/account`, profile: "admin" }, who, rig.deps);
const put = (id: string, name: string, text: string, mtime?: number) => {
  const file = join(ensureDownloadsDir(id), name);
  writeFileSync(file, text);
  if (mtime !== undefined) utimesSync(file, mtime / 1000, mtime / 1000);
  return file;
};
const get = async (path: string, opts: { agent?: boolean; token?: string | null } = {}) => {
  const r = new Request(`${BASE}${path}`, { headers: opts.token === null ? {} : { "x-cm-token": opts.token ?? TOKEN } });
  if (opts.agent) markActor(r, "manager:abcdef123456");
  return (await browserModule.read(undefined as never, new URL(r.url), r, SESSION))!;
};
const ioFor = (who = caller()): BrowserIo => ({ deps: rig.deps, caller: who, out: (t) => void said.push(t), err: (t) => void said.push(t) });

test("each session launches with its own private downloads folder, never the owner's ~/Downloads", async () => {
  const a = await open();
  const b = await open();
  const launches = rig.fake.calls().filter((c) => c.argv.includes("open") && c.argv.includes(DOWNLOAD_PATH_FLAG));
  expect(launches).toHaveLength(2);
  const dirs = launches.map((c) => c.argv[c.argv.indexOf(DOWNLOAD_PATH_FLAG) + 1]!);
  expect(dirs).toEqual([downloadsDir(a.id), downloadsDir(b.id)]);
  for (const d of dirs) {
    expect(d.startsWith(downloadsRoot())).toBe(true);
    expect(d.startsWith(join(homedir(), "Downloads"))).toBe(false);
    expect(statSync(d).mode & 0o777).toBe(0o700);
  }
  expect(statSync(downloadsRoot()).mode & 0o777).toBe(0o700);
  // The flag comes before the verb, so agent-browser takes it as a launch option.
  const argv = launches[0]!.argv;
  expect(argv.indexOf(DOWNLOAD_PATH_FLAG)).toBeLessThan(argv.indexOf("open"));
});

test("GET downloads lists files newest first with a limit, hides dot files and folders; GET a file streams it as an attachment", async () => {
  const s = await open();
  const now = Date.now();
  put(s.id, "old.txt", "old", now - 60_000);
  put(s.id, "new report.pdf", "newest", now);
  put(s.id, ".hidden", "x");
  mkdirSync(join(downloadsDir(s.id), ".upload-x"), { recursive: true });
  const res = await get(`/api/browser/sessions/${s.id}/downloads`);
  expect(res.status).toBe(200);
  const list = (await res.json()) as { name: string; size: number; mtime: number }[];
  expect(list.map((f) => [f.name, f.size])).toEqual([["new report.pdf", 6], ["old.txt", 3]]);
  const one = (await (await get(`/api/browser/sessions/${s.id}/downloads?limit=1`)).json()) as unknown[];
  expect(one).toHaveLength(1);
  expect((await get(`/api/browser/sessions/${s.id}/downloads?limit=0`)).status).toBe(400);
  expect((await get(`/api/browser/sessions/${s.id}/downloads?limit=201`)).status).toBe(400);

  const file = await get(`/api/browser/sessions/${s.id}/downloads/${encodeURIComponent("new report.pdf")}`);
  expect(file.status).toBe(200);
  expect(file.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''new%20report.pdf");
  expect(file.headers.get("content-type")).toBe("application/octet-stream");
  expect(await file.text()).toBe("newest");
  expect((await get(`/api/browser/sessions/${s.id}/downloads/nope.txt`)).status).toBe(404);
});

test("a file name that leaves the folder is refused: ../, encoded dots and slashes, hidden names, a symlink out", async () => {
  const s = await open();
  const other = await open();
  put(other.id, "secret.txt", "other session");
  writeFileSync(join(downloadsRoot(), "outside.txt"), "outside");
  symlinkSync(join(downloadsDir(other.id), "secret.txt"), join(ensureDownloadsDir(s.id), "link.txt"));
  const paths = [
    `/api/browser/sessions/${s.id}/downloads/${encodeURIComponent(`../${other.id}/secret.txt`)}`,
    `/api/browser/sessions/${s.id}/downloads/%2e%2e%2foutside.txt`,
    `/api/browser/sessions/${s.id}/downloads/..%2Foutside.txt`,
    `/api/browser/sessions/${s.id}/downloads/%2e%2e`,
    `/api/browser/sessions/${s.id}/downloads/.upload-x`,
    `/api/browser/sessions/${s.id}/downloads/link.txt`,
    `/api/browser/sessions/${s.id}/downloads/%E0%A4%A`,
    `/api/browser/sessions/..%2F${s.id}/downloads`,
  ];
  for (const p of paths) {
    const res = await get(p);
    expect([400, 404]).toContain(res.status);
    expect(await res.text()).not.toContain("other session");
  }
  // A link inside the folder is not even listed (regular files only).
  expect(listDownloads(s.id).files.map((f) => f.name)).toEqual([]);
});

test("the downloads routes are the owner's: an agent gets 403, a call without the token 403; upload is a write route", async () => {
  const s = await open();
  put(s.id, "a.txt", "a");
  expect((await get(`/api/browser/sessions/${s.id}/downloads`, { agent: true })).status).toBe(403);
  expect((await get(`/api/browser/sessions/${s.id}/downloads/a.txt`, { agent: true })).status).toBe(403);
  expect((await get(`/api/browser/sessions/${s.id}/downloads`, { token: null })).status).toBe(403);
  expect(isWriteRoute("POST", `/api/browser/sessions/${s.id}/upload`)).toBe(true);
  expect(isWriteRoute("GET", `/api/browser/sessions/${s.id}/downloads`)).toBe(false);
  const up = new Request(`${BASE}/api/browser/sessions/${s.id}/upload`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "multipart/form-data; boundary=x" }, body: "--x--\r\n" });
  markActor(up, "manager:abcdef123456");
  expect((await browserModule.write(up, undefined as never, new URL(up.url).pathname, SESSION, PORT)).status).toBe(403);
});

test("an upload body over the cap is 413 (declared or streamed); an agent is refused before its body is read", async () => {
  const s = await open();
  const path = `/api/browser/sessions/${s.id}/upload`;
  const post = (body: BodyInit, headers: Record<string, string> = {}, agent = false) => {
    const r = new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "multipart/form-data; boundary=x", ...headers }, body });
    if (agent) markActor(r, "manager:abcdef123456");
    return browserModule.write(r, undefined as never, path, SESSION, PORT);
  };
  expect((await post("x", { "content-length": String(UPLOAD_BODY_MAX + 1) })).status).toBe(413);
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(UPLOAD_BODY_MAX)); c.enqueue(new Uint8Array(1)); c.close(); } });
  expect((await post(stream)).status).toBe(413);
  expect((await post("x", { "content-length": String(UPLOAD_BODY_MAX + 1) }, true)).status).toBe(403);
});

test("filename*= escapes the characters encodeURIComponent leaves", () => {
  expect(rfc5987("it's (a)*b é.txt")).toBe("it%27s%20%28a%29%2Ab%20%C3%A9.txt");
});

test("the profile's own download folder points at the session's, merging into its preferences; a broken file is left alone", async () => {
  const s = await open();
  const prefs = JSON.parse(readFileSync(join(rig.home, "profiles", "admin", "Default", "Preferences"), "utf8"));
  expect(prefs.download).toEqual({ default_directory: downloadsDir(s.id), prompt_for_download: false });
  expect(prefs.savefile.default_directory).toBe(downloadsDir(s.id));
  const prof = join(rig.home, "p2");
  mkdirSync(join(prof, "Default"), { recursive: true });
  writeFileSync(join(prof, "Default", "Preferences"), JSON.stringify({ profile: { name: "Work" }, download: { directory_upgrade: true } }));
  expect(presetDownloadDir(prof, "/x/dl")).toBe(true);
  const merged = JSON.parse(readFileSync(join(prof, "Default", "Preferences"), "utf8"));
  expect(merged).toEqual({ profile: { name: "Work" }, download: { directory_upgrade: true, default_directory: "/x/dl", prompt_for_download: false }, savefile: { default_directory: "/x/dl" } });
  writeFileSync(join(prof, "Default", "Preferences"), "{not json");
  expect(presetDownloadDir(prof, "/x/dl")).toBe(false);
  expect(readFileSync(join(prof, "Default", "Preferences"), "utf8")).toBe("{not json");
});

test("browser downloads lists the agent's own session with absolute paths, refuses another agent's and a closed one", async () => {
  const s = await open();
  const file = put(s.id, "invoice.pdf", "pdf");
  expect(await runBrowser(["downloads"], ioFor())).toBe(0);
  expect(said.join("\n")).toContain(file);
  said = [];
  expect(await runBrowser(["downloads", "--json"], ioFor())).toBe(0);
  expect(JSON.parse(said[0]!)).toMatchObject({ session: s.id, total: 1, files: [{ name: "invoice.pdf", size: 3, path: file }] });

  const stranger = caller("999999999999");
  await expect(runBrowser(["downloads", "--session", s.id], ioFor(stranger))).rejects.toThrow(/belongs to another session/);
  await closeById(s.id, caller(), rig.deps);
  await expect(runBrowser(["downloads", "--session", s.id], ioFor())).rejects.toThrow(/no browser session/);
  said = [];
  expect(await runBrowser(["downloads", "--session", s.id], ioFor({ agent: false, id: null, by: "cli" }))).toBe(0); // the owner still can
  expect(said.join("\n")).toContain(file);
});

test("reap removes downloads folders of sessions gone for 7 days only; live ones and other files stay", async () => {
  const live = await open();
  const now = Date.now();
  const old = ensureDownloadsDir("b-gone1234-1");
  const recent = ensureDownloadsDir("b-gone1234-2");
  put(live.id, "keep.txt", "k");
  utimesSync(old, (now - DOWNLOADS_KEEP_MS - DAY) / 1000, (now - DOWNLOADS_KEEP_MS - DAY) / 1000);
  utimesSync(recent, (now - DOWNLOADS_KEEP_MS + DAY) / 1000, (now - DOWNLOADS_KEEP_MS + DAY) / 1000);
  utimesSync(downloadsDir(live.id), (now - 30 * DAY) / 1000, (now - 30 * DAY) / 1000);
  const oldUpload = join(downloadsDir(live.id), ".upload-old");
  const newUpload = join(downloadsDir(live.id), ".upload-new");
  mkdirSync(oldUpload);
  mkdirSync(newUpload);
  utimesSync(oldUpload, (now - UPLOAD_KEEP_MS - 60_000) / 1000, (now - UPLOAD_KEEP_MS - 60_000) / 1000);
  const stray = join(downloadsRoot(), "not-a-session");
  mkdirSync(stray);
  utimesSync(stray, 0, 0);
  const r = await reap(rig.deps);
  expect(r.downloads).toBe(1);
  expect(existsSync(old)).toBe(false);
  expect(existsSync(recent) && existsSync(stray)).toBe(true);
  expect(existsSync(join(downloadsDir(live.id), "keep.txt"))).toBe(true);
  expect([existsSync(oldUpload), existsSync(newUpload)]).toEqual([false, true]); // uploads go after 1 h, even in a live session
  // The live session's folder was touched: once it closes, its 7 days start from now.
  expect(statSync(downloadsDir(live.id)).mtimeMs).toBeGreaterThan(now - DAY);
  expect(sweepDownloads(new Set(), now + DOWNLOADS_KEEP_MS - DAY)).toBe(1); // later on, only `recent` is due; the closed live one is not yet
  expect(existsSync(downloadsDir(live.id))).toBe(true);
});
