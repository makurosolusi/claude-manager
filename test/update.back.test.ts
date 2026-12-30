import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { updateTick, type UpdateTickDeps } from "../src/commands/dashboard.update.tick.ts";
import { updateCommand } from "../src/commands/update.command.ts";
import { liveBinPath, probeVersion, promoteBinary } from "../src/install/live.binary.ts";
import { previousBinPath, type PreviousInfo, readPrevious } from "../src/install/previous.binary.ts";
import { clearUpdateCache, offerOf, updateModule, updateView, type UpdateView } from "../src/server/update.api.ts";
import { makeUpdateRunModule, type UpdateRunEnv } from "../src/server/update.run.api.ts";
import { autoMarkerPath, emptyMarker, readMarker, SOAK_MS, writeMarker } from "../src/update/update.auto.ts";
import { type BackDeps, backDeps, goBackBlocker, NOTHING_EARLIER, runGoBack } from "../src/update/update.back.ts";
import { goBackFromTerminal } from "../src/update/update.back.terminal.ts";
import { allowAgain, heldBackOf, holdBack } from "../src/update/update.held.ts";
import { fileProgress, type UpdatePhase, type UpdateRunState } from "../src/update/update.progress.ts";
import type { RunDeps } from "../src/update/update.run.ts";
import { installRelease, type ReleaseSource } from "../src/update/update.service.ts";
import { useTempHome } from "./test.home.ts";
import { isWin, posixOnly, scriptBin } from "./test.platform.ts";

process.env.CLAUDE_MANAGER_UPDATE_TEST = "1"; // test-only: lets the fake release server on loopback http be used
const ctx = useTempHome();
if (isWin) setDefaultTimeout(60_000);
const NEW = "3.36.0"; // test-only: the running version
const OLD = "3.35.0"; // test-only: the earlier one

const earlier = (over: Partial<PreviousInfo> = {}): PreviousInfo => ({ version: OLD, sha256: "x", keptAt: "", data: { "data.db": 9 }, ...over });

function recorder(current = NEW) {
  const states: UpdateRunState[] = [];
  const init: UpdateRunState = { kind: "back", phase: "starting", step: "", done: 0, total: null, from: current, to: null, pid: 1, supervised: true };
  const p = fileProgress("/unused", init, (_p, text) => void states.push(JSON.parse(text)));
  const phases = () => states.map((s) => s.phase).filter((ph, i, all): ph is UpdatePhase => ph !== all[i - 1]);
  return { p, states, phases };
}

function fakes(over: Partial<BackDeps> = {}) {
  let t = 0;
  const calls: string[] = [];
  const deps: BackDeps = {
    current: NEW,
    assertReady: async () => {},
    previous: async () => earlier(),
    data: () => ({ "data.db": 9 }),
    kept: async () => true,
    useKept: async () => void calls.push("kept"),
    download: async (v) => void calls.push(`download ${v}`),
    leave: (v) => (calls.push(`leave ${v}`), () => void calls.push(`stay ${v}`)),
    finish: async () => (calls.push("finish"), "work lost 0"),
    restore: async () => void calls.push("restore"),
    dropPrevious: () => void calls.push("drop"),
    answers: async () => true,
    health: async () => "no-route",
    restartService: async () => void calls.push("restart"),
    stopped: async () => false,
    resetFailed: async () => {},
    sleep: async (ms) => void (t += ms),
    now: () => t,
    ...over,
  };
  return { deps, calls };
}

