import { afterEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { saveConfig } from "../src/config/config.store.ts";
import { b64, cleanups, client, fakeHost, ID, phone, start, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

describe("terminal frames on /api/managers/ws", () => {
  test("snapshot first, then frames; viewers share one host stream; a late viewer gets the scrollback so far", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const a = await client(port);
    a.send({ type: "tsub", id: ID, cols: 100, rows: 30 });
    await a.wait("pty");
    const term = a.frames.filter((f) => String(f.type).startsWith("pty"));
    expect(term).toEqual([
      { type: "pty.snapshot", managerId: ID, data: b64("hello "), cols: 80, rows: 24, keyboard: null },
      { type: "pty", managerId: ID, data: b64("world") },
    ]);
    const b = await client(port);
    b.send({ type: "tsub", id: ID });
    expect((await b.wait("pty.snapshot"))[0]).toEqual({ type: "pty.snapshot", managerId: ID, data: b64("hello world"), cols: 80, rows: 24, keyboard: null });
    host.st.term[0]!.push({ type: "pty", managerId: ID, data: b64("!") });
    expect((await a.wait("pty", 2))[1]!.data).toBe(b64("!"));
    expect((await b.wait("pty"))[0]!.data).toBe(b64("!"));
    expect(host.st.termSubs).toBe(1);
  });

  test("the last viewer leaving drops the host stream; a socket close counts as leaving", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const a = await client(port);
    const b = await client(port);
    a.send({ type: "tsub", id: ID });
    b.send({ type: "tsub", id: ID });
    await a.wait("pty");
    await b.wait("pty.snapshot");
    a.send({ type: "tunsub", id: ID });
    await Bun.sleep(80);
    expect(host.st.closes).toBe(0);
    b.ws.close();
    await until(() => host.st.closes === 1);
    expect(host.st.termSubs).toBe(1);
  });

  test("host restart → re-subscribes with backoff and viewers get a fresh snapshot", async () => {
    let host = fakeHost();
    cleanups.push(() => host.stop());
    const port = start({ hub: { resubscribeMs: 50 } });
    const c = await client(port);
    c.send({ type: "tsub", id: ID });
    await c.wait("pty.snapshot");
    host.stop();
    await Bun.sleep(150); // at least one failed reconnect while the host is down
    host = fakeHost();
    const snaps = await c.wait("pty.snapshot", 2);
    expect(snaps[1]).toMatchObject({ managerId: ID, data: b64("hello ") });
  });

  test("loopback input reaches the host as the socket's own loopback#<tag> (ready.you), never the client's by", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const c = await client(port);
    expect(c.you).toMatch(/^loopback#[0-9a-f]{8}$/);
    expect((await client(port)).you).not.toBe(c.you); // one identity per socket
    c.send({ type: "tkey", id: ID, take: true, by: "evil" });
    c.send({ type: "tin", id: ID, data: b64("ls\r"), by: "evil" });
    c.send({ type: "tresize", id: ID, cols: 120, rows: 40, by: "evil" });
    await until(() => host.st.calls.length === 3);
    expect(host.st.calls).toEqual([
      { verb: "term.keyboard", args: { managerId: ID, take: true, by: c.you } },
      { verb: "term.input", args: { managerId: ID, data: b64("ls\r"), by: c.you } },
      { verb: "term.resize", args: { managerId: ID, cols: 120, rows: 40, by: c.you } },
    ]);
    expect(c.frames.filter((f) => f.type === "terror")).toEqual([]);
  });

  test("a paired phone watches but may not type by default (403); terminalInput: paired lets it, as its device id", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start({ lan: true });
    const dev = await phone(port);
    const c = await client(port, { cookie: dev.cookie });
    c.send({ type: "tsub", id: ID });
    await c.wait("pty.snapshot");
    for (const f of [{ type: "tin", data: b64("x") }, { type: "tresize", cols: 90, rows: 20 }, { type: "tkey", take: true }]) c.send({ ...f, id: ID });
    const refused = await c.wait("terror", 3);
    expect(refused.map((f) => [f.id, f.status])).toEqual([[ID, 403], [ID, 403], [ID, 403]]);
    expect(String(refused[0]!.error)).toContain("terminalInput");
    expect(host.st.calls).toEqual([]);

    await saveConfig({ terminalInput: "paired" } as never);
    c.send({ type: "tin", id: ID, data: b64("x") });
    await until(() => host.st.calls.length === 1);
    expect(c.you).toMatch(new RegExp(`^${dev.id}#[0-9a-f]{8}$`));
    expect(host.st.calls[0]).toEqual({ verb: "term.input", args: { managerId: ID, data: b64("x"), by: c.you } });
  });

  test("two tabs of one paired device: B takes the keyboard, A loses it and is refused, closing B frees it", async () => {
    let host!: ReturnType<typeof fakeHost>;
    host = fakeHost({
      "term.input": (args) => {
        host.st.calls.push({ verb: "term.input", args });
        return { accepted: args.by === host.st.holder };
      },
    });
    cleanups.push(host.stop);
    await saveConfig({ terminalInput: "paired" } as never);
    const port = start({ lan: true });
    const dev = await phone(port);
    const a = await client(port, { cookie: dev.cookie });
    const b = await client(port, { cookie: dev.cookie });
    expect(a.you).not.toBe(b.you);
    expect(a.you.split("#")[0]).toBe(dev.id);
    expect(b.you.split("#")[0]).toBe(dev.id);
    for (const c of [a, b]) c.send({ type: "tsub", id: ID });
    await a.wait("pty.snapshot");
    await b.wait("pty.snapshot");

    a.send({ type: "tkey", id: ID, take: true });
    await a.wait("pty.keyboard");
    b.send({ type: "tkey", id: ID, take: true });
    await until(() => host.st.holder === b.you);
    expect((await a.wait("pty.keyboard", 2))[1]).toMatchObject({ holder: b.you });

    a.send({ type: "tin", id: ID, data: b64("x") });
    expect((await a.wait("terror"))[0]).toMatchObject({ id: ID, status: 409 });
    expect(host.st.calls.at(-1)).toMatchObject({ verb: "term.input", args: { by: a.you } });

    b.ws.close();
    await until(() => host.st.holder === null);
    expect(host.st.calls.at(-1)).toEqual({ verb: "term.keyboard", args: { managerId: ID, take: false, by: b.you } });
  });

  test("a read-only dashboard is view-only, even on loopback", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start({ readOnly: true });
    const c = await client(port, {}, null);
    c.send({ type: "tsub", id: ID });
    await c.wait("pty");
    c.send({ type: "tkey", id: ID, take: true });
    const [err] = await c.wait("terror");
    expect(err).toMatchObject({ id: ID, status: 403 });
    expect(String(err!.error)).toContain("read-only");
    expect(host.st.calls).toEqual([]);
  });

  test("terror: bad id and bad fields are 400, host errors keep their status, host down is 503", async () => {
    const port = start();
    const c = await client(port);
    c.send({ type: "tin", id: "../x", data: b64("x") });
    c.send({ type: "tresize", id: ID, cols: 0, rows: 10 });
    c.send({ type: "tkey", id: ID, take: "yes" });
    c.send({ type: "tin", id: ID, data: b64("x") }); // no host yet
    const errs = await c.wait("terror", 4);
    expect(errs.map((f) => f.status)).toEqual([400, 400, 400, 503]);

    const host = fakeHost({
      "term.input": () => {
        throw new CliError("keyboard held by phone-1", 1, "conflict");
      },
      "term.subscribe": () => {
        throw new CliError("no live terminal", 1, "conflict");
      },
    });
    cleanups.push(host.stop);
    c.send({ type: "tin", id: ID, data: b64("x") });
    await c.wait("terror", 5);
    c.send({ type: "tsub", id: ID });
    const more = (await c.wait("terror", 6)).slice(4);
    expect(more.map((f) => f.status)).toEqual([409, 409]);
    expect(more.map((f) => f.error)).toEqual(["keyboard held by phone-1", "no live terminal"]);
  });
});
