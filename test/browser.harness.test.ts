import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectFrames, writeFakeAb, type FakeAb, type StreamMsg } from "./browser/fake.ab.helper";
import { start, type PageServer } from "./browser/page.server";

let site: PageServer;
let fake: FakeAb;
let root: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "browser-harness-"));
  site = await start();
  fake = writeFakeAb(join(root, "fake"));
});
afterAll(async () => {
  fake.stopAll();
  await site.stop();
  rmSync(root, { recursive: true, force: true });
});

const ab = (session: string, ...args: string[]) => fake.run(["--session", session, ...args]);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("page server", () => {
  test("login sets a cookie that /cookies echoes and /account accepts", async () => {
    const res = await fetch(`${site.url}/login?user=alice&pass=wonderland`, { redirect: "manual" });
    expect(res.status).toBe(303);
    const sid = res.headers.getSetCookie()[0]!.split(";")[0]!;
    expect(await (await fetch(`${site.url}/cookies`, { headers: { cookie: sid } })).json()).toEqual({ sid: sid.slice(4) });
    expect(await (await fetch(`${site.url}/account`, { headers: { cookie: sid } })).text()).toContain("Signed in as alice");
  });

  test("wrong password is 401 and anonymous /account is 401", async () => {
    expect((await fetch(`${site.url}/login?user=alice&pass=nope`)).status).toBe(401);
    expect((await fetch(`${site.url}/account`)).status).toBe(401);
  });

  test("POST login works, buttons count clicks, echo reports input, scroll page is long", async () => {
    const post = await fetch(`${site.url}/login`, { method: "POST", body: "user=bob&pass=builder", redirect: "manual" });
    expect(post.status).toBe(303);
    await fetch(`${site.url}/click/a`, { method: "POST" });
    await fetch(`${site.url}/click/a`, { method: "POST" });
    expect(site.clicks.a).toBe(2);
    const echo = await (await fetch(`${site.url}/echo?x=1`, { method: "POST", body: "hello" })).json();
    expect(echo).toMatchObject({ method: "POST", query: { x: "1" }, body: "hello" });
    expect((await (await fetch(`${site.url}/scroll`)).text()).match(/<p id="row-/g)?.length).toBe(200);
  });
});

describe("fake agent-browser", () => {
  test("--version and the argv log record every flag", async () => {
    expect((await fake.run(["--version"])).out).toBe("agent-browser 0.45.1\n");
    const profile = join(root, "p-flags");
    const r = await ab("flags", "--profile", profile, "--headed", "--executable-path", "/x/chrome", "--args", "--a=1\n--b=2", "open", `${site.url}/`);
    expect(r.code).toBe(0);
    expect(fake.session("flags")).toMatchObject({ profile, headed: true, executablePath: "/x/chrome", args: ["--a=1", "--b=2"] });
    await ab("flags", "close");
    expect(fake.calls().some((c) => c.argv.includes("--headed"))).toBe(true);
  });

  test("a login survives close and reopen of the same profile; a fresh profile is logged out", async () => {
    const profile = join(root, "p-login");
    await ab("l1", "--profile", profile, "open", `${site.url}/login?user=alice&pass=wonderland`);
    expect((await ab("l1", "snapshot")).out).toContain("Signed in as alice");
    expect((await ab("l1", "get", "url")).out.trim()).toBe(`${site.url}/account`);
    expect((await ab("l1", "close")).code).toBe(0);

    await ab("l2", "--profile", profile, "open", `${site.url}/cookies`);
    expect((await ab("l2", "get", "text", "body")).out).toContain("sid");
    await ab("l2", "close");

    await ab("l3", "--profile", join(root, "p-other"), "open", `${site.url}/account`);
    expect((await ab("l3", "snapshot")).out).toContain("Not signed in");
    await ab("l3", "close");
  });

  test("a live profile refuses a second session; session list shows live ids only", async () => {
    const profile = join(root, "p-lock");
    await ab("k1", "--profile", profile, "open", `${site.url}/`);
    const second = await ab("k2", "--profile", profile, "open", `${site.url}/`);
    expect(second.code).toBe(1);
    expect(second.err).toContain("ProcessSingleton");
    expect(second.err).toContain("k1");
    const list = JSON.parse((await ab("k1", "session", "list", "--json")).out);
    expect(list.data.sessions).toContain("k1");
    expect(list.data.sessions).not.toContain("k2");
    await ab("k1", "close");
    expect((await ab("k2", "--profile", profile, "open", `${site.url}/`)).code).toBe(0);
    await ab("k2", "close");
  });

  test("click and screenshot are recorded", async () => {
    await ab("c1", "open", `${site.url}/buttons`);
    await ab("c1", "click", "#a");
    expect(fake.clicks("c1")).toEqual(["#a"]);
    const shot = join(root, "shots", "c1.png");
    expect((await ab("c1", "screenshot", shot)).out.trim()).toBe(shot);
    expect(Buffer.from(await Bun.file(shot).arrayBuffer()).subarray(1, 4).toString()).toBe("PNG");
    await ab("c1", "close");
  });
});

describe("real-CLI shapes", () => {
  test("--config <path> is accepted anywhere and recorded in calls", async () => {
    expect((await fake.run(["--config", "/x/cfg.json", "--version"])).code).toBe(0);
    await ab("cfg", "open", `${site.url}/`, "--config", "/x/cfg.json");
    expect(fake.calls().filter((c) => c.argv.includes("--config")).length).toBe(2);
    await ab("cfg", "close");
  });

  test("url is not a verb, get url and get text need the right args, errors follow --json", async () => {
    await ab("r1", "open", `${site.url}/`);
    const bad = await ab("r1", "url");
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("Unknown command: url");
    expect((await ab("r1", "get", "url")).out.trim()).toBe(`${site.url}/`);
    const noSel = await ab("r1", "get", "text");
    expect(noSel.code).toBe(1);
    expect(noSel.err).toContain("requires a selector");
    const json = await ab("r1", "--json", "get", "text");
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out)).toEqual({ success: false, error: "get text requires a selector" });
    expect(JSON.parse((await ab("r1", "--json", "get", "text", "body")).out).data.text).toContain("Home");
    await ab("r1", "close");
  });

  test("stream is on at launch; status/disable/enable --json use the real shapes", async () => {
    await ab("r2", "open", `${site.url}/`);
    const on = JSON.parse((await ab("r2", "stream", "status", "--json")).out);
    expect(on).toEqual({ success: true, data: { enabled: true, port: expect.any(Number), connected: false, screencasting: false } });
    expect(JSON.parse((await ab("r2", "stream", "disable", "--json")).out)).toEqual({ success: true, data: { disabled: true } });
    expect(JSON.parse((await ab("r2", "stream", "status", "--json")).out).data.enabled).toBe(false);
    const again = JSON.parse((await ab("r2", "stream", "enable", "--json")).out);
    expect(again).toEqual({ success: true, data: { enabled: true, port: expect.any(Number) } });
    await ab("r2", "close");
  });

  test("daemon pid file in the fake home, .lock/.target left after close", async () => {
    await ab("r3", "open", `${site.url}/`);
    const pid = fake.session("r3")!.pid;
    expect(fake.homeFile("r3.pid")).toBe(String(pid));
    expect(fake.homeFile("r3.stream")).toBe(String(fake.session("r3")!.streamPort));
    await ab("r3", "close");
    expect(fake.homeFile("r3.pid")).toBeNull();
    expect(fake.homeFile("r3.stream")).toBeNull();
    expect(fake.homeFile("r3.lock")).not.toBeNull();
    expect(fake.homeFile("r3.target")).not.toBeNull();
  });
});