describe("runGoBack", () => {
  test("with a good copy: no download; the left version is held back before the restart", async () => {
    const { p, states, phases } = recorder();
    const { deps, calls } = fakes();
    expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(phases()).toEqual(["starting", "checking", "restarting", "ready", "done"]);
    expect(calls).toEqual(["kept", `leave ${NEW}`, "finish", "drop"]);
    expect(states.at(-1)).toMatchObject({ kind: "back", to: OLD, step: `Went back to ${OLD}`, hostLine: "work lost 0" });
  });

  test("the start limit is cleared before the dashboard is awaited; a version without health is accepted", async () => {
    const { p, states } = recorder();
    const at: (string | undefined)[] = [];
    let asked = 0;
    const had = { ok: true, version: NEW, checks: [{ id: "page" as const, ok: true }] };
    const { deps } = fakes({ resetFailed: async () => void at.push(states.at(-1)?.phase), health: async () => (asked++ ? "no-route" : had) });
    expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(at).toEqual(["restarting"]); // not yet "ready"
  });

  test("a dashboard started by hand is not waited for", async () => {
    const { p, states } = recorder();
    expect(await runGoBack(p, { awaitDashboard: false }, fakes().deps)).toBe(0);
    expect(states.at(-1)?.phase).toBe("done-by-hand");
  });

  test("a data number that rose refuses, naming nothing technical, and changes nothing", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ data: () => ({ "data.db": 10 }) });
    expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls).toEqual([]);
    expect(states.at(-1)).toMatchObject({ phase: "failed", error: `${NEW} stored your data in a way ${OLD} can't read, so going back isn't possible` });
  });

  test("nothing recorded, or nothing lower, says so", async () => {
    for (const previous of [undefined, earlier({ version: NEW }), earlier({ version: "4.0.0" })]) {
      const { p, states } = recorder();
      const { deps, calls } = fakes({ previous: async () => previous });
      expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(1);
      expect(calls).toEqual([]);
      expect(states.at(-1)?.error).toBe(NOTHING_EARLIER);
    }
    // A database that did not exist then, or cannot be read now, blocks nothing.
    expect(goBackBlocker(NEW, earlier(), { "nodes.db": 9 })).toBeNull();
  });

  test("not allowed to change anything now (sleep mode, source run, app's own copy)", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ assertReady: async () => { throw new Error("sleep mode is on"); } });
    expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls).toEqual([]);
    expect(states.at(-1)).toMatchObject({ phase: "failed", error: "sleep mode is on" });
  });

  test("the earlier version does not answer: the newer one is put back and nothing stays held back", async () => {
    const { p, states } = recorder();
    holdBack("3.30.0", "failed"); // an older entry, which must survive
    const { deps, calls } = fakes({ answers: async () => false, leave: (v) => holdBack(v, "left") });
    expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls).toEqual(["kept", "finish", "restore", "restart"]);
    expect(states.at(-1)).toMatchObject({ phase: "rolled-back", step: `Back on ${NEW}`, error: `${OLD} did not answer within 60 s` });
    expect(readMarker()).toMatchObject({ failed: ["3.30.0"], left: [] });
  });

  test("a failed download changes nothing", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ kept: async () => false, download: async () => { throw new Error("offline"); } });
    expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls).toEqual([]);
    expect(states.at(-1)).toMatchObject({ phase: "failed", step: "Going back stopped; nothing was changed", error: "offline" });
  });
});

const script = (v: string) => `#!/bin/sh\necho ${v}\n`;
const ASSET = "claude-manager-linux-x64";
const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch: (req) => new Response(new URL(req.url).pathname.endsWith("SHA256SUMS") ? `${sha(script(OLD))}  ${ASSET}\n` : script(OLD)),
});
afterAll(() => server.stop(true));
const base = `http://127.0.0.1:${server.port}`;
const source: ReleaseSource = { repo: "test-owner/claude-manager", api: base, download: base };

/** The live binary upgraded from OLD to NEW, and the real back deps on it (only the go-live step is faked). */
async function upgraded() {
  for (const v of [OLD, NEW]) {
    const path = join(ctx.home, "build", v, "claude-manager");
    mkdirSync(dirname(path), { recursive: true });
    await promoteBinary(await scriptBin(path, `console.log(${JSON.stringify(v)});\n`));
  }
  const downloads: string[] = [];
  const deps = backDeps(liveBinPath(), NEW, {
    assertReady: async () => {},
    answers: async () => true,
    health: async () => "no-route",
    restartService: async () => {},
    resetFailed: async () => {},
    finish: async () => ((await promoteBinary(liveBinPath())).version),
    download: async (v, ui) => {
      downloads.push(v);
      await installRelease(`v${v}`, liveBinPath(), ASSET, source, ui, { keepPrevious: true });
    },
  });
  return { deps, downloads };
}

const shRelease = posixOnly("#!/bin/sh stand-in releases").test;

