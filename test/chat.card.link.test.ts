import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { ChatsFail } from "../src/chats/chats.mtcute.ts";
import { ANA, APP, closeLinks, FakeTelegram, FakeVault, key, linkWith, msg, photo, reach, rpc, SESSION, sleep, until, user } from "./chat.card.fixture.ts";

// Linking, coming back, and closing: the state machine against a Telegram that is late, away, or says no.

afterEach(closeLinks);
const NEWEST = { limit: 50 };
const telegram = () => new FakeTelegram().chat(ANA, [msg(ANA, 1, "one"), msg(ANA, 2, "two")]);
const linked = () => new FakeVault(APP, SESSION);
const refusalOf = (p: Promise<unknown>) => p.then(() => null, (err) => (err instanceof ChatsFail ? err : Promise.reject(err)));

describe("signing in", () => {
  test("case 1: no registration stored: unlinked, and no client is made", async () => {
    const tg = telegram();
    const link = linkWith(tg, new FakeVault());
    expect(await link.look()).toEqual({ step: "unlinked", app: false, ended: false });
    expect(tg.made).toBe(0);
  });

  test("case 2: numbers given: stored, start, then scan, with a new address before the old one ends", async () => {
    const [tg, vault] = [telegram(), new FakeVault()];
    const link = linkWith(tg, vault);
    expect(await link.link(APP)).toEqual({ step: "start" });
    expect(vault.app).toEqual(APP);
    const first = await reach(link, "scan");
    expect(first.url).toStartWith("tg://login?token=");
    const second = await reach(link, "scan", (s) => s.url !== first.url);
    expect(second.until).toBeGreaterThan(first.until);
    expect(Date.now()).toBeLessThan(first.until + 20);
  });

  test("case 3: no numbers and none stored, or wrong ones: refused, nothing stored", async () => {
    const [tg, vault] = [telegram(), new FakeVault()];
    const link = linkWith(tg, vault);
    const wrong = [{}, { id: 5 }, { hash: APP.hash }, { ...APP, id: 0 }, { ...APP, id: -1 }, { ...APP, id: 1.5 }, { ...APP, id: "12345" }, { ...APP, hash: "abc" }, { ...APP, hash: "z".repeat(32) }];
    for (const body of wrong) expect((await refusalOf(link.link(body)))?.code).toBe("bad-request");
    expect([vault.app, tg.made]).toEqual([null, 0]);
  });

  test("case 4: Telegram does not know the numbers: they are forgotten, trouble app", async () => {
    const [tg, vault] = [telegram(), new FakeVault()];
    tg.next.qr = [rpc("API_ID_INVALID")];
    const link = linkWith(tg, vault);
    await link.link(APP);
    expect(await reach(link, "trouble")).toEqual({ step: "trouble", why: "app", until: null, linked: false });
    expect(vault.app).toBeNull();
    expect((await refusalOf(link.link({})))?.code).toBe("bad-request");
    await link.link(APP);
    await reach(link, "scan");
  });

  test("case 5: two-step password: hint, wrong, right, connecting, ready", async () => {
    const [tg, vault] = [telegram(), new FakeVault(APP)];
    tg.password = "right";
    const link = linkWith(tg, vault);
    expect(() => link.password("x")).toThrow(ChatsFail);
    await link.link({});
    await reach(link, "scan");
    tg.scan();
    expect(await reach(link, "password")).toEqual({ step: "password", hint: "the cat", wrong: false, busy: false });
    expect(() => link.password("")).toThrow(ChatsFail);
    expect(link.password("nope")).toMatchObject({ step: "password", busy: true });
    await reach(link, "password", (s) => s.wrong && !s.busy);
    tg.delay = 10;
    link.password("right");
    await reach(link, "connecting");
    const ready = await reach(link, "ready");
    expect([ready.me, ready.chats.length, ready.since]).toEqual([{ id: "111", name: "Budi" }, 1, null]);
    expect([vault.session, tg.made]).toEqual([SESSION, 1]); // the client that signed in goes on
  });

  test("case 6: unlink while scanning: stopped, the registration stays", async () => {
    const [tg, vault] = [telegram(), new FakeVault()];
    const link = linkWith(tg, vault);
    await link.link(APP);
    await reach(link, "scan");
    expect(await link.unlink(false)).toEqual({ step: "unlinked", app: true, ended: false });
    await until(() => tg.destroyed === 1);
    const asked = tg.count("qr");
    await sleep(60);
    expect([tg.count("qr"), vault.app]).toEqual([asked, APP]);
  });

  test("unlinked in the moment of the scan: signed out at Telegram again, no session kept", async () => {
    const [tg, vault] = [telegram(), new FakeVault(APP)];
    const link = linkWith(tg, vault);
    await link.link({});
    await reach(link, "scan");
    tg.delay = 15;
    tg.scan();
    await until(() => tg.count("export") === 1);
    await link.unlink(false);
    await until(() => tg.destroyed === 1);
    expect([tg.signedOut, vault.session]).toEqual([1, null]);
  });

  test("a sign-in nobody looks at is stopped", async () => {
    const tg = telegram();
    const link = linkWith(tg, new FakeVault(APP), { signIdleMs: 60 });
    await link.link({});
    await until(() => tg.destroyed === 1);
    expect(await link.look()).toMatchObject({ step: "unlinked", app: true });
  });

  test("no answer while signing in: trouble offline, not linked, and it comes back by itself", async () => {
    const tg = telegram();
    tg.down = true;
    const link = linkWith(tg, new FakeVault(APP), { answerMs: 30 });
    await link.link({});
    expect(await reach(link, "trouble")).toMatchObject({ why: "offline", linked: false });
    tg.down = false;
    await reach(link, "scan");
  });

  test("case 9: FLOOD_WAIT while signing in: wait, and nothing is asked before", async () => {
    const tg = telegram();
    tg.next.qr = [rpc("FLOOD_WAIT_%d", 0.2)];
    const link = linkWith(tg, new FakeVault(APP));
    await link.link({});
    const { until: end } = await reach(link, "trouble", (s) => s.why === "wait");
    await link.link({});
    const asked = tg.calls.length;
    await sleep(end! - Date.now() - 30);
    expect(tg.calls.length).toBe(asked);
    await reach(link, "scan");
  });
});

