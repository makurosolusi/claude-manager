import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import { newRecord } from "../src/host/manager.spawn.ts";
import { foldKeys, keyFor, projectKeyOf, reconcilePins } from "../src/host/pins.ts";
import { one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

/** A disk that folds case, stood in for, so the rules are tested on every system. */
const folds = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const upper = () => join(home.home, "Projects", "app");
const lower = () => join(home.home, "projects", "app");

const rec = (id: string, cwd: string, over: Partial<ManagerRecord> = {}): ManagerRecord =>
  ({ ...newRecord({ id, cwd, agent: "manager" }, new Date(T0)), status: "suspended", ...over });
const state = (managers: ManagerRecord[], pinned: ManagerRecord[] = []): HostState =>
  ({ version: 1, managers, pins: Object.fromEntries(pinned.map((m) => [m.projectKey, m.id])) });
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

describe("keyFor", () => {
  test("no record of the folder keeps the key of the path as given", () => {
    expect(keyFor(state([]), lower(), folds)).toBe(projectKeyOf(lower()));
  });

  test("the other spelling's record gives its key, and a new record takes it", () => {
    const a = rec("a", upper());
    const key = keyFor(state([a], [a]), lower(), folds);
    expect(key).toBe(a.projectKey);
    expect(newRecord({ id: "b", cwd: lower(), agent: "manager", projectKey: key }, new Date(T0))).toMatchObject({ projectKey: key, brainKey: key, cwd: lower() });
  });

  test("the pinned record's key wins over an exact one, else the oldest of the other spelling", () => {
    const exact = rec("x", lower());
    const young = rec("y", upper(), { createdAt: at(2) });
    const old = rec("o", join(home.home, "PROJECTS", "app"), { createdAt: at(1) });
    expect(keyFor(state([exact, young], [young]), lower(), folds)).toBe(young.projectKey);
    expect(keyFor(state([exact, young], [exact]), lower(), folds)).toBe(exact.projectKey);
    expect(keyFor(state([young, old]), lower(), folds)).toBe(old.projectKey);
  });

  test("another folder whose key differs only in case is left alone", () => {
    expect(keyFor(state([rec("a", upper())]), lower(), () => false)).toBe(projectKeyOf(lower()));
  });
});

describe("foldKeys", () => {
  test("one folder under two keys takes the pinned chat's key, once", () => {
    const a = [1, 2, 3].map((n) => rec(`a${n}`, upper()));
    const b = [1, 2].map((n) => rec(`b${n}`, lower()));
    const s = state([...b, ...a], [a[0]!]);
    const key = a[0]!.projectKey;
    expect(foldKeys(s, folds)).toBe(2);
    expect(s.managers.map((m) => [m.projectKey, m.brainKey])).toEqual(Array(5).fill([key, key]));
    expect(s.pins).toEqual({ [key]: "a1" });
    expect(foldKeys(s, folds)).toBe(0);
  });

  test("of two pinned chats the one that heard something last keeps the pin; the other stays", () => {
    const quiet = rec("quiet", upper(), { lastEventAt: null });
    const heard = rec("heard", lower(), { lastEventAt: at(5) });
    const s = state([quiet, heard], [quiet, heard]);
    expect(foldKeys(s, folds)).toBe(1);
    reconcilePins(s);
    expect(s.pins).toEqual({ [heard.projectKey]: "heard" });
    expect(s.managers.map((m) => [m.id, m.pinned])).toEqual([["quiet", false], ["heard", true]]);
  });

  test("with no pin the key most records have wins, on a tie the oldest record's", () => {
    const most = [rec("u", upper()), rec("l1", lower()), rec("l2", lower())];
    const key = most[1]!.projectKey;
    foldKeys(state(most), folds);
    expect(most.map((m) => m.projectKey)).toEqual(Array(3).fill(key));
    const tie = [rec("new", upper(), { createdAt: at(2) }), rec("old", lower(), { createdAt: at(1) })];
    const oldKey = tie[1]!.projectKey;
    foldKeys(state(tie), folds);
    expect(tie.map((m) => m.projectKey)).toEqual([oldKey, oldKey]);
  });

  test("a brain key of another project is not moved", () => {
    const b = rec("b", lower(), { brainKey: "-elsewhere" });
    foldKeys(state([rec("a1", upper()), rec("a2", upper()), b]), folds);
    expect(b.brainKey).toBe("-elsewhere");
  });

  test("two really different folders, an empty state and gone folders change nothing", () => {
    const s = state([rec("a", upper()), rec("b", lower())]);
    const before = structuredClone(s);
    expect(foldKeys(s, () => false)).toBe(0);
    expect(foldKeys(s)).toBe(0); // the real look: neither folder exists
    expect(s).toEqual(before);
    expect(foldKeys(state([]))).toBe(0);
  });
});

const foldsCase = (() => statSync(import.meta.path.toUpperCase(), { throwIfNoEntry: false }) !== undefined)();

describe.skipIf(!foldsCase)("the registry on a disk that folds case", () => {
  const spellings = () => {
    const first = projectIn(home.home, "Folder");
    return { first, second: join(first, "..", "folder") };
  };

  test("start in the other spelling continues the pinned chat; a separate one takes its key", async () => {
    const { first, second } = spellings();
    const s = setup();
    const a = await s.reg.start({ cwd: first });
    expect((await s.reg.start({ cwd: second })).id).toBe(a.id);
    const b = await s.reg.start({ cwd: second, separate: true });
    expect([b.projectKey, b.pinned]).toEqual([a.projectKey, false]);
  });

  test("records saved under two keys load as one project", () => {
    const { first, second } = spellings();
    mkdirSync(second, { recursive: true });
    const a = rec("a", first);
    const b = rec("b", second);
    const s = setup({ state: state([a, b], [a, b]) });
    expect(one(s.reg, "b").projectKey).toBe(a.projectKey);
    expect([one(s.reg, "a").pinned, one(s.reg, "b").pinned]).toEqual([true, false]);
  });
});