describe("going back on real files", () => {
  test("the kept copy goes live without a download and the version left is in both lists", async () => {
    const { deps, downloads } = await upgraded();
    const { p, states } = recorder();
    expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(states.at(-1)?.phase).toBe("done");
    expect(downloads).toEqual([]);
    expect(await probeVersion(liveBinPath())).toBe(OLD);
    expect(readMarker()).toMatchObject({ failed: [NEW], left: [NEW] });
    expect((await readPrevious())?.version).toBe(OLD); // the lower promotion left the record alone
  });

  test("put back after the earlier one did not answer, the good copy is still recorded", async () => {
    const { deps } = await upgraded();
    let t = 0;
    const restore = async () => {
      writeFileSync(liveBinPath(), readFileSync(`${liveBinPath()}.prev`));
      await promoteBinary(liveBinPath());
    };
    const before = (await readPrevious())!.sha256;
    const d = { ...deps, answers: async () => false, restore, sleep: async (ms: number) => void (t += ms), now: () => t };
    expect(await runGoBack(recorder().p, { awaitDashboard: true }, d)).toBe(1);
    expect(await probeVersion(liveBinPath())).toBe(NEW);
    expect(await readPrevious()).toMatchObject({ version: OLD, sha256: before });
    expect(await probeVersion(previousBinPath())).toBe(OLD);
  });

  shRelease("a damaged copy: that release is downloaded and checked", async () => {
    const { deps, downloads } = await upgraded();
    writeFileSync(previousBinPath(), "broken");
    expect(await runGoBack(recorder().p, { awaitDashboard: true }, deps)).toBe(0);
    expect(downloads).toEqual([OLD]);
    expect(await probeVersion(liveBinPath())).toBe(OLD);
  });

  test("the terminal asks once; no leaves everything, --yes goes without asking", async () => {
    const { deps } = await upgraded();
    const asked: string[] = [];
    const no = (q: string) => (asked.push(q), false);
    await expect(goBackFromTerminal(NEW, { yes: false, noLink: true, ask: no }, deps)).rejects.toThrow("Cancelled, nothing changed.");
    await expect(goBackFromTerminal(NEW, { yes: false, noLink: true, ask: null }, deps)).rejects.toThrow("--yes");
    expect(asked).toEqual([`Go back to ${OLD}? Your chats and settings stay. ${NEW} is not offered here again. [y/N]`]);
    expect(await probeVersion(liveBinPath())).toBe(NEW);
    expect(await goBackFromTerminal(NEW, { yes: true, noLink: true, ask: null }, deps)).toBe(0);
    expect(await probeVersion(liveBinPath())).toBe(OLD);
    await expect(goBackFromTerminal(OLD, { yes: true, noLink: true, ask: null }, deps)).rejects.toThrow(NOTHING_EARLIER);
  });

  test("the command shows both ways in its usage and refuses them together", async () => {
    expect(updateCommand.usage).toContain("update --back");
    expect(updateCommand.usage).toContain("--again");
    await expect(updateCommand.run(["--back", "--again"])).rejects.toThrow("cannot be combined");
  });
});

describe("held-back versions", () => {
  test("a marker written by 3.35.0, without `left`, reads as []", () => {
    mkdirSync(dirname(autoMarkerPath()), { recursive: true });
    writeFileSync(autoMarkerPath(), JSON.stringify({ version: NEW, pid: 1, startedAt: 1, failed: [NEW] }));
    expect(readMarker().left).toEqual([]);
    expect(heldBackOf(NEW)).toBe("failed");
  });

  test("left wins over failed; allowing again takes it out of both", () => {
    holdBack(NEW, "failed");
    holdBack(NEW, "left");
    holdBack(NEW, "left");
    expect(readMarker()).toMatchObject({ failed: [NEW], left: [NEW] });
    expect(heldBackOf(NEW)).toBe("left");
    allowAgain(NEW);
    expect(heldBackOf(NEW)).toBeNull();
  });

  test("the offer: held back is not offered, the next higher one is; previous only when lower", () => {
    const view = (latest: string): UpdateView => ({ current: OLD, latest, newer: true, url: "u" });
    expect(offerOf(view(NEW), true, "left", undefined)).toMatchObject({ offer: false, heldBack: { version: NEW, why: "left" } });
    expect(offerOf(view("3.37.0"), true, null, undefined)).toEqual({ offer: true, heldBack: null, previous: null, notes: [] });
    expect(offerOf(view(NEW), false, null, earlier({ version: "3.34.0" }))).toMatchObject({ offer: false, previous: { version: "3.34.0", ready: false } });
    expect(offerOf(view(NEW), true, null, earlier()).previous).toBeNull();
  });

  test("GET /api/update carries the offer fields", async () => {
    clearUpdateCache();
    await updateView(false, async () => ({ tag: "v99.0.0", body: "", sizes: {} }));
    holdBack("99.0.0", "failed");
    const res = await updateModule.read(undefined as never, new URL("http://x/api/update"));
    expect(await res!.json()).toMatchObject({ newer: true, offer: false, heldBack: { version: "99.0.0", why: "failed" }, previous: null, notes: [] });
    clearUpdateCache();
  });

  test("the automatic update neither installs nor downloads a held-back version, even while it soaks", async () => {
    for (const publishedAt of [0, Date.now()]) {
      const started: string[] = [];
      const deps: UpdateTickDeps = {
        enabled: async () => true, supervised: true, installable: async () => true,
        latest: async () => ({ tag: `v${NEW}`, body: "", sizes: {}, publishedAt }),
        busyChats: async () => 0, openTerminals: () => 0, installed: async () => null,
        start: async () => (started.push("start"), 1), prepare: async () => void started.push("prepare"),
        readMarker: () => ({ ...emptyMarker(), left: [NEW] }), writeMarker: () => {},
        now: () => SOAK_MS * 2, log: () => {}, current: OLD,
      };
      expect(await updateTick(deps)).toEqual({ act: "wait", why: "failed-before" });
      expect(started).toEqual([]);
    }
  });
});

