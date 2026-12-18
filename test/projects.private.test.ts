import { describe, expect, test } from "bun:test";
import { type Config, parseConfig } from "../src/config/config.store.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { assertOwnerLoosens } from "../src/policy/policy.owner.ts";
import { privateBuild, privateList, isPrivate } from "../src/projects/projects.private.ts";
import { baseConfig } from "./policy.eval.fixture.ts";

const AGENT: Caller = { agent: true, id: "m1", by: "manager:m1" };
const build = (cfg: Config, add: string[], remove: string[] = []) => privateBuild(add, remove)(cfg, {} as never) as Config;

describe("privateProjects config key", () => {
  test("withDefaults keeps it sorted and drops unusable entries", () => {
    const cfg = parseConfig(JSON.stringify({ privateProjects: ["/b/", "/a", "rel"] }), "x");
    expect(cfg.privateProjects).toEqual(["/a", "/b"]);
    expect(parseConfig("{}", "x")).not.toHaveProperty("privateProjects");
  });
});

describe("isPrivate", () => {
  test("private entries and everything under them; siblings with a shared prefix are not", () => {
    const cfg = { ...baseConfig(), privateProjects: ["/w/secret"] };
    expect(isPrivate("/w/secret", cfg)).toBe(true);
    expect(isPrivate("/w/secret/deep", cfg)).toBe(true);
    expect(isPrivate("/w/secretive", cfg)).toBe(false);
  });
  test("a project hidden from the dashboard counts as private", () => {
    const cfg = { ...baseConfig(), hiddenProjects: ["/w/old"] };
    expect(isPrivate("/w/old/app", cfg)).toBe(true);
    expect(isPrivate("/w/new", cfg)).toBe(false);
    expect(privateList(cfg)).toEqual([]);
  });
});

describe("privateBuild", () => {
  test("adds sorted, omits the key when emptied, leaves hiddenProjects alone", () => {
    const one = build({ ...baseConfig(), hiddenProjects: ["/h"] }, ["/b", "/a"]);
    expect(one.privateProjects).toEqual(["/a", "/b"]);
    expect(one.hiddenProjects).toEqual(["/h"]);
    expect(build(one, [], ["/a", "/b"])).not.toHaveProperty("privateProjects");
    expect(build(one, ["/a"])).toBe(one);
  });
  test("a malformed stored list names privateProjects", () => {
    expect(() => build({ ...baseConfig(), privateProjects: ["/bad/"] }, ["/x"])).toThrow(/privateProjects\[0\]/);
  });
});

describe("only the owner makes a project public", () => {
  const before = { ...baseConfig(), privateProjects: ["/w/secret"] };
  test("an agent may add a private project", async () => {
    await expect(assertOwnerLoosens(baseConfig(), build(baseConfig(), ["/w/secret"]), AGENT)).resolves.toBeUndefined();
  });
  test("an agent is refused when one is removed", async () => {
    await expect(assertOwnerLoosens(before, build(before, [], ["/w/secret"]), AGENT)).rejects.toThrow(/Only the owner allows this: project made public: \/w\/secret/);
  });
  test("the owner's terminal needs its yes; a confirmed or caller-less (dashboard) write passes", async () => {
    const next = build(before, [], ["/w/secret"]);
    const owner: Caller = { agent: false, id: null, by: "cli" };
    await expect(assertOwnerLoosens(before, next, owner)).rejects.toThrow(/needs your yes/);
    expect(owner.needs).toBe("project made public: /w/secret");
    await expect(assertOwnerLoosens(before, next, { ...owner, confirmed: owner.needs })).resolves.toBeUndefined();
    await expect(assertOwnerLoosens(before, next, undefined)).resolves.toBeUndefined();
  });
});
