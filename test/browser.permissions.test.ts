import { afterEach, beforeEach, expect, test } from "bun:test";
import { askBinding, askScriptArgs } from "../src/browser/browser.ask.script.ts";
import { forgetProfilePermissions, rememberPermission, sitePermissions } from "../src/browser/browser.permissions.ts";
import { askText, deviceProblem, originOf, whoseText } from "../src/browser/browser.permissions.text.ts";
import { claimSession, readSession, readSessions, removeSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { execVerb } from "../src/browser/browser.session.ts";
import { markActor } from "../src/server/access.guard.ts";
import { browserModule, sessionView } from "../src/server/browser.api.ts";
import { permissionTarget } from "../src/server/browser.permissions.api.ts";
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

beforeEach(() => {
  rig = makeRig();
  [chrome, told, failLink] = [[], [], false];
  watch = createPermissionWatch({
    run: () => rig.deps.run, cdpUrlOf: async () => "ws://127.0.0.1:1/x", computer: "studio", platform: "darwin",
    link: async (_id, _url, _binding, events) => {
      if (failLink) throw new Error("no connection");
      on = events;
      return { set: async (o, n, s) => void chrome.push(`${n}=${s} ${o}`), listen: () => void chrome.push("listen"), close: () => void chrome.push("close") };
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
const says = (page: string, m: object, url = `${SITE}/room?x=1`) => on.message(page, url, JSON.stringify(m));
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
  says("T1", { ask: ["geolocation"] });
  expect((await answer(id, "block")).status).toBe(200);
  expect(chrome.at(-1)).toBe(`geolocation=denied ${SITE}`);
  rememberPermission("work", "https://a.example", "camera", "allow");
  rememberPermission("other", "https://b.example", "camera", "allow");
  removeSession(id);
  await live();
  expect(chrome).toEqual(["close", "camera=granted https://a.example", `geolocation=denied ${SITE}`, "listen"]);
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
  on.message("T1", SITE, "not json");
  says("T1", { device: ["camera"], outcome: "NotAllowedError" }); // the site was never allowed
  expect(readSession(id)?.ask ?? null).toBeNull();
  expect(readSession(id)?.deviceNote ?? null).toBeNull();
});

test("an allowed site the computer refuses says so by name; the note goes when the device answers", async () => {
  rememberPermission("work", SITE, "microphone", "allow");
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
  rememberPermission("work", SITE, "camera", "allow");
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
