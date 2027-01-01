import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hostStatePath } from "../src/host/host.paths.ts";
import { ASK_MS, type Ask, type Probe, SPEAKS } from "../src/desktop/desktop.types.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { realBrokerDeps } from "../src/server/desktop.deps.ts";
import { A, act, B, click, makeRig, probeOf, type Rig, see, target, wait, why as ended } from "./desktop.rig.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// `desktop yes`: a manager chat answers a question that only closes something. The numbers are the cases of the brief (task #724).

useTempHome();
const WHY = "the owner asked to close all windows";
const shell = (over: Partial<Probe> = {}) => probeOf("shell", { app: "Terminal", bundleId: "com.apple.Terminal", title: "secret title", target: target("shell", { role: "AXTextArea" }), ...over });
/** Presses keys; the helper reads which menu command cmd+q and cmd+w press. */
const press = async (r: Rig, keys: string, agent = A) => {
  const p = r.rig.probe as Probe;
  r.rig.probe = { ...p, effect: keys === "cmd+q" ? `Quit ${p.app}` : keys === "cmd+w" ? "Close Window" : null };
  return act(r, { verb: "key", snap: await see(r, agent), keys }, agent);
};
/** Answers the open question, or the one with this id. */
const yes = (r: Rig, agent = A, ask = r.broker.view().ask?.id ?? "gone") => r.broker.agent({ agent, do: "yes", ask, why: WHY });
async function asked(keys = "cmd+q", probe = shell()) {
  const r = makeRig();
  r.rig.probe = probe;
  const got = await press(r, keys);
  if (got.ok || !("held" in got)) throw new Error(`not asked: ${JSON.stringify(got)}`);
  return { r, held: got.held };
}
/** Refused with these words: nothing answered, nothing written down, the question stays. */
async function stays(r: Rig, says: string, agent = A, id?: string): Promise<string> {
  const before: Ask | null = r.broker.view().ask;
  expect(before).not.toBeNull();
  const got = await yes(r, agent, id);
  expect(got).toMatchObject({ ok: false, refused: "denied" });
  const { message } = got as { message: string };
  expect(message).toContain(says);
  expect(r.broker.view().ask).toEqual(before);
  expect(r.rig.manager.decisions).toEqual([]);
  return message;
}