const PORT = 5757; // test-only
const TOKEN = "t".repeat(64); // test-only

describe("POST /api/update/run bodies", () => {
  function setup(installable = true, latest: string | null = NEW) {
    const spawned: string[][] = [];
    let state: UpdateRunState | null = null;
    const deps: RunDeps = {
      installable: async () => (installable ? { ok: true } : { ok: false, why: "sleep mode is on" }),
      lockHeld: async () => false, spawn: async (argv) => (spawned.push(argv), 7), read: () => state, write: (s) => void (state = s),
      alive: () => true, supervised: true, exit: () => {}, markByHand: () => {}, every: () => () => {}, execPath: "/opt/cm",
    };
    const env: UpdateRunEnv = { run: () => deps, openShells: () => 0, latest: async () => latest };
    const m = makeUpdateRunModule(() => env);
    const post = async (body: unknown) => {
      const headers = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, "x-cm-token": TOKEN, "content-type": "application/json" };
      const req = new Request(`http://127.0.0.1:${PORT}/api/update/run`, { method: "POST", headers, body: JSON.stringify(body) });
      const res = await m.write(req, undefined as never, "/api/update/run", { readOnly: false, token: TOKEN }, PORT);
      return { status: res.status, body: (await res.json()) as { error?: string; run?: UpdateRunState } };
    };
    return { post, spawned };
  }

  test("anything but the three requests is 400", async () => {
    const { post, spawned } = setup();
    for (const body of [null, [], "x", { again: false }, { to: "3.1.0" }, { again: true, to: "previous" }, { other: 1 }]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(spawned).toEqual([]);
  });

  test("held back: {} is refused, {again: true} allows it and updates", async () => {
    holdBack(NEW, "left");
    const { post, spawned } = setup();
    expect(await post({})).toEqual({ status: 409, body: { error: `You went back from ${NEW}` } });
    expect(spawned).toEqual([]);
    expect((await post({ again: true })).status).toBe(202);
    expect(heldBackOf(NEW)).toBeNull();
    expect(spawned[0]).not.toContain("--go-back");
  });

  test("{again: true} that is refused leaves the version held back", async () => {
    holdBack(NEW, "failed");
    expect((await setup(false).post({ again: true })).status).toBe(409);
    expect(heldBackOf(NEW)).toBe("failed");
  });

  test("{to: previous} starts the helper to go back, also when the newest is held back; a second is refused", async () => {
    holdBack(NEW, "failed");
    const { post, spawned } = setup();
    const res = await post({ to: "previous" });
    expect(res.status).toBe(202);
    expect(res.body.run).toMatchObject({ kind: "back" });
    expect(spawned[0]).toContain("--go-back");
    expect((await post({ to: "previous" })).body.error).toContain("already running");
  });

  test("{to: previous} in sleep mode is refused as an update is", async () => {
    expect(await setup(false).post({ to: "previous" })).toEqual({ status: 409, body: { error: "sleep mode is on" } });
  });
});
