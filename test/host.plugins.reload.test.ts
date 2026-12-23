import { afterEach, expect, test } from "bun:test";
import { chat as chatIn, dbs, type Opts } from "./host.condense.fixture.ts";
import { regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Plugins changed: an open chat takes them by itself, in a turn of its own (host.condense.ts), and nothing running is touched.

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});
const home = useTempHome();
const chat = (o: Omit<Opts, "home"> = {}) => chatIn({ home: home.home, ...o });
const reloads = (s: Awaited<ReturnType<typeof chat>>) => s.lines().filter((l) => l === "/reload-plugins").length;

test("an idle chat is told to reload, once, and nobody notices", async () => {
  const s = await chat();
  await s.say("hello");
  const before = s.rec().lastEventAt;

  expect(await s.reg.reloadPlugins()).toEqual({ sent: 1, later: 0 });
  await s.until(() => (reloads(s) && s.reg.quietChild(s.id) ? true : undefined), "the reload");
  await s.later(1);

  expect(reloads(s)).toBe(1);
  expect(s.rec().lastEventAt).toBe(before);
  expect(s.evs().some((e) => (e.type === "user" && e.text === "/reload-plugins") || (e.type === "message" && e.text.startsWith("Reloaded")))).toBe(false);
  expect(s.evs().some((e) => e.type === "system" && e.kind === "compact-failed")).toBe(false);
}, 15_000);

test("a busy chat is left alone and reloads once its turn is over", async () => {
  const s = await chat();
  await s.reg.send(s.id, "HOLD on", "u-hold", "owner");
  await s.until(() => (s.lines().length ? true : undefined), "his turn");

  expect(await s.reg.reloadPlugins()).toEqual({ sent: 0, later: 1 });
  await s.later(1);
  expect(reloads(s)).toBe(0);

  s.open();
  await s.turnEnd("u-hold");
  await s.rest();
  await s.later(1);
  await s.until(() => (reloads(s) ? true : undefined), "the reload");
  expect(s.lines()).toEqual(["HOLD on", "/reload-plugins"]);
}, 15_000);
