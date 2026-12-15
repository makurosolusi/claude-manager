import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runtimeDir } from "../src/browser/browser.launch.ts";
import { PAUSED_EXIT, setControl } from "../src/browser/browser.control.ts";
import { realDeps } from "../src/browser/browser.deps.ts";
import { acquireProfile, setHolderCheck, sweepClones } from "../src/browser/browser.profiles.ts";
import { readSession, readSessions } from "../src/browser/browser.registry.ts";
import { realRunner } from "../src/browser/browser.runner.ts";
import { closeById, execVerb, openSession } from "../src/browser/browser.session.ts";
import { parseVerb } from "../src/browser/browser.verb.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await start();
});
afterEach(async () => {
  setHolderCheck(null);
  await site.stop();
  rig.stop();
});

const open = (profile = "admin") => openSession({ url: `${site.url}/account`, profile }, caller(), rig.deps);

describe("ids and profiles", () => {
  test("close then reopen the same profile: a new id and the real profile, not a copy", async () => {
    rig.deps.profiles = { acquireProfile, sweepClones };
    setHolderCheck((id) => readSession(id) !== null); // what realDeps() registers
    const a = await open();
    const during = await open(); // the profile is busy: a clone
    expect([a.clone, during.clone]).toEqual([null, "admin-1"]);
    await closeById(during.id, caller(), rig.deps);
    await closeById(a.id, caller(), rig.deps);
    const b = await open();
    expect(b.id).not.toBe(a.id);
    expect(b.id).not.toBe(during.id);
    expect(b.clone).toBeNull();
  });

  test("the real wiring looks for agent-browser's files in our own runtime dir", () => {
    expect(realDeps().abHome()).toBe(runtimeDir());
  });
});

describe("verb parsing", () => {
  test("finds the verb past global flags and their values", () => {
    expect(parseVerb(["snapshot"])).toMatchObject({ verb: "snapshot", known: true, sessions: [] });
    expect(parseVerb(["--json", "--profile", "get", "click", "#x"])).toMatchObject({ verb: "click", known: true });
    expect(parseVerb(["--args", "a\nb", "--executable-path=/x", "get", "url"])).toMatchObject({ verb: "get", known: true });
    expect(parseVerb(["--session", "b-x-1", "fill", "#a", "--session=b-y-2"]).sessions).toEqual(["b-x-1", "b-y-2"]);
    expect(parseVerb(["--session", "b-x-1", "snapshot"]).rest).toEqual(["snapshot"]);
  });

  test("a flag we do not know before the verb makes the verb untrusted", () => {
    expect(parseVerb(["--mystery", "get", "click"])).toMatchObject({ known: false });
  });
});

describe("execVerb and flags", () => {
  test("a --session for another session is refused and nothing runs", async () => {
    const a = await open();
    const calls = rig.fake.calls().length;
    const r = await execVerb(a.id, ["--session", "b-other-9", "click", "#x"], caller(), rig.deps);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`--session must be ${a.id}`);
    expect(rig.fake.calls().length).toBe(calls);
    expect((await execVerb(a.id, ["--session", a.id, "snapshot"], caller(), rig.deps)).code).toBe(0); // its own id is fine
  });

  test("a flag value that looks like a read-only verb does not slip a click past the pause", async () => {
    const a = await open();
    await setControl(a.id, "owner", "dashboard");
    for (const argv of [["--profile", "get", "click", "#x"], ["--mystery", "get", "click", "#x"], ["click", "#x"]]) {
      expect((await execVerb(a.id, argv, caller(), rig.deps)).code).toBe(PAUSED_EXIT);
    }
    expect(rig.fake.clicks(a.id)).toEqual([]);
    expect((await execVerb(a.id, ["--json", "get", "url"], caller(), rig.deps)).code).toBe(0);
  });

  test("a takeover waits for the verb in flight; the click lands, then the owner has the browser", async () => {
    const a = await open();
    const run = rig.deps.run;
    rig.deps.run = async (argv) => {
      if (argv.includes("click")) await Bun.sleep(400);
      return run(argv);
    };
    const click = execVerb(a.id, ["click", "#slow"], caller(), rig.deps);
    await Bun.sleep(150);
    expect(readSession(a.id)?.acting).toBeGreaterThan(0);
    const took = await setControl(a.id, "owner", "dashboard");
    expect((await click).code).toBe(0);
    expect(rig.fake.clicks(a.id)).toEqual(["#slow"]);
    expect(took?.control).toBe("owner");
    expect(readSession(a.id)).toMatchObject({ control: "owner", acting: null, lastAction: "click" });
    expect((await execVerb(a.id, ["click", "#late"], caller(), rig.deps)).code).toBe(PAUSED_EXIT);
  });
});

describe("failed open", () => {
  test("if the cleanup close throws too, the session file is still removed and both errors are named", async () => {
    const run = rig.deps.run;
    rig.deps.run = async (argv) => {
      if (argv.includes("close")) throw new Error("spawn failed");
      if (argv.includes("open")) return { code: 1, out: "", err: "boom" };
      return run(argv);
    };
    await expect(open()).rejects.toThrow(/failed \(could not open .*boom\) and so did the cleanup: spawn failed/);
    expect(readSessions()).toEqual([]);
  });
});

describe("realRunner", () => {
  test("a failed install is not cached: the next call tries again", async () => {
    process.env.FAKE_AB_DIR = rig.fake.dir;
    try {
      let tries = 0;
      const run = realRunner(async () => {
        if (++tries === 1) throw new Error("download failed");
        return rig.fake.bin;
      });
      await expect(run(["--version"])).rejects.toThrow("download failed");
      const ok = await run(["--version"]);
      expect(ok.code).toBe(0);
      expect(ok.out).toContain("agent-browser");
      await run(["--version"]);
      expect(tries).toBe(2); // a success is remembered
    } finally {
      delete process.env.FAKE_AB_DIR;
    }
  });
});
