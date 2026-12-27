import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { askBinding, askScriptArgs } from "../src/browser/browser.ask.script.ts";
import { isProtectionFile } from "../src/policy/policy.three.ts";
import { forgetProfilePermissions, permissionsFile, rememberPermission, sitePermissions } from "../src/browser/browser.permissions.ts";
import { askText, deviceProblem, originOf, whoseText } from "../src/browser/browser.permissions.text.ts";
import { claimSession, readSession, readSessions, removeSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { execVerb } from "../src/browser/browser.session.ts";
import { markActor } from "../src/server/access.guard.ts";
import { browserModule, sessionView } from "../src/server/browser.api.ts";
import { permissionTarget, unsureWait } from "../src/server/browser.permissions.api.ts";
import type { PermissionEvents } from "../src/server/browser.permissions.cdp.ts";
import { createPermissionWatch, type PermissionWatch } from "../src/server/browser.permissions.ts";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The watcher over a fake Chrome connection, the store and the owner-only routes. The page side and the real Chrome are
// in browser.permissions.live.test.ts.

useTempHome();
// test-only values
const TOKEN = "k".repeat(64);
const PORT = 4567;
const BASE = `http://127.0.0.1:${PORT}`;
const SITE = "https://meet.example.com";

let rig: Rig;
let watch: PermissionWatch;
let on: PermissionEvents;
/** What Chrome was told, "listen" when it starts to hear the pages. */
let chrome: string[];
let told: string[];
let failLink = false;
let failSet: (name: string, setting: string) => boolean;
/** The hosts Chrome says the browsers show. */
let shown: string[];
/** Held calls the page was told to go on with. */
let released: string[];

beforeEach(() => {
  rig = makeRig();
  [chrome, told, shown, released, failLink] = [[], [], ["meet.example.com"], [], false];
  failSet = () => false;
  watch = createPermissionWatch({
    run: () => rig.deps.run, cdpUrlOf: async () => "ws://127.0.0.1:1/x", computer: "studio", platform: "darwin",
    link: async (_id, _url, _binding, events) => {
      if (failLink) throw new Error("no connection");
      on = events;
      const set = async (o: string, n: string, s: string) => {
        if (failSet(n, s)) throw new Error(`no answer for ${n}`);
        chrome.push(`${n}=${s} ${o}`);
      };
      return { set, hosts: async () => shown, listen: () => void chrome.push("listen"), close: () => void chrome.push("close") };
    },
    notify: async (id) => told.push(id), changed: () => {},
  });
  permissionTarget.watch = watch;
});
afterEach(() => {
  watch.stop();
  permissionTarget.watch = null;
  rig.stop();
});

function session(over: Partial<StoredSession> = {}): string {
  const s = claimSession("abcdef123456", (id) => ({
    id, owner: { callerId: "abcdef123456", agent: "coder", task: "" }, profile: "work", clone: null, streamPort: null, daemonPid: null,
    createdAt: 1, lastBeat: 1, lastAction: "open", url: "meet.example.com/", control: "agent", attention: null, headed: false, ...over,
  }));
  return s.id;
}
async function live(over: Partial<StoredSession> = {}): Promise<string> {
  const id = session(over);
  chrome = [];
  watch.sync(readSessions());
  await until(() => chrome.includes("listen"));
  return id;
}
const says = (page: string, m: object, url = `${SITE}/room?x=1`) => on.message(page, url, JSON.stringify({ go: page, key: "k", ...m }), (go) => released.push(go));
const askOf = (id: string) => readSession(id)?.ask ?? null;

const write = async (path: string, body: unknown, agent = false) => {
  const req = new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, host: `127.0.0.1:${PORT}`, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (agent) markActor(req, "manager:abcdef123456");
  const res = await browserModule.write(req, undefined as never, path, { token: TOKEN, readOnly: false }, PORT);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const answer = (id: string, a: string, ask = askOf(id)?.id, agent = false) => write(`/api/browser/sessions/${id}/permission`, { ask, answer: a }, agent);

test("a page's question shows on the session, needs the owner and tells them once; nothing is allowed by itself", async () => {
  const id = await live();
  says("T1", { ask: ["camera", "microphone"] });
  says("T1", { ask: ["camera", "microphone"] });
  expect(askOf(id)).toMatchObject({ origin: SITE, wants: ["camera", "microphone"], computer: "studio" });
  expect(readSession(id)?.attention).toBe("meet.example.com wants to use the camera and the microphone");
  expect(told).toEqual([id]);
  expect(chrome).toEqual(["listen"]);
  expect(sessionView(readSession(id)!).ask).toEqual(askOf(id));
});

test("Allow is set in Chrome, remembered for the profile and site, and clears the question", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  expect((await answer(id, "allow")).status).toBe(200);
  expect(chrome).toEqual(["listen", `camera=granted ${SITE}`]);
  expect(sitePermissions("work")).toEqual([{ origin: SITE, name: "camera", setting: "allow" }]);
  expect(readSession(id)).toMatchObject({ ask: null, attention: null, needsYouAt: null });
});

test("Allow once is never kept and ends when the page is left; another tab's own once stays", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  expect((await answer(id, "once")).status).toBe(200);
  says("T2", { ask: ["microphone"] });
  await answer(id, "once");
  expect(sitePermissions("work")).toEqual([]);
  on.left("T1");
  expect(chrome).toEqual(["listen", `camera=granted ${SITE}`, `microphone=granted ${SITE}`, `camera=prompt ${SITE}`]);
});