describe("case 6: unlink when linked", () => {
  test("signed out at Telegram, session removed, memory emptied", async () => {
    const [tg, vault] = [telegram(), linked()];
    const link = linkWith(tg, vault);
    await reach(link, "ready");
    expect(await link.unlink(false)).toEqual({ step: "unlinked", app: true, ended: false });
    expect([tg.signedOut, tg.destroyed, vault.session, vault.app]).toEqual([1, 1, null, APP]);
    expect((await refusalOf(link.page(String(ANA), NEWEST)))?.code).toBe("unlinked");
    expect(tg.made).toBe(1);
  });

  test("with ?app=1 the registration goes too", async () => {
    const [tg, vault] = [telegram(), linked()];
    const link = linkWith(tg, vault);
    await reach(link, "ready");
    expect(await link.unlink(true)).toEqual({ step: "unlinked", app: false, ended: false });
    expect(vault.app).toBeNull();
  });

  test("without a network the session is removed here all the same", async () => {
    const [tg, vault] = [telegram(), linked()];
    const link = linkWith(tg, vault, { answerMs: 30 });
    await reach(link, "ready");
    tg.down = true;
    expect(await link.unlink(false)).toMatchObject({ step: "unlinked" });
    expect(vault.session).toBeNull();
  });
});

describe("case 7: the session was ended from his phone", () => {
  test.each(["AUTH_KEY_UNREGISTERED", "SESSION_REVOKED", "SESSION_EXPIRED"])("%s while connected", async (code) => {
    const [tg, vault] = [telegram(), linked()];
    const link = linkWith(tg, vault);
    await reach(link, "ready");
    tg.next.history = [rpc(code)];
    expect((await refusalOf(link.page(String(ANA), NEWEST)))?.code).toBe("unlinked");
    expect(await link.look()).toEqual({ step: "unlinked", app: true, ended: true });
    await until(() => vault.session === null);
    expect(tg.destroyed).toBe(1);
  });

  test("while nobody looked: found out on the next connection; the library may tell it too", async () => {
    const [tg, vault] = [telegram(), linked()];
    tg.sessions.clear();
    const link = linkWith(tg, vault);
    expect((await reach(link, "unlinked")).ended).toBe(true);
    expect(vault.session).toBeNull();

    const [tg2, vault2] = [telegram(), linked()];
    const other = linkWith(tg2, vault2);
    await reach(other, "ready");
    tg2.fails(rpc("SESSION_REVOKED"));
    expect(await other.look()).toMatchObject({ step: "unlinked", ended: true });
  });
});

