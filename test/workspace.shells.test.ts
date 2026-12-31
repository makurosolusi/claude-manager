import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import type { TermWs } from "../src/server/managers.term.ts";
import type { ServerFrame } from "../src/server/managers.types.ts";
import { createShellFrames, makeShellsModule } from "../src/server/workspace.shells.api.ts";
import { foregroundOf } from "../src/server/workspace.shells.busy.ts";
import { createShellRegistry, type ShellEvent } from "../src/server/workspace.shells.ts";
import { BASE, makeProject, PORT, RO, RW, TOKEN, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
let shellEnv: string | undefined;
beforeAll(() => {
  shellEnv = process.env.SHELL;
  process.env.SHELL = "/bin/sh";
});
afterAll(() => {
  if (shellEnv === undefined) delete process.env.SHELL;
  else process.env.SHELL = shellEnv;
});

const b64 = (s: string) => Buffer.from(s).toString("base64");
const text = (evs: ShellEvent[]) => evs.map((e) => (e.type === "sh.data" || e.type === "sh.snapshot" ? Buffer.from(e.data, "base64").toString() : "")).join("");
async function until(ok: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}
const getHeaders = { "x-cm-token": TOKEN, "sec-fetch-site": "same-origin" };
const list = (mod: ReturnType<typeof makeShellsModule>, db: never, cwd: string, session = RW) => {
  const url = new URL(`${BASE}/api/workspace/shells?root=${encodeURIComponent(cwd)}`);
  return Promise.resolve(mod.read(db, url, new Request(url, { headers: getHeaders }), session, PORT)) as Promise<Response>;
};

describe("shell registry on a real PTY", () => {
  test("echo, resize, exit code, resubscribe snapshot", async () => {
    const { cwd } = makeProject(ctx.home);
    const root = realpathSync(cwd);
    const reg = createShellRegistry();
    const info = reg.start(root);
    const got: ShellEvent[] = [];
    reg.subscribe(info.id, (e) => got.push(e));
    reg.write(info.id, Buffer.from("echo hi-$((1+2))\n"));
    await until(() => text(got).includes("hi-3"), "echo output");
    reg.resize(info.id, 120, 40);
    reg.write(info.id, Buffer.from("stty size\n"));
    await until(() => text(got).includes("40 120"), "resized stty size");

    const again: ShellEvent[] = [];
    const off = reg.subscribe(info.id, (e) => again.push(e))!;
    expect(again[0]).toMatchObject({ type: "sh.snapshot", cols: 120, rows: 40 });
    expect(text(again)).toContain("hi-3");
    off();

    reg.write(info.id, Buffer.from("exit 3\n"));
    await until(() => got.some((e) => e.type === "sh.exit"), "exit");
    expect(got.find((e) => e.type === "sh.exit")).toMatchObject({ code: 3 });
    expect(reg.list(root)[0]).toMatchObject({ state: "exited", exit: { code: 3 } });
    await reg.close(info.id);
    expect(reg.list(root)).toEqual([]);
  });

  test("a task tab runs its command, reports the port hint and ends", async () => {
    const { cwd } = makeProject(ctx.home);
    const root = realpathSync(cwd);
    const reg = createShellRegistry();
    const info = reg.start(root, { command: "echo '  Local:   http://localhost:5173/'; exit 2", title: "dev" });
    const got: ShellEvent[] = [];
    reg.subscribe(info.id, (e) => got.push(e));
    await until(() => got.some((e) => e.type === "sh.exit"), "task exit");
    expect(got.find((e) => e.type === "sh.hint")).toMatchObject({ hint: { kind: "port", port: 5173 } });
    expect(reg.list(root)[0]).toMatchObject({ title: "dev", command: expect.stringContaining("echo"), ports: [5173], exit: { code: 2 } });
    await reg.stopAll();
  });
});

describe("REST", () => {
  test("POST starts, GET lists, DELETE ends within 2 s", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const reg = createShellRegistry();
    const mod = makeShellsModule(reg);
    const q = `?root=${encodeURIComponent(cwd)}`;
    const created = await write(mod, db, "POST", `/api/workspace/shells${q}`, { title: "t" });
    expect(created.status).toBe(201);
    const info = (await created.json()) as { id: string; state: string };
    expect(info).toMatchObject({ state: "running", title: "t" });
    expect(((await (await list(mod, db as never, cwd)).json()) as { items: unknown[] }).items).toHaveLength(1);

    const t0 = Date.now();
    expect((await write(mod, db, "DELETE", `/api/workspace/shells${q}&id=${info.id}`)).status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(((await (await list(mod, db as never, cwd)).json()) as { items: unknown[] }).items).toEqual([]);
    expect((await write(mod, db, "DELETE", `/api/workspace/shells${q}&id=${info.id}`)).status).toBe(404);
    expect((await write(mod, db, "POST", `/api/workspace/shells${q}`, { cols: 9999 })).status).toBe(400);
  });

  test("closing a terminal with a running command is refused with its name until `end=1`; back at its prompt it closes at once", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const reg = createShellRegistry();
    const mod = makeShellsModule(reg);
    const at = (id: string, more = "") => `/api/workspace/shells?root=${encodeURIComponent(cwd)}&id=${id}${more}`;
    const info = reg.start(realpathSync(cwd));
    const got: ShellEvent[] = [];
    reg.subscribe(info.id, (e) => got.push(e));
    reg.write(info.id, Buffer.from("echo re''ady; sleep 300\n"));
    await until(() => text(got).includes("ready"), "the command to start");
    await Bun.sleep(200); // `sleep` follows the echo

    const refused = await write(mod, db, "DELETE", at(info.id));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "running", command: "sleep 300" });
    expect(reg.has(info.id)).toBe(true);

    reg.write(info.id, Buffer.from("\x03")); // ctrl-c: idle again
    await Bun.sleep(300);
    expect((await write(mod, db, "DELETE", at(info.id))).status).toBe(200);

    const task = reg.start(realpathSync(cwd), { command: "sleep 300" });
    expect(await (await write(mod, db, "DELETE", at(task.id))).json()).toMatchObject({ code: "running", command: "sleep 300" });
    expect((await write(mod, db, "DELETE", at(task.id, "&end=1"))).status).toBe(200);
    expect(reg.has(task.id)).toBe(false);
  });

  test("the foreground job is read from the shell's own row; a listing without the shell says nothing runs", () => {
    const rows = "  10  10  30 -zsh\n  20  30  30 node helper.js\n  30  30  30 npm run dev\n  40  40  40 other\n";
    expect(foregroundOf(rows, 10)).toBe("npm run dev");
    expect(foregroundOf("  10  10  10 -zsh\n  30  30  10 sleep 9\n", 10)).toBeNull(); // the prompt has the terminal
    expect(foregroundOf(rows, 99)).toBeNull();
  });

  test("a read-only dashboard gets 403 on every verb", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mod = makeShellsModule(createShellRegistry());
    const q = `?root=${encodeURIComponent(cwd)}`;
    expect((await list(mod, db as never, cwd, RO)).status).toBe(403);
    expect((await write(mod, db, "POST", `/api/workspace/shells${q}`, {}, { session: RO })).status).toBe(403);
    expect((await write(mod, db, "DELETE", `/api/workspace/shells${q}&id=sh-x`, undefined, { session: RO })).status).toBe(403);
  });
});

