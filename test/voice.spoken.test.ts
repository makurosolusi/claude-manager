import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { spokenLine } from "../src/commands/hook.context.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { recordSpoken, SPOKEN_LINE, SPOKEN_TTL_MS, spokenPath } from "../src/voice/voice.spoken.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const env = (id: string) => ({ CLAUDE_MANAGER_HOST_SESSION: id });
const noLog = () => undefined;

describe("spoken owner messages", () => {
  test("a dictated send records the message before delivery; a typed one does not", async () => {
    const manager = { id: "m1" } as ManagerRecord;
    let atDelivery = null as string | null;
    const reg = { status: () => ({ manager, events: [], openCalls: [], approvals: [] }), send: async () => void (atDelivery = spokenLine({ prompt: "cek prom nya" }, env("m1"))) } as unknown as ManagerRegistry;
    const h = buildHandlers({ registry: reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    const send = (args: Record<string, unknown>) => h.send!({ managerId: "m1", uuid: crypto.randomUUID(), owner: true, ...args } as never, {} as HandlerContext);
    await send({ text: "typed words" });
    expect(existsSync(spokenPath())).toBe(false);
    await send({ text: "  cek prom nya \n", dictated: true });
    expect(atDelivery).toBe(SPOKEN_LINE);
    const file = readFileSync(spokenPath(), "utf8");
    expect(Object.keys(JSON.parse(file))).toEqual(["m1"]);
    expect(file).not.toContain("prom"); // a hash, never the text
  });

  test("a called send records aloud and reaches voiceOwner with it; without owner it does neither", async () => {
    const manager = { id: "m7" } as ManagerRecord;
    const reg = { status: () => ({ manager, events: [], openCalls: [], approvals: [] }), send: async () => undefined } as unknown as ManagerRegistry;
    const seen: unknown[] = [];
    const h = buildHandlers({ registry: reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null, voiceOwner: (...a) => void seen.push(a) });
    const send = (args: Record<string, unknown>) => h.send!({ managerId: "m7", uuid: crypto.randomUUID(), text: "cek build", dictated: true, aloud: true, ...args } as never, {} as HandlerContext);
    const entry = () => JSON.parse(readFileSync(spokenPath(), "utf8")).m7;
    await send({ owner: false });
    expect(entry()).not.toHaveProperty("aloud");
    expect(seen).toEqual([]);
    await send({ owner: true });
    expect(entry().aloud).toBe(true);
    expect(seen).toEqual([["m7", "cek build", true, true]]);
  });

  test("the hook adds the line only for that exact prompt, that manager, within 10 minutes", () => {
    const now = 1_800_000_000_000;
    recordSpoken("m2", "tolong cek build", noLog, now);
    expect(spokenLine({ prompt: "tolong cek build" }, env("m2"), now + 1000)).toBe(SPOKEN_LINE);
    expect(spokenLine({ prompt: "tolong cek build ya" }, env("m2"), now)).toBe(""); // a typed, different prompt
    expect(spokenLine({ prompt: "tolong cek build" }, env("m3"), now)).toBe(""); // another manager
    expect(spokenLine({ prompt: "tolong cek build" }, {}, now)).toBe(""); // not a host child
    expect(spokenLine({ prompt: "tolong cek build" }, env("m2"), now + SPOKEN_TTL_MS)).toBe(""); // too old
  });

  test("a label or note ahead of the owner's text still matches; a text glued to other words does not", () => {
    const now = 1_800_000_000_000;
    recordSpoken("m4", "please check the build", noLog, now);
    expect(spokenLine({ prompt: `${TELEGRAM_LABEL}\nplease check the build` }, env("m4"), now)).toBe(SPOKEN_LINE);
    expect(spokenLine({ prompt: "no, please check the build" }, env("m4"), now)).toBe("");
  });

  test("a newer record replaces the manager's last one and old ones are dropped", () => {
    const now = 1_800_000_000_000;
    recordSpoken("m5", "first", noLog, now);
    recordSpoken("m6", "other", noLog, now + SPOKEN_TTL_MS + 1);
    recordSpoken("m6", "second", noLog, now + SPOKEN_TTL_MS + 2);
    expect(Object.keys(JSON.parse(readFileSync(spokenPath(), "utf8")))).toEqual(["m6"]);
    expect(spokenLine({ prompt: "other" }, env("m6"), now + SPOKEN_TTL_MS + 3)).toBe("");
    expect(spokenLine({ prompt: "second" }, env("m6"), now + SPOKEN_TTL_MS + 3)).toBe(SPOKEN_LINE);
  });
});