describe("case 8: no network", () => {
  test("with a list: ready with since; back by itself, and what was missed is there", async () => {
    const tg = telegram();
    const link = linkWith(tg, linked(), { answerMs: 30 });
    await reach(link, "ready");
    await link.page(String(ANA), NEWEST);
    tg.down = true;
    tg.line(false);
    const away = await link.look();
    expect(away).toMatchObject({ step: "ready", since: expect.any(Number) });
    expect((await link.page(String(ANA), NEWEST)).messages).toHaveLength(2); // from memory, at once
    await until(() => tg.made >= 3); // the library did not make it: started over, again and again
    expect(await link.look()).toMatchObject({ step: "ready", since: (away as { since: number }).since });
    tg.kept(ANA).messages.push(msg(ANA, 3, "missed"));
    tg.down = false;
    const back = await reach(link, "ready", (s) => s.since === null);
    expect(back.chats[0]!.last?.text).toBe("missed");
    expect((await link.page(String(ANA), NEWEST)).messages.at(-1)?.text).toBe("missed");
  });

  test("a short break the library mends itself: the same client, the list read again", async () => {
    const tg = telegram();
    const link = linkWith(tg, linked());
    await reach(link, "ready");
    tg.line(false);
    tg.kept(ANA).messages.push(msg(ANA, 3, "missed"));
    tg.line(true);
    const back = await reach(link, "ready", (s) => s.since === null);
    expect([back.chats[0]!.last?.text, tg.made]).toEqual(["missed", 1]);
  });

  test("without a list: trouble offline, linked; pauses grow up to the longest; back by itself", async () => {
    const tg = telegram();
    tg.down = true;
    const link = linkWith(tg, linked(), { answerMs: 5, retryMs: [20, 80] });
    expect(await reach(link, "trouble")).toEqual({ step: "trouble", why: "offline", until: null, linked: true });
    const at: number[] = [];
    for (let n = tg.made; at.length < 5; n++) {
      await until(() => tg.made > n);
      at.push(Date.now());
    }
    const gaps = at.slice(1).map((x, i) => x - at[i]!);
    expect(gaps[1]!).toBeGreaterThan(gaps[0]! * 1.2);
    expect(Math.max(...gaps)).toBeLessThan(80 * 2);
    tg.down = false;
    await reach(link, "ready");
  });

  test("a request that waits for the connection says offline", async () => {
    const tg = telegram();
    tg.down = true;
    const link = linkWith(tg, linked(), { answerMs: 20 });
    expect((await refusalOf(link.page(String(ANA), NEWEST)))?.code).toBe("offline");
  });
});

describe("case 9: Telegram asks to wait", () => {
  test("on connecting: wait with until, nothing is sent before, then ready", async () => {
    const tg = telegram();
    tg.next.start = [rpc("FLOOD_WAIT_%d", 0.2)];
    const link = linkWith(tg, linked());
    const s = await reach(link, "trouble");
    expect([s.why, s.linked, s.until! > Date.now()]).toEqual(["wait", true, true]);
    const [asked, made] = [tg.calls.length, tg.made];
    const no = await refusalOf(link.send(String(ANA), { text: "x", key: key(1) }));
    expect([no?.code, no?.until]).toEqual(["wait", s.until!]);
    await sleep(s.until! - Date.now() - 30);
    await link.look();
    expect([tg.calls.length, tg.made]).toEqual([asked, made]);
    await reach(link, "ready");
  });

  test("on a request: every other one is refused until then; slow mode is only that chat", async () => {
    const tg = telegram();
    const link = linkWith(tg, linked());
    await reach(link, "ready");
    tg.next.send = [rpc("SLOWMODE_WAIT_%d", 30)];
    expect((await refusalOf(link.send(String(ANA), { text: "x", key: key(1) })))?.code).toBe("wait");
    tg.next.history = [rpc("FLOOD_WAIT_%d", 0.15)];
    const no = await refusalOf(link.page(String(ANA), NEWEST));
    expect(no?.code).toBe("wait");
    const asked = tg.calls.length;
    expect((await refusalOf(link.read(String(ANA), 2)))).toBeNull(); // nothing new to tell Telegram
    expect((await refusalOf(link.page(String(ANA), NEWEST)))?.code).toBe("wait");
    expect(tg.calls.length).toBe(asked);
    await sleep(no!.until! - Date.now() + 5);
    expect((await link.page(String(ANA), NEWEST)).messages).toHaveLength(2);
  });
});