describe("desktop yes", () => {
  test("1: cmd+q in Terminal is answered, the card closes, and the same step goes once", async () => {
    const { r, held } = await asked();
    expect(held).toMatchObject({ closes: "program", risk: "protected-app" });
    expect(r.rig.last("card")).toMatchObject({ title: "Quit Terminal?" });
    expect(r.rig.note).toMatchObject({ leads: "program" });
    expect(await yes(r)).toEqual({ ok: true, answered: "Quit Terminal?" });
    expect(r.broker.view().ask).toBeNull();
    expect(r.rig.last("card-close")).toEqual({ ask: held.id });
    expect(r.rig.audits.at(-1)).toMatchObject({ verb: "answer", decision: "allow", agent: A, app: "Terminal", byManager: true });
    expect(r.rig.manager.decisions).toMatchObject([{ project: "/work/a", managerId: A.id, decision: "granted", reason: WHY, summary: `${DESKTOP_NAME}: Quit Terminal?` }]);
    expect(JSON.stringify(r.rig.manager.decisions)).not.toContain("secret title");
    expect(await wait(r)).toEqual({ ok: true });
    expect(ended(await press(r, "cmd+q"))).toBe("ok");
    expect(ended(await press(r, "cmd+q"))).toBe("held");
  });

  test("2: a menu item and cmd+w are answered too, in the words of what closes", async () => {
    const quit = await asked("cmd+w");
    expect(await yes(quit.r)).toEqual({ ok: true, answered: "Close a window of Terminal?" });
    const r = makeRig();
    r.rig.probe = probeOf("Quit System Settings", { app: "System Settings", bundleId: "com.apple.systempreferences", target: target("Quit System Settings", { role: "AXMenuItem" }) });
    r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks: SPEAKS }); // it knows `choose`
    const quits = async () => act(r, { verb: "choose", snap: await see(r), path: ["System Settings", "Quit System Settings"] });
    expect(ended(await quits())).toBe("held");
    expect(await yes(r)).toEqual({ ok: true, answered: "Quit System Settings?" });
    expect(ended(await quits())).toBe("ok");
  });

  test("a Yes stands while what the program shows changes by itself, and for nothing but that program, window and key", async () => {
    const MONITOR = { app: "Activity Monitor", bundleId: "com.apple.ActivityMonitor", title: "All Processes" };
    /** The keys are in a list that is new every second: another row, other numbers, another height. */
    const list = (n: number, over: Partial<Probe> = {}) => probeOf(`row ${n}`, { ...MONITOR, hash: `h-${n}`, around: `a-${n}`, target: target(`row ${n}`, { role: "AXRow", context: [`${n} %`] }), ...over });
    const then = async (keys: string, first: Partial<Probe>, next: Partial<Probe>, nextKeys = keys) => {
      const { r } = await asked(keys, list(1, first));
      expect(await yes(r)).toMatchObject({ ok: true });
      r.rig.probe = list(2, next);
      return { r, ended: ended(await press(r, nextKeys)) };
    };
    const quit = await then("cmd+q", { spot: "w1 one" }, { spot: "w1 two" });
    expect(quit.ended).toBe("ok");
    expect(quit.r.rig.last("act")).not.toHaveProperty("around"); // so the helper does not wait for a list that never rests
    expect((await then("cmd+w", { spot: "w1" }, { spot: "w1" })).ended).toBe("ok");
    expect((await then("cmd+w", { spot: "w1" }, { spot: "w2" })).ended).toBe("held");
    expect((await then("cmd+q", {}, { pid: 77 })).ended).toBe("held");
    expect((await then("cmd+q", {}, { app: "Terminal", bundleId: "com.apple.Terminal" })).ended).toBe("held");
    expect((await then("cmd+w", { spot: "w1" }, { spot: "w1" }, "cmd+q")).ended).toBe("held");
  });

  test("3: every other question is the owner's alone", async () => {
    for (const keys of ["enter", "cmd+v", "ctrl+m", "alt+cmd+q"]) await stays((await asked(keys)).r, "Only the owner answers this one");
    await stays((await asked("cmd+w", shell({ title: "Protection · claude-manager" }))).r, "Only the owner answers this one");
    const item = (name: string, app = "Activity Monitor", bundleId = "com.apple.ActivityMonitor") => probeOf(name, { app, bundleId, target: target(name, { role: "AXMenuItem" }) });
    for (const probe of [probeOf("Send"), probeOf("Delete"), item("Quit Process"), item("Force Quit…"), item("Log Out…"), item("Close")]) {
      const r = makeRig();
      r.rig.probe = probe;
      expect([probe.target.name, ended(await act(r, click(await see(r))))]).toEqual([probe.target.name, "held"]);
      await stays(r, "Only the owner answers this one");
    }
  });

  test("4: no question, one that timed out, and one that was answered are refused", async () => {
    const none = makeRig();
    await see(none);
    expect(await yes(none)).toMatchObject({ ok: false, refused: "denied", message: expect.stringContaining("No question is open") });
    const late = (await asked()).r;
    late.rig.skip(ASK_MS);
    expect(await yes(late)).toMatchObject({ refused: "denied" });
    const { r, held } = await asked();
    expect(r.broker.answer(held.id, false)).toBe(true);
    expect(await yes(r)).toMatchObject({ refused: "denied" });
    expect(ended(await press(r, "cmd+q"))).not.toBe("ok");
    for (const x of [none, late, r]) expect(x.rig.manager.decisions).toEqual([]);
  });

  test("5 and 6: another agent, the setting off, no policy or no manager chat: refused, the question stays", async () => {
    const { r } = await asked();
    await stays(r, "another agent's step", B);
    r.rig.manager.allowed = false;
    await stays(r, "Only the owner answers");
    r.rig.manager.allowed = true;
    r.rig.manager.policy = false;
    await stays(r, "No permission policy is installed");
    r.rig.manager.policy = true;
    delete r.rig.manager.cwds[A.id];
    await stays(r, "Only a manager chat");
  });

  test("an answer that cannot be written down is none", async () => {
    const r = makeRig({ manager: { allowed: () => true, cwdOf: () => "/work/a", hasPolicy: () => true, record: () => { throw new Error("disk full"); } } });
    r.rig.probe = shell();
    await press(r, "cmd+q");
    await stays(r, "disk full");
  });

  test("9: a Yes for the question of before never answers the one of now, which is told only when it is this agent's own that closes something", async () => {
    const NOT = "The question with this id is not open, and nothing was answered: another one is open now.";
    const late = async (keys: string, agent: typeof A, probe: Probe) => {
      const { r, held } = await asked("cmd+w");
      r.rig.skip(ASK_MS);
      r.rig.probe = probe;
      const got = await press(r, keys, agent);
      return { r, first: held.id, now: got.ok || !("held" in got) ? ended(got) : got.held.id };
    };
    const own = await late("cmd+q", A, shell({ app: "Script Editor", bundleId: "com.apple.ScriptEditor2", spot: "s-2" }));
    expect(await stays(own.r, NOT, A, own.first)).toContain(`${NOT} The owner is asked: "Quit Script Editor?". If he asked you for this, a manager chat may answer it itself: \`claude-manager desktop yes ${own.now} --why "<why>"\`.`);
    expect(await yes(own.r, A, own.now)).toEqual({ ok: true, answered: "Quit Script Editor?" });
    for (const { r, first } of [await late("enter", A, shell()), await late("cmd+q", B, shell())]) expect(await stays(r, NOT, A, first)).not.toContain("The owner is asked");
  });

  test("10: the owner's own Yes is no manager's", async () => {
    const { r, held } = await asked();
    expect(r.broker.answer(held.id, true)).toBe(true);
    expect(r.rig.audits.at(-1)).toMatchObject({ verb: "answer", decision: "allow" });
    expect(r.rig.audits.at(-1)).not.toHaveProperty("byManager");
    expect(ended(await press(r, "cmd+q"))).toBe("ok");
  });

  test("11: the Yes is for this step only", async () => {
    for (const [keys, probe] of [["enter", shell()], ["cmd+w", shell()], ["cmd+q", shell({ hash: "h-2", spot: "s-2", app: "Script Editor", bundleId: "com.apple.ScriptEditor2" })]] as const) {
      const { r } = await asked();
      await yes(r);
      r.rig.probe = probe;
      expect([keys, ended(await press(r, keys))]).toEqual([keys, "held"]);
    }
  });

  test("the real sources: the host's records, the installed policy and the decision log", () => {
    const { manager } = realBrokerDeps();
    expect([manager.allowed(), manager.cwdOf("m1"), manager.hasPolicy()]).toEqual([true, undefined, false]);
    for (const [path, what] of [[hostStatePath(), { version: 1, managers: [{ id: "m1", cwd: "/work/m" }], pins: {} }], [policySnapshotPath(), snapshotFor("off")]] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(what));
    }
    expect([manager.cwdOf("m1"), manager.cwdOf("owner-shell"), manager.hasPolicy()]).toEqual(["/work/m", undefined, true]);
    manager.record({ project: "/work/m", managerId: "m1", worker: "itself", decision: "granted", reason: WHY, riskCheck: { reversible: false, outsideProject: false, touchesSecrets: false, risk: "medium" } });
    expect(readDecisions().items).toMatchObject([{ managerId: "m1", reason: WHY }]);
  });
});
