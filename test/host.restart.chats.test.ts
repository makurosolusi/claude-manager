import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { HostState } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { pausedNote } from "../src/web/lib/workspace.model.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { clockAt } from "../src/web/lib/workspace.dock.read.ts";
import { pidAlive } from "../src/storage/file.lock.owner.ts";
import { useTempHome } from "./test.home.ts";

// What `host restart` (shutdown -> stopAll) does to a Workspace chat whose background worker runs: the busy check sees it,
// and a forced restart records an engine restart (never "Stopped by you", never "Paused to free up room").

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const MIN = 60_000;
const regs: ManagerRegistry[] = [];
afterEach(async () => void (await Promise.all(regs.splice(0).map((x) => x.stopAll()))));
const home = useTempHome();

function fixture(): string {
  const path = join(home.home, `fixture-${crypto.randomUUID()}.jsonl`);
  writeFileSync(path, [
    { __cue: "wait_user" },
    { type: "command_lifecycle", command_uuid: "{{USER_UUID}}", state: "started" },
    { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_m", name: "Agent", input: { subagent_type: "coder", prompt: "p", run_in_background: true } }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "toolu_m", content: "async_launched agentId: aC" }] } },
    { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
    { __cue: "wait_user" },
  ].map((l) => JSON.stringify(l)).join("\n"));
  return path;
}

describe("host restart vs a chat with a running background worker", () => {
  test("the busy verb lists the chat and its worker; stopAll records host-restart with the cut-off banner", async () => {
    const clock = { t: Date.parse("2026-12-06T09:39:00Z") }; // test-only
    let saved: HostState | null = null;
    let turnEnded = false;
    const mk = (state?: HostState) => new ManagerRegistry({
      claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
      env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: fixture() }, ...(state ? { state } : {}),
      onEvent: (e) => void (e.type === "ev" && (e.ev as UiEvent).type === "turn_end" && (turnEnded = true)), now: () => new Date(clock.t),
      settings: MANAGERS_DEFAULTS, loadSnapshot: () => null, save: (s) => void (saved = structuredClone(s)), log: () => undefined, findTranscript: () => null,
    });
    const r = mk();
    regs.push(r);
    const dir = join(home.home, "proj");
    mkdirSync(dir, { recursive: true });
    const m = await r.start({ cwd: realpathSync(dir), prompt: "go", workspace: true });
    for (const end = Date.now() + 5000; !turnEnded; await Bun.sleep(10)) if (Date.now() > end) throw new Error("no turn_end");
    const pid = r.status(m.id).manager.pid!;
    expect(r.quietChild(m.id)).toBe(false); // the background worker keeps it busy
    expect(r.workerList(m.id)).toMatchObject([{ type: "coder", status: "running" }]);
    expect(r.busyChats()).toEqual([{ id: m.id, name: m.name ?? null, workers: ["coder"] }]);
    await r.stopAll(); // what `host restart` runs
    expect(pidAlive(pid)).toBe(false); // the child, and so its background subagents, are gone
    const rec = r.status(m.id).manager;
    expect(rec).toMatchObject({ status: "suspended", exit: { reason: "host-restart" } });
    const note = "Cut off by a restart · send a message to continue";
    expect(pausedNote(rec, false)).toBe(note);
    // Every suspended row ends with "since <local clock>" (managers.status.ts `since`).
    const since = clockAt(Date.parse(rec.exit!.at));
    expect(managerStatus(rec, clock.t).reason).toBe(`${note} · since ${since}`);
    // next host boot: record is suspended, workers carried as stopped-by-host, never "running"
    const r2 = mk(saved!);
    regs.push(r2);
    expect(r2.workerList(m.id).every((w) => w.status !== "running")).toBe(true);
    clock.t += 11 * MIN;
    expect(await r2.reapTick()).toEqual([]); // no child, nothing to reap
  });
});