test("Block is set, remembered, and a new session has both answers before any page is heard", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  expect((await answer(id, "block")).status).toBe(200);
  expect(chrome.at(-1)).toBe(`camera=denied ${SITE}`);
  rememberPermission("work", "https://a.example", ["camera"], "allow");
  rememberPermission("other", "https://b.example", ["camera"], "allow");
  removeSession(id);
  await live();
  expect(chrome).toEqual(["close", "camera=granted https://a.example", `camera=denied ${SITE}`, "listen"]);
});

type AuditRow = { rule: string; decision: string; detail: { command: string; target: string } };
const auditRows = () =>
  existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l) as AuditRow).filter((r) => r.rule === "browser:permission") : [];

for (const name of ["notifications", "geolocation", "clipboard-read"] as const) {
  test(`an agent's browser is told no to ${name} by itself: no question, no notice, nothing set or kept`, async () => {
    const id = await live();
    says("T1", { ask: [name] });
    expect(released).toEqual(["T1"]);
    expect(askOf(id)).toBeNull();
    expect(readSession(id)?.attention).toBeNull();
    expect(told).toEqual([]);
    expect(chrome).toEqual(["listen"]);
    expect(existsSync(permissionsFile())).toBe(false);
    expect(auditRows()).toMatchObject([{ decision: "deny", detail: { target: "meet.example.com", command: `permission work ${id} block:by-app:${name} denied` } }]);
  });
}

test("a refused page that keeps asking goes on each time with one audit line, until the page is left", async () => {
  await live();
  for (let i = 0; i < 11; i++) says("T1", { ask: ["notifications"] });
  expect(released).toHaveLength(11);
  expect(auditRows()).toHaveLength(1);
  on.left("T1");
  says("T1", { ask: ["notifications"] });
  expect(released).toHaveLength(12);
  expect(auditRows()).toHaveLength(2);
});

test("an audit that cannot be written does not hold the page", async () => {
  await live();
  mkdirSync(policyAuditFilePath(), { recursive: true }); // a folder where the file belongs
  says("T1", { ask: ["notifications"] });
  expect(released).toEqual(["T1"]);
});

test("the owner's own browser is still asked about notifications", async () => {
  const id = await live({ control: "owner" });
  says("T1", { ask: ["notifications"] });
  expect(askOf(id)?.wants).toEqual(["notifications"]);
  expect(released).toEqual([]);
});

test("a remembered Allow holds in an agent's browser too", async () => {
  rememberPermission("work", SITE, ["notifications"], "allow");
  const id = await live();
  says("T1", { ask: ["notifications"] });
  expect(released).toEqual(["T1"]);
  expect(chrome).toContain(`notifications=granted ${SITE}`);
  expect(askOf(id)).toBeNull();
  expect(auditRows()).toEqual([]);
});