describe("case 10: the secret store", () => {
  test("can't be read: trouble vault, and it is asked again", async () => {
    const [tg, vault] = [telegram(), linked()];
    vault.broken.add("read");
    const link = linkWith(tg, vault);
    expect(await link.look()).toMatchObject({ step: "trouble", why: "vault" });
    vault.broken.clear();
    await reach(link, "ready");
  });

  test("can't save the numbers: trouble vault, no sign-in", async () => {
    const [tg, vault] = [telegram(), new FakeVault()];
    vault.broken.add("save");
    expect(await linkWith(tg, vault).link(APP)).toMatchObject({ step: "trouble", why: "vault", linked: false });
    expect(tg.made).toBe(0);
  });

  test("can't save the session: signed out at Telegram again, trouble vault", async () => {
    const [tg, vault] = [telegram(), new FakeVault(APP)];
    vault.broken.add("save");
    const link = linkWith(tg, vault);
    await link.link({});
    await reach(link, "scan");
    tg.scan();
    expect(await reach(link, "trouble")).toEqual({ step: "trouble", why: "vault", until: null, linked: false });
    expect([tg.signedOut, vault.session]).toEqual([1, null]);
    await until(() => tg.destroyed === 1);
  });
});

describe("only while somebody looks", () => {
  test("case 16: two looks at the same moment while disconnected are one connection", async () => {
    const tg = telegram();
    tg.delay = 20;
    const link = linkWith(tg, linked());
    await Promise.all([link.look(), link.look(), link.page(String(ANA), NEWEST), link.look()]);
    await reach(link, "ready");
    expect([tg.made, tg.count("start")]).toEqual([1, 1]);
  });

  test("closed after a while, the list stays; the next look answers at once and connects again", async () => {
    const tg = telegram();
    const link = linkWith(tg, linked(), { idleMs: 60 });
    await reach(link, "ready");
    await until(() => tg.destroyed === 1);
    const asked = tg.calls.length;
    await sleep(100);
    expect(tg.calls.length).toBe(asked); // no timer goes on
    tg.kept(ANA).messages.push(msg(ANA, 3, "meanwhile"));
    expect(await link.look()).toMatchObject({ step: "ready", since: expect.any(Number) });
    expect((await reach(link, "ready", (s) => s.since === null)).chats[0]!.last?.text).toBe("meanwhile");
    expect(tg.made).toBe(2);
  });

  test("case 6: closed, then a photo is asked for: it connects, and closes again by itself", async () => {
    const tg = telegram();
    tg.kept(ANA).messages.push(msg(ANA, 3, "", ANA, photo(3)));
    const link = linkWith(tg, linked(), { idleMs: 60 });
    await reach(link, "ready");
    await until(() => tg.destroyed === 1);
    expect((await link.photo(String(ANA), 3)).type).toBe("image/png");
    expect(tg.made).toBe(2);
    await until(() => tg.destroyed === 2, 500);
  });

  test("case 7: updates that make us ask do not keep the line, and nothing connects after it closed", async () => {
    const tg = telegram();
    const link = linkWith(tg, linked(), { idleMs: 400 });
    await reach(link, "ready");
    const looked = Date.now();
    tg.peers.push(user(777, "New"));
    tg.chat(777, []).arrives(msg(777, 10, "a"), 777); // not listed: asked for while the line is up
    await sleep(350);
    tg.deletes(ANA, [2]); // still waiting to be asked when the line closes
    await until(() => tg.destroyed === 1);
    expect(Date.now() - looked).toBeLessThan(600);
    await sleep(400);
    expect([tg.made, tg.count("dialogsOf")]).toEqual([1, 1]);
  });

  test("the list is read again every few minutes", async () => {
    const tg = telegram();
    const link = linkWith(tg, linked(), { refreshMs: 30 });
    await reach(link, "ready");
    await until(() => tg.count("dialogs") >= 3);
    expect(tg.made).toBe(1);
  });
});

test("no log line holds a name, a text, a password, an address or a secret", async () => {
  const log = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const [tg, vault] = [telegram(), new FakeVault(APP)];
    tg.password = "right";
    const link = linkWith(tg, vault, { answerMs: 40 });
    tg.next.qr = [new Error(`Ana said two to ${APP.hash}`)];
    await link.link({});
    await reach(link, "trouble", (s) => s.why === "failed");
    await link.link({});
    await reach(link, "scan");
    tg.scan();
    await reach(link, "password");
    tg.next.login = [new Error(`tg://login ${SESSION} right`)];
    link.password("right");
    await reach(link, "trouble");
    expect(log.mock.calls.length).toBeGreaterThan(1);
    expect(log.mock.calls.flat().join("\n")).not.toMatch(new RegExp(`Ana|two|right|tg://|${SESSION}|${APP.hash}|${APP.id}`));
  } finally {
    log.mockRestore();
  }
});
