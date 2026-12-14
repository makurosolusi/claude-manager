import { afterEach, beforeEach, expect, test } from "bun:test";
import { runTelegramLink, runTelegramUnlink, type TelegramLinkDeps } from "../src/nodes/nodes.telegram.command.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { fakeError, startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { writeRole } from "./nodes.test.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let fake: FakeTelegram;
let stored: string[];
let printed: string[];
let removed: boolean;

beforeEach(() => {
  fake = startFakeTelegram();
  stored = [];
  printed = [];
  removed = true;
  writeRole("box");
});
afterEach(async () => {
  delete process.env.CLAUDECODE;
  await fake.stop();
});

const linkJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ v: 1, token: fake.token, chatId: 4242, ownerUserId: 77, botId: fake.bot.id, botUsername: fake.bot.username, laptop: "lap", linkedAt: 5, ...over });
const deps = (input: string, url = fake.url): TelegramLinkDeps => ({
  read: async () => input,
  store: async (v) => void stored.push(v),
  remove: async () => removed,
  apiFor: (t) => createTgApi(t, url),
  print: (l) => void printed.push(l),
});
const failure = async (p: Promise<number>) => String(((await p.catch((e: Error) => e)) as Error).message);

test("link: stores the stdin link after getMe and prints only {stored, reachable}", async () => {
  expect(await runTelegramLink([], deps(linkJson()))).toBe(0);
  expect(JSON.parse(stored[0]!)).toMatchObject({ token: fake.token, chatId: 4242, botId: fake.bot.id });
  expect(printed).toEqual(['{"stored":true,"reachable":true}']);
  expect(printed.join("")).not.toContain(fake.token);
  expect(fake.calls.map((c) => c.method)).toEqual(["getMe"]);
});

test("link: Telegram unreachable still stores, with reachable false", async () => {
  await fake.stop();
  expect(await runTelegramLink([], deps(linkJson(), "http://127.0.0.1:9"))).toBe(0);
  expect(printed).toEqual(['{"stored":true,"reachable":false}']);
});

test("link: a refused token, another bot's id or bad stdin stores nothing and never echoes the token", async () => {
  fake.revoke();
  const refused = await failure(runTelegramLink([], deps(linkJson())));
  expect(refused).toContain("refused the token (401)");
  const notJson = await failure(runTelegramLink([], deps(`{"token":"${fake.token}"`)));
  expect(notJson).toContain("not JSON");
  const mismatch = await failure(runTelegramLink([], deps(linkJson({ botId: 99 }))));
  expect(mismatch).toContain("does not belong");
  for (const m of [refused, notJson, mismatch]) expect(m).not.toContain(fake.token);
  expect(stored).toEqual([]);
  expect(printed).toEqual([]);
});

test("link: a 429, a 5xx or a non-JSON reply from getMe is 'try again', not 'refused', and stores nothing", async () => {
  fake.script("getMe", fakeError.tooMany(3), fakeError.server(), { result: "not a bot" });
  for (const code of ["429", "502"]) {
    const msg = await failure(runTelegramLink([], deps(linkJson())));
    expect(msg).toContain(`did not answer properly (${code})`);
    expect(msg).toContain("try again");
    expect(msg).not.toContain("refused");
  }
  expect(await failure(runTelegramLink([], deps(linkJson())))).toContain("another bot");
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("<html>bad gateway</html>", { status: 502 }) });
  try {
    const msg = await failure(runTelegramLink([], deps(linkJson(), `http://127.0.0.1:${proxy.port}`)));
    expect(msg).toContain("try again");
    expect(msg).not.toContain(fake.token);
  } finally {
    await proxy.stop();
  }
  expect(stored).toEqual([]);
});

test("link: a vault failure is reported with the token replaced", async () => {
  const d = deps(linkJson());
  d.store = async () => { throw new Error(`keychain refused ${fake.token}`); };
  const msg = await failure(runTelegramLink([], d));
  expect(msg).toContain("could not store");
  expect(msg).toContain("[token]");
  expect(msg).not.toContain(fake.token);
});

test("an agent is refused and argv is refused, for both verbs", async () => {
  expect(await failure(runTelegramLink([fake.token], deps(linkJson())))).toContain("takes no arguments");
  expect(await failure(runTelegramUnlink(["x"], deps("")))).toContain("takes no arguments");
  process.env.CLAUDECODE = "1";
  expect(await failure(runTelegramLink([], deps(linkJson())))).toContain("owner-only");
  expect(await failure(runTelegramUnlink([], deps("")))).toContain("owner-only");
  expect(stored).toEqual([]);
  expect(fake.calls).toHaveLength(0);
});

test("unlink: removes the link and says whether there was one", async () => {
  expect(await runTelegramUnlink([], deps(""))).toBe(0);
  removed = false;
  expect(await runTelegramUnlink([], deps(""))).toBe(0);
  expect(printed).toEqual(['{"removed":true}', '{"removed":false}']);
});