test("another tab's Allow once is not handed to this page: the owner is asked, as before", async () => {
  const id = await live({ control: "owner" });
  says("T1", { ask: ["geolocation"] });
  await answer(id, "once");
  updateSession(id, (s) => void (s.control = "agent"));
  says("T2", { ask: ["geolocation"] });
  expect(released).toEqual(["T1"]);
  expect(askOf(id)?.wants).toEqual(["geolocation"]);
});

test("a page that asks when the session is already gone is not refused and breaks nothing", async () => {
  const id = await live();
  removeSession(id);
  says("T1", { ask: ["notifications"] });
  expect(released).toEqual([]);
  expect(auditRows()).toEqual([]);
});

test("refusing notifications leaves an open camera question as it is", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  const before = askOf(id);
  says("T1", { ask: ["notifications"] });
  expect(released).toEqual(["T1"]);
  expect(askOf(id)).toEqual(before);
  expect(told).toEqual([id]);
});

test("an agent can never answer or change a permission", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  expect((await answer(id, "allow", askOf(id)!.id, true)).status).toBe(403);
  expect((await write("/api/browser/profiles/work/permissions", { origin: SITE, name: "camera", setting: "allow" }, true)).status).toBe(403);
  // Its own command line: launch flags and the debugging port are refused before agent-browser runs.
  const before = rig.fake.calls().length;
  for (const argv of [["--args", "--use-fake-ui-for-media-stream", "open", "https://a.example"], ["open", "https://a.example", "--init-script=/tmp/x.js"], ["batch", "get cdp-url"]]) {
    expect((await execVerb(id, argv, caller(), rig.deps)).code).toBe(1);
  }
  expect(rig.fake.calls()).toHaveLength(before);
  expect(chrome).toEqual(["listen"]);
  expect(sitePermissions("work")).toEqual([]);
  expect(askOf(id)).not.toBeNull();
});

test("while an agent's browser shows this dashboard nothing can be allowed from it, only blocked", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  const spy = session({ url: `localhost:${PORT}/` });
  const r = await answer(id, "allow");
  expect(r.status).toBe(409);
  expect(r.body.error).toContain(spy);
  expect((await write("/api/browser/profiles/work/permissions", { origin: SITE, name: "camera", setting: "allow" })).status).toBe(409);
  expect(chrome).toEqual(["listen"]);
  updateSession(spy, (s) => void (s.control = "owner"));
  expect((await answer(id, "allow")).status).toBe(200);
});

test("an agent's browser that moved to this dashboard by itself counts, though its session still names the old page", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  shown = ["meet.example.com", `127.0.0.1:${PORT}`];
  expect((await answer(id, "allow")).status).toBe(409);
  expect((await write("/api/browser/profiles/work/permissions", { origin: SITE, name: "camera", setting: "allow" })).status).toBe(409);
  expect(chrome).toEqual(["listen"]);
  // An agent's browser we cannot look into is not taken for harmless.
  shown = [];
  const dark = session({ lastAction: "open", acting: Date.now() });
  const saved = { ...unsureWait };
  Object.assign(unsureWait, { stepMs: 1, maxMs: 20 });
  const r = await answer(id, "allow");
  Object.assign(unsureWait, saved);
  expect(r.status).toBe(409);
  expect(r.body.error).toContain(dark);
  removeSession(dark);
  expect((await answer(id, "allow")).status).toBe(200);
});

test("camera and microphone are given together or not at all", async () => {
  const id = await live();
  says("T1", { ask: ["camera", "microphone"] });
  failSet = (n, s) => n === "microphone" && s === "granted";
  for (const a of ["once", "allow"]) {
    chrome = [];
    const r = await answer(id, a);
    expect(r.status).toBe(502);
    expect(r.body.error).toContain("nothing was changed");
    expect(chrome).toEqual([`camera=granted ${SITE}`, `camera=prompt ${SITE}`, `microphone=prompt ${SITE}`]);
  }
  expect(sitePermissions("work")).toEqual([]);
  expect(released).toEqual([]);
  expect(askOf(id)).not.toBeNull(); // the question stays, to try again
  // Not even taking it back works: the connection ends, and Chrome drops what it was given.
  failSet = (n, s) => n === "microphone" || s === "prompt";
  chrome = [];
  expect((await answer(id, "allow")).status).toBe(502);
  expect(chrome).toEqual([`camera=granted ${SITE}`, "close"]);
});

