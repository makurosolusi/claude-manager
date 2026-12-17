import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { checkPrivacy, moveFix, pendingPrompts } from "../src/commands/doctor.privacy.ts";
import { fsVerbs } from "../src/host/host.fs.verbs.ts";
import type { AreaState } from "../src/host/host.verbs.types.ts";
import { areaOf } from "../src/storage/path.areas.ts";

const HOME = "/Users/someone"; // test-only: compared as text, never opened
const states = (documents: AreaState, desktop: AreaState = "unchecked", downloads: AreaState = "unchecked") => ({ documents, desktop, downloads });
const line = (id: string, kind: "AUTHREQ_PROMPTING" | "AUTHREQ_RESULT", who = "claude-manager") =>
  JSON.stringify({ eventMessage: `${kind}: msgID=${id}, service=kTCCServiceSystemPolicyDocumentsFolder, client=${who}` });

const run = (d: Partial<Parameters<typeof checkPrivacy>[0]> = {}) =>
  checkPrivacy({ platform: "darwin", probe: false, home: HOME, projects: () => [], logShow: async () => "", areas: async () => states("granted"), ...d });

describe("doctor privacy", () => {
  test("one state per area, from the host", async () => {
    const out = await run({ areas: async () => states("granted", "denied", "undecided") });
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ ok: true });
    expect(out[0]!.label).toContain("~/Documents is allowed");
    expect(out[1]).toMatchObject({ ok: false });
    expect(out[1]!.label).toContain("~/Desktop is denied");
    expect(out[2]).toMatchObject({ ok: "warn" });
    expect(out[2]!.label).toContain("~/Downloads is not answering (undecided)");
  });

  test("without --privacy the host is asked to report, with it to probe", async () => {
    const asked: boolean[] = [];
    await run({ areas: async (p) => (asked.push(p), states("granted")) });
    await run({ probe: true, areas: async (p) => (asked.push(p), states("granted")) });
    expect(asked).toEqual([false, true]);
  });

  test("a host that does not answer is one warn line, not a throw", async () => {
    const out = await run({ areas: async () => { throw new Error("host is not running"); } });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ ok: "warn" });
    expect(out[0]!.label).toContain("host is not running");
  });

  test("a registered project inside a protected folder is flagged with the fix line", async () => {
    const p = join(HOME, "Documents", "shop");
    const out = await run({ projects: () => [p, join(HOME, "projects", "ok")] });
    const flagged = out.filter((c) => c.label.startsWith("project "));
    expect(flagged).toHaveLength(1);
    expect(flagged[0]!.ok).toBe("warn");
    expect(flagged[0]!.label).toContain(`Fix: mv "${p}" ~/projects/ && claude-manager projects add ~/projects/shop && claude-manager projects hide "${p}"`);
    expect(moveFix(p)).toContain("projects hide");
  });

  test("a prompt with no result in the log is pending; an answered one is not; foreign clients are ignored", async () => {
    expect(pendingPrompts([line("1.1", "AUTHREQ_PROMPTING"), line("1.1", "AUTHREQ_RESULT")].join("\n"))).toBe(0);
    expect(pendingPrompts([line("2.1", "AUTHREQ_PROMPTING"), "not json"].join("\n"))).toBe(1);
    expect(pendingPrompts(line("3.1", "AUTHREQ_PROMPTING", "com.other.app"))).toBe(0);
    const out = await run({ logShow: async () => line("4.1", "AUTHREQ_PROMPTING") });
    expect(out.at(-1)!.label).toContain("waiting for an answer");
    expect((await run({ logShow: async () => null })).some((c) => c.label.includes("waiting"))).toBe(false);
    expect((await run({ logShow: async () => { throw new Error("no log"); } })).some((c) => c.label.includes("waiting"))).toBe(false);
  });

  test("off macOS nothing is checked, not even the log", async () => {
    let ran = false;
    expect(await run({ platform: "linux", logShow: async () => ((ran = true), "") })).toEqual([]);
    expect(ran).toBe(false);
  });
});

describe("host verbs fs.areas / fs.probe", () => {
  const list = (answers: Record<string, { ok: false; reason: "denied" | "unavailable" | "missing" } | { ok: true }>) =>
    (async (p: string) => {
      const a = answers[p.slice(HOME.length + 1)];
      return a?.ok ? { ok: true as const, value: [] } : (a ?? { ok: false as const, reason: "missing" as const });
    }) as never;

  test("fs.areas starts unchecked and never probes; fs.probe maps granted, denied, undecided and skips missing", async () => {
    let calls = 0;
    const base = list({ Documents: { ok: true }, Desktop: { ok: false, reason: "denied" }, Downloads: { ok: false, reason: "unavailable" } });
    const v = fsVerbs({ home: HOME, list: ((p: string) => (calls++, (base as (p: string) => unknown)(p))) as never });
    try {
      const ctx = {} as never;
      expect(await v.handlers["fs.areas"]!({}, ctx)).toEqual({ areas: states("unchecked") });
      expect(calls).toBe(0);
      expect(await v.handlers["fs.probe"]!({}, ctx)).toEqual({ areas: states("granted", "denied", "undecided") });
      expect(await v.handlers["fs.areas"]!({}, ctx)).toEqual({ areas: states("granted", "denied", "undecided") });
      await expect(Promise.resolve().then(() => v.handlers["fs.probe"]!({ area: "library" }, ctx))).rejects.toThrow("area must be one of");
    } finally {
      v.dispose();
    }
  });

  test("areaOf recognises a folder and what is inside it, and nothing else", () => {
    expect(areaOf(join(HOME, "Documents"), HOME)).toBe("documents");
    expect(areaOf(join(HOME, "Desktop", "a", "b"), HOME)).toBe("desktop");
    expect(areaOf(join(HOME, "DocumentsX"), HOME)).toBeNull();
    expect(areaOf(join(HOME, "projects"), HOME)).toBeNull();
  });
});
