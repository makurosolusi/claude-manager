import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAIN_SECTIONS, type BrainView } from "../src/brain/brain.types.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { HostBrain, type HostBrainDeps } from "../src/host/host.brain.ts";
import type { HostHandlers } from "../src/host/host.socket.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import type { useTempHome } from "./test.home.ts";

export const KEY = "-proj";
export const T0 = Date.parse("2026-11-25T10:00:00.000Z");
export const CTX = {} as never; // test-only: the brain verbs ignore the connection context
export const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");

/** Teardown callbacks; register the draining `afterEach` before `useTempHome()` so they run while HOME still exists. */
export const disposers: (() => unknown)[] = [];

/** Per-test-home helpers: `home` is the context `useTempHome()` returned in the calling test file. */
export function brainFixture(home: ReturnType<typeof useTempHome>) {
  const project = () => {
    const dir = join(home.home, "proj");
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  };
  /** A transcript with one user and one assistant turn. */
  function transcript(name = "t.jsonl", text = "Edited a.ts"): string {
    const path = join(home.home, name);
    writeFileSync(path, [
      { type: "user", uuid: "u1", message: { content: "fix a.ts" } },
      { type: "assistant", uuid: "a1", message: { model: "haiku", content: [{ type: "text", text }, { type: "tool_use", name: "Edit" }] } },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n");
    return path;
  }
  /** A transcript for `session` where the hooks put it: under `claudeDir()/projects/`. */
  function projectTranscript(session: string): string {
    const path = join(home.claude, "projects", "-p", `${session}.jsonl`);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, readFileSync(transcript(), "utf8"));
    return path;
  }
  const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
    id: "11111111-2222-4333-8444-555555555555", cwd: project(), projectKey: KEY, brainKey: KEY, agent: "manager", mode: "chat", pinned: true,
    status: "waiting", transcriptPath: transcript(), createdAt: "2026-11-25T09:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
  });

  function setup(over: Partial<HostBrainDeps> = {}) {
    const recs: ManagerRecord[] = [];
    const events: HostEvent[] = [];
    const logs: string[] = [];
    const calls = { summarize: 0 };
    const brain = new HostBrain({
      managers: () => recs, emit: (e) => events.push(e), claudeBin: ["claude"], settings: MANAGERS_DEFAULTS, log: (l) => logs.push(l),
      summarize: async () => (calls.summarize++, { ops: [{ op: "add", section: "state", text: "on step 2" }], costUsd: 0.01, model: "haiku" }),
      installs: () => [], queueFile: join(home.home, "queue.jsonl"), now: () => T0, ...over,
    });
    disposers.push(() => brain.dispose());
    const h = brain.handlers() as Required<HostHandlers>;
    const idle = () => brain.checkpointer.whenIdle(KEY);
    const brainEvents = () => events.flatMap((e) => (e.type === "ev" && (e.ev as UiEvent).type === "system" ? [e.ev] : []));
    return { brain, recs, events, logs, calls, h, idle, brainEvents };
  }
  return { project, transcript, projectTranscript, rec, setup };
}

/** All sections empty except the given ones; ids keep an item in place. */
export const sectionsOf = (over: Record<string, { id?: string; text: string; pinned?: boolean }[]>) =>
  Object.fromEntries(BRAIN_SECTIONS.map((s) => [s, over[s] ?? []]));
export async function seed(h: Required<HostHandlers>, over: Parameters<typeof sectionsOf>[0] = { goal: [{ text: "Ship v0.6.1" }], tasks: [{ text: "Write hooks" }] }) {
  const cur = await h["brain.get"]({ key: KEY }, CTX);
  return h["brain.put"]({ key: KEY, sections: sectionsOf(over), etag: cur.etag }, CTX) as Promise<BrainView>;
}
export const turnEnd = (managerId: string, contextPct?: number): HostEvent => ({
  type: "ev", managerId,
  ev: { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null, ...(contextPct === undefined ? {} : { contextPct }) },
});
export const message = (managerId: string, tool: string): HostEvent => ({ type: "ev", managerId, ev: { type: "message", msgId: "m1", text: "done", toolUses: [{ id: "t1", name: tool, input: {} }] } });
