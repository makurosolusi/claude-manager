import { afterEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

// T-442: the dashboard asks again under the same uuid when a send got no answer; the host must not run a second turn.
describe("a resend under the same uuid", () => {
  test("joins the slow first send: one turn, both calls resolve", async () => {
    const s = setup({ restoreDelayMs: 150 });
    const m = await s.reg.start({ cwd: projectIn(home.home) });
    await s.reg.stop(m.id);
    const first = s.reg.send(m.id, "hi", "u-slow"); // restores (slow) and resumes under the lock
    const again = s.reg.send(m.id, "hi", "u-slow"); // the client's second ask while the first still runs
    await Promise.all([first, again]);
    await s.turnEnd("u-slow");
    await Bun.sleep(300);
    expect(s.evs().filter((e) => e.type === "turn_end" && e.userMessageUuid === "u-slow")).toHaveLength(1);
    expect(s.children).toHaveLength(2); // the start's child and the one send resumed; a second send spawned nothing
  }, 15_000);

  test("after the first finished it is answered without a second turn; a new uuid is a new turn", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home) });
    await s.reg.send(m.id, "one", "u-1");
    await s.turnEnd("u-1");
    await s.reg.send(m.id, "one", "u-1"); // resend of a message that landed
    await s.reg.send(m.id, "two", "u-2");
    await s.turnEnd("u-2");
    await Bun.sleep(200);
    const ends = s.evs().filter((e) => e.type === "turn_end").map((e) => e.userMessageUuid);
    expect(ends.filter((u) => u === "u-1")).toHaveLength(1);
    expect(ends).toContain("u-2");
  }, 15_000);

  test("a refused send is not remembered: the same uuid may try again", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home) });
    const err = await s.reg.send(m.id, "x".repeat(40 * 1024 * 1024), "u-big").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    await s.reg.send(m.id, "small", "u-big");
    await s.turnEnd("u-big");
  }, 15_000);

  test("a forgotten manager is still a 404 for a uuid the host knows", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home) });
    await s.reg.send(m.id, "hi", "u-f");
    await s.reg.forget(m.id);
    const err = await s.reg.send(m.id, "hi", "u-f").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
  }, 15_000);
});