describe("frames", () => {
  function setup(by: string, readOnly = false) {
    const sent: ServerFrame[] = [];
    const reg = createShellRegistry();
    const ws = { data: { by, hello: true } } as unknown as TermWs;
    const frames = createShellFrames({ send: (_w, f) => void sent.push(f), readOnly, sockets: [ws], registry: reg, resolveRoot: () => realpathSync(ctx.home) });
    return { sent, reg, ws, frames };
  }

  test("shsub gets the snapshot, shin and shresize reach the shell, unsub stops the data", async () => {
    const { sent, reg, ws, frames } = setup("loopback");
    const { id } = reg.start(realpathSync(ctx.home));
    frames.handle(ws, { type: "shsub", id });
    expect(sent.at(-1)).toMatchObject({ type: "sherror", status: 403 }); // no fsub of its project yet
    frames.handle(ws, { type: "fsub", root: "p" });
    sent.length = 0;
    frames.handle(ws, { type: "shsub", id });
    expect(sent.slice(0, 2)).toMatchObject([{ type: "sh.size", id, holder: null }, { type: "sh.snapshot", id }]);
    frames.handle(ws, { type: "shsub", id }); // a repeat resends a fresh snapshot, without doubling the data
    expect(sent.filter((f) => f.type === "sh.snapshot")).toHaveLength(2);
    frames.handle(ws, { type: "shresize", id, cols: 90, rows: 20 });
    frames.handle(ws, { type: "shin", id, data: b64("stty size\n") });
    await until(() => sent.some((f) => f.type === "sh.data" && Buffer.from(f.data, "base64").toString().includes("20 90")), "stty size");
    frames.handle(ws, { type: "shunsub", id });
    const n = sent.length;
    reg.write(id, Buffer.from("echo later\n"));
    await Bun.sleep(200);
    expect(sent.length).toBe(n);
    await reg.stopAll();
  });

  test("size holder: claim, ignore, release on unsubscribe, socket close and shell close", async () => {
    const sent: [string, ServerFrame][] = [];
    const reg = createShellRegistry();
    const sock = () => ({ data: { by: "loopback", hello: true } }) as unknown as TermWs;
    const a = sock();
    const b = sock();
    const frames = createShellFrames({ send: (w, f) => void (f.type !== "sh.data" && f.type !== "sh.list" && f.type !== "sh.hint" && sent.push([w === a ? "a" : "b", f])), readOnly: false, sockets: [a, b], registry: reg, resolveRoot: () => realpathSync(ctx.home) });
    const { id } = reg.start(realpathSync(ctx.home));
    const take = () => sent.splice(0).map(([w, f]) => (f.type === "sh.size" ? `${w} ${f.cols}x${f.rows} ${f.holder}` : `${w} ${f.type}`));
    for (const ws of [a, b]) frames.handle(ws, { type: "fsub", root: "p" });
    for (const ws of [a, b]) frames.handle(ws, { type: "shsub", id });
    expect(take()).toEqual(["a 100x30 null", "a sh.snapshot", "b 100x30 null", "b sh.snapshot"]);

    frames.handle(a, { type: "shresize", id, cols: 100, rows: 30 }); // nobody holds: taken, even at the same size
    expect(take()).toEqual(["a 100x30 you", "b 100x30 other"]);
    frames.handle(b, { type: "shresize", id, cols: 80, rows: 20 });
    expect(take()).toEqual([]); // ignored, no sherror
    expect(reg.size(id)).toEqual({ cols: 100, rows: 30 });
    frames.handle(b, { type: "shresize", id, cols: 80, rows: 20, claim: true });
    expect(take()).toEqual(["a 80x20 other", "b 80x20 you"]);
    expect(reg.snapshot(id)).toMatchObject({ cols: 80, rows: 20 });

    frames.handle(a, { type: "shsub", id }); // a repeat: size first, one snapshot
    expect(take()).toEqual(["a 80x20 other", "a sh.snapshot"]);
    frames.leaveAll(b);
    expect(take()).toEqual(["a 80x20 null"]);
    expect(reg.size(id)).toEqual({ cols: 80, rows: 20 });

    frames.handle(b, { type: "fsub", root: "p" });
    frames.handle(b, { type: "shsub", id });
    frames.handle(a, { type: "shresize", id, cols: 90, rows: 25 });
    take();
    frames.handle(a, { type: "shunsub", id });
    expect(take()).toEqual(["b 90x25 null"]);
    frames.handle(a, { type: "shsub", id });
    frames.handle(b, { type: "shresize", id, cols: 70, rows: 25 });
    take();
    await reg.close(id);
    expect(take().filter((x) => x.includes("x"))).toEqual(["a 70x25 null", "b 70x25 null"]);
    frames.stop();
  });

  test("refusals: unknown shell 404, bad size 400, remote 403, read-only 403", () => {
    const a = setup("loopback");
    a.frames.handle(a.ws, { type: "shsub", id: "sh-none" });
    a.frames.handle(a.ws, { type: "shresize", id: "sh-none", cols: 501, rows: 10 });
    expect(a.sent).toEqual([
      { type: "sherror", id: "sh-none", error: expect.any(String), status: 404 },
      { type: "sherror", id: "sh-none", error: expect.any(String), status: 400 },
    ] as never);
    const remote = setup("dev-1");
    remote.frames.handle(remote.ws, { type: "shsub", id: "sh-1" });
    const ro = setup("loopback", true);
    ro.frames.handle(ro.ws, { type: "fsub", root: "/x" });
    expect([remote.sent[0], ro.sent[0]]).toMatchObject([{ type: "sherror", status: 403 }, { type: "sherror", id: "/x", status: 403 }]);
  });

  test("sh.list (the full list, root named as the client's fsub id) reaches fsub'd sockets only", () => {
    const { sent, reg, ws, frames } = setup("loopback");
    const home = realpathSync(ctx.home);
    reg.start(home, { command: "true" });
    expect(sent).toEqual([]); // not subscribed yet
    frames.handle(ws, { type: "fsub", root: "proj-id" });
    expect(sent).toEqual([]);
    reg.start(home, { command: "true" });
    expect(sent[0]).toMatchObject({ type: "sh.list", root: "proj-id", items: [{ root: "proj-id" }, { root: "proj-id" }] });
    void reg.stopAll();
  });
});