test("a page that moves on while the owner's answer is being set keeps nothing", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  failSet = () => (failSet = () => false, on.left("T1"), false);
  expect((await answer(id, "once")).status).toBe(409);
  expect(chrome).toEqual(["listen", `camera=granted ${SITE}`, `camera=prompt ${SITE}`]);
});

test("a held call goes on once its own document is answered: once is one tab's, allow is every tab's", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  says("T2", { ask: ["camera"] });
  await answer(id, "once");
  expect(released).toEqual(["T1"]);
  says("T1", { ask: ["camera"] }); // the same document may use it again
  expect(released).toEqual(["T1", "T1"]);
  on.left("T1");
  says("T1", { ask: ["camera"] }); // the next one may not
  expect(released).toEqual(["T1", "T1"]);
  await answer(id, "allow");
  expect(released).toEqual(["T1", "T1", "T2", "T1"]);
});

test("the audit says what the owner did: forgetting is neither allow nor deny", async () => {
  await live();
  for (const setting of ["allow", "block", null]) await write("/api/browser/profiles/work/permissions", { origin: SITE, name: "camera", setting });
  const rows = readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { rule: string; decision: string });
  expect(rows.filter((r) => r.rule === "browser:permission").map((r) => r.decision)).toEqual(["allow", "deny", "ask"]);
});

test("the audit line of an owner's answer keeps its note", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  await answer(id, "allow");
  says("T2", { ask: ["camera", "microphone"] }, "https://other.example/");
  await answer(id, "block");
  await write("/api/browser/profiles/work/permissions", { origin: SITE, name: "notifications", setting: null });
  expect(auditRows().map((r) => r.detail.command)).toEqual([
    `permission work ${id} allow:camera`,
    `permission work ${id} block:camera.microphone denied`,
    "permission work forget:notifications",
  ]);
});

test("the audit writes a site's full host with its port, without the scheme", async () => {
  const id = await live();
  says("T1", { ask: ["notifications"] }, "http://baru.localhost:5991/room");
  says("T2", { ask: ["notifications"] }, "https://www.example.com/");
  says("T3", { ask: ["camera"] }, "http://baru.localhost:5991/room");
  await answer(id, "block");
  await write("/api/browser/profiles/work/permissions", { origin: "http://baru.localhost:5991", name: "camera", setting: "allow" });
  expect(auditRows().map((r) => r.detail.target)).toEqual(["baru.localhost:5991", "www.example.com", "baru.localhost:5991", "baru.localhost:5991"]);
});

test("the file is guarded from agents, and the owner's route still saves it", async () => {
  await live();
  expect(isProtectionFile(permissionsFile(), undefined)).toBe(true);
  expect((await write("/api/browser/profiles/work/permissions", { origin: SITE, name: "camera", setting: "allow" })).status).toBe(200);
  expect(JSON.parse(readFileSync(permissionsFile(), "utf8"))).toEqual({ work: { [SITE]: { camera: "allow" } } });
});

test("bad and late answers are refused", async () => {
  const id = await live();
  says("T1", { ask: ["camera"] });
  const old = askOf(id)!.id;
  expect((await answer(id, "yes")).status).toBe(400);
  expect((await answer("b-none-9", "allow", old)).status).toBe(404);
  on.left("T1"); // the page moved on: its question goes with it
  expect(readSession(id)).toMatchObject({ ask: null, attention: null });
  says("T1", { ask: ["camera"] }, "https://other.example/");
  expect((await answer(id, "allow", old)).status).toBe(409);
  expect(askOf(id)?.origin).toBe("https://other.example");
});