describe("stream", () => {
  test("status message then real JPEG frames; input, paste and wheel are recorded", async () => {
    await ab("s1", "open", `${site.url}/`);
    const port = await fake.streamPort("s1");
    expect(fake.session("s1")?.streamPort).toBe(port);

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const msgs: StreamMsg[] = [];
    ws.onmessage = (e) => msgs.push(JSON.parse(String(e.data)));
    await new Promise((r) => (ws.onopen = r));
    const mouse = { type: "input_mouse", eventType: "mousePressed", x: 10, y: 20, button: "left", clickCount: 1 };
    const wheel = { type: "input_mouse", eventType: "mouseWheel", x: 5, y: 5, deltaX: 0, deltaY: 700 };
    const ins = { type: "input_keyboard", eventType: "insertText", text: "ignored" };
    ws.send(JSON.stringify(mouse));
    ws.send(JSON.stringify(wheel));
    ws.send(JSON.stringify(ins));
    for (const ch of "hé世") ws.send(JSON.stringify({ type: "input_keyboard", eventType: "keyDown", key: ch, text: ch }));
    await Bun.sleep(400);
    ws.close();

    expect(msgs[0]).toMatchObject({ type: "status", viewportWidth: 1280 });
    const frames = msgs.filter((m) => m.type === "frame");
    expect(frames.length).toBeGreaterThanOrEqual(3);
    const jpeg = Buffer.from(frames[0]!.data!, "base64");
    expect([jpeg[0], jpeg[1]]).toEqual([0xff, 0xd8]);
    expect(fake.inputs("s1").slice(0, 3)).toEqual([mouse, wheel, ins]);
    expect(fake.typed("s1")).toBe("hé世");
    expect(fake.wheelY("s1")).toBe(700);
    await ab("s1", "close");
  });

  test("frameBytes pads frames and frameMs 0 sends only on demand", async () => {
    fake.setKnobs({ frameMs: 0, frameBytes: 20_000 });
    await ab("s2", "open", `${site.url}/`);
    const port = await fake.streamPort("s2");
    const first = (await collectFrames(`ws://127.0.0.1:${port}`, 1)).find((m) => m.type === "frame")!;
    expect(Buffer.from(first.data!, "base64").length).toBe(20_000);
    fake.setKnobs({});
    await ab("s2", "close");
  });

  test("a foreign Origin is refused by default and accepted with the knob off", async () => {
    await ab("o1", "open", `${site.url}/`);
    const port = await fake.streamPort("o1");
    const headers = { Origin: "http://evil.example" };
    await expect(collectFrames(`ws://127.0.0.1:${port}`, 1, { headers })).rejects.toThrow();
    expect((await collectFrames(`ws://127.0.0.1:${port}`, 1)).length).toBeGreaterThan(1);
    expect((await collectFrames(`ws://127.0.0.1:${port}`, 1, { headers: { Origin: `http://127.0.0.1:${port}` } })).length).toBeGreaterThan(1);
    fake.setKnobs({ refuseForeignOrigin: false });
    expect((await collectFrames(`ws://127.0.0.1:${port}`, 1, { headers })).length).toBeGreaterThan(1);
    expect(fake.origins("o1")).toContain("http://evil.example");
    fake.setKnobs({});
    await ab("o1", "close");
  });

  test("a stalled daemon neither reads nor sends, then catches up", async () => {
    await ab("w1", "open", `${site.url}/`);
    const port = await fake.streamPort("w1");
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const stamps: number[] = [];
    ws.onmessage = (e) => { if (JSON.parse(String(e.data)).type === "frame") stamps.push(Date.now()); };
    await new Promise((r) => (ws.onopen = r));
    await Bun.sleep(250);
    await fake.stall("w1", 700);
    await Bun.sleep(100);
    for (let i = 0; i < 5; i++) ws.send(JSON.stringify({ type: "input_mouse", eventType: "mouseMoved", x: i, y: i }));
    await Bun.sleep(1200);
    ws.close();
    const gap = Math.max(...stamps.slice(1).map((t, i) => t - stamps[i]!));
    expect(gap).toBeGreaterThanOrEqual(500);
    expect(fake.inputs("w1")).toHaveLength(5);
    await ab("w1", "close");
  });

  test("stream disable and close stop the server; pid is recorded and gone after close", async () => {
    await ab("d1", "open", `${site.url}/`);
    const port = await fake.streamPort("d1");
    const pid = fake.session("d1")!.pid;
    expect(alive(pid)).toBe(true);
    await ab("d1", "stream", "disable");
    expect(JSON.parse((await ab("d1", "stream", "status", "--json")).out).data).toMatchObject({ enabled: false, port: null });
    await expect(collectFrames(`ws://127.0.0.1:${port}`, 1)).rejects.toThrow();

    await ab("d1", "stream", "enable");
    await fake.streamPort("d1");
    expect((await ab("d1", "close")).code).toBe(0);
    for (let i = 0; i < 40 && alive(pid); i++) await Bun.sleep(25);
    expect(alive(pid)).toBe(false);
    expect(fake.session("d1")).toBeNull();
    expect((await ab("d1", "snapshot")).code).toBe(1);
  });

  test("crash on demand kills the daemon and session list drops it", async () => {
    await ab("x1", "open", `${site.url}/`);
    const pid = fake.session("x1")!.pid;
    await ab("x1", "crash");
    for (let i = 0; i < 40 && alive(pid); i++) await Bun.sleep(25);
    expect(alive(pid)).toBe(false);
    expect((await ab("x1", "session", "list")).out).not.toContain("x1");
  });
});