test("the page's word is not trusted: the site comes from Chrome, unknown names and non-sites are dropped", async () => {
  const id = await live();
  says("T1", { ask: ["camera"], origin: "https://bank.example" }, "chrome://settings");
  says("T1", { ask: ["midi", "usb"] });
  on.message("T1", SITE, "not json", () => {});
  says("T1", { device: ["camera"], outcome: "NotAllowedError" }); // the site was never allowed
  expect(readSession(id)?.ask ?? null).toBeNull();
  expect(readSession(id)?.deviceNote ?? null).toBeNull();
});

test("an allowed site the computer refuses says so by name; the note goes when the device answers", async () => {
  rememberPermission("work", SITE, ["microphone"], "allow");
  const id = await live();
  says("T1", { device: ["microphone"], outcome: "waiting" });
  expect(readSession(id)?.deviceNote).toStartWith("macOS has not allowed Chrome to use the microphone on studio: System Settings › Privacy & Security › Microphone.");
  says("T1", { device: ["microphone"], outcome: "ok" });
  expect(readSession(id)?.deviceNote).toBeNull();
});

test("the owner's list: change and forget reach the open browser; a deleted profile forgets everything", async () => {
  await live();
  const path = "/api/browser/profiles/work/permissions";
  expect((await write(path, { origin: SITE, name: "camera", setting: "block" })).body.permissions).toEqual([{ origin: SITE, name: "camera", setting: "block" }]);
  expect((await write(path, { origin: SITE, name: "camera", setting: null })).body.permissions).toEqual([]);
  expect(chrome).toEqual(["listen", `camera=denied ${SITE}`, `camera=prompt ${SITE}`]);
  for (const bad of [{ origin: "meet.example.com", name: "camera", setting: "allow" }, { origin: SITE, name: "midi", setting: "allow" }, { origin: SITE, name: "camera", setting: "yes" }]) expect((await write(path, bad)).status).toBe(400);
  rememberPermission("work", SITE, ["camera"], "allow");
  const listed = await browserModule.read(undefined as never, new URL(`${BASE}${path}`));
  expect(await listed!.json()).toEqual({ permissions: [{ origin: SITE, name: "camera", setting: "allow" }] });
  forgetProfilePermissions("work");
  expect(sitePermissions("work")).toEqual([]);
});

test("a lost connection drops the question and a once; the owner's own browser is not marked as needing them", async () => {
  const id = await live({ control: "owner", startedBy: "owner", attached: null });
  says("T1", { ask: ["camera"] });
  expect(askOf(id)).not.toBeNull();
  expect(readSession(id)?.attention).toBeNull();
  expect(told).toEqual([]);
  failLink = true;
  on.error(new Error("gone"));
  expect(askOf(id)).toBeNull();
});

test("a watcher that was stopped stays stopped: a late list neither connects again nor clears the question another dashboard shows", async () => {
  const id = await live();
  watch.stop();
  const ask = { id: `${id}-p9`, origin: SITE, wants: ["camera" as const], at: 1, computer: "studio" };
  updateSession(id, (s) => void (s.ask = ask));
  chrome = [];
  watch.sync(readSessions());
  await Bun.sleep(20);
  expect(askOf(id)).toEqual(ask);
  expect(chrome).toEqual([]);
});

test("the launch flag loads the script under this install's own random name", () => {
  const [flag, file] = askScriptArgs();
  expect(flag).toBe("--init-script");
  expect(file).toEndWith("ask.script.js");
  expect(askBinding()).toMatch(/^_[a-z0-9]{16}$/);
  expect(askBinding()).toBe(askBinding());
});

test("texts", () => {
  expect(originOf("https://a.example:8443/x?y")).toBe("https://a.example:8443");
  expect(originOf("about:blank")).toBeNull();
  expect(askText("http://localhost:3000", ["clipboard-read"])).toBe("localhost:3000 wants to read the clipboard");
  expect(whoseText(["camera", "microphone"], "studio")).toBe("This is the camera and microphone of studio, the computer this browser runs on, not of the device you are looking from.");
  expect(deviceProblem(["camera"], "NotFoundError", "studio", "darwin")).toBe("The site is allowed, but Chrome finds no camera on studio.");
  expect(deviceProblem(["camera"], "NotAllowedError", "vps", "linux")).toBe("The site is allowed, but vps did not let Chrome use the camera.");
});
