import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ALL_ANIMALS, ANIMALS, ANIMALS_EN, assignCallName, backfillCallNames, CALL_NAME_RE, pickAnimal, setCallName, slugCall, uniqueCall } from "../src/host/manager.animals.ts";
import { backfillLabels, identityLine } from "../src/host/manager.label.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { termSetup } from "./manager.terminal.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  for (const r of regs.splice(0)) await r.stopAll();
});

// test-only fixtures
const rec = (id: string, createdAt: string, over: Partial<ManagerRecord> = {}) => ({ id, cwd: "/w/shop", createdAt, restarts: [], ...over }) as unknown as ManagerRecord;
const many = (n: number) => Array.from({ length: n }, (_, i) => rec(`m${String(i).padStart(3, "0")}`, `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z`));

describe("the animal pool", () => {
  test("about 100 distinct animals, each a valid call name with an emoji and a hue", () => {
    expect(ANIMALS.length).toBeGreaterThanOrEqual(100);
    expect(new Set(ANIMALS.map((a) => a.id)).size).toBe(ANIMALS_EN.length);
    for (const a of ANIMALS) {
      expect(CALL_NAME_RE.test(a.id)).toBe(true);
      expect(a.emoji.length).toBeGreaterThan(0);
      expect(a.hue).toBeGreaterThanOrEqual(0);
      expect(a.hue).toBeLessThan(360);
    }
  });

  test("pickAnimal is deterministic per seed and skips taken names", () => {
    const first = pickAnimal("session-1");
    expect(pickAnimal("session-1")).toEqual(first);
    const next = pickAnimal("session-1", new Set([first.id]));
    expect(next.id).not.toBe(first.id);
    expect(pickAnimal("session-1", new Set([first.id]))).toEqual(next);
  });

  test("slugCall lowercases and cleans, and refuses what cannot be a call name", () => {
    expect(slugCall("  Kambing Gunung ")).toBe("kambing-gunung");
    expect(slugCall("Ayam_2")).toBe("ayam-2");
    expect([slugCall("x"), slugCall("9lives"), slugCall("!!"), slugCall("a".repeat(30))]).toEqual([null, null, null, null]);
  });

  test("uniqueCall adds -2, -3 only when the name is taken", () => {
    expect(uniqueCall("kambing", new Set())).toBe("kambing");
    expect(uniqueCall("kambing", new Set(["kambing"]))).toBe("kambing-2");
    expect(uniqueCall("kambing", new Set(["kambing", "kambing-2"]))).toBe("kambing-3");
  });
});

describe("assigning call names", () => {
  test("every record on the device gets its own name; the same records always get the same names", () => {
    const a = many(40), b = many(40);
    backfillCallNames(a);
    backfillCallNames(b);
    expect(new Set(a.map((m) => m.callName)).size).toBe(40);
    expect(a.map((m) => m.callName)).toEqual(b.map((m) => m.callName));
    expect(a.every((m) => ALL_ANIMALS.some((x) => x.id === m.animal))).toBe(true);
  });

  test("once the pool is used up the next manager repeats an animal with the -2 suffix", () => {
    const ms = many(ANIMALS_EN.length);
    backfillCallNames(ms);
    expect(new Set(ms.map((m) => m.callName)).size).toBe(ANIMALS_EN.length);
    const extra = rec("zzz", "2027-01-01T00:00:00Z");
    assignCallName(extra, [...ms, extra]);
    expect(extra.callName).toMatch(/-2$/);
    expect(ms.some((m) => m.callName === extra.animal)).toBe(true);
    expect(CALL_NAME_RE.test(extra.callName!)).toBe(true);
  });

  test("the label backfill fills a manager made before call names, keeps one it has, and is idempotent", () => {
    const ms = [rec("b", "2026-02-01"), rec("a", "2026-01-01"), rec("c", "2026-03-01", { callName: "kept", animal: "kambing" })];
    backfillLabels(ms, "office");
    const names = ms.map((m) => m.callName);
    expect(names[2]).toBe("kept");
    expect(names.every((n) => !!n)).toBe(true);
    expect(new Set(names).size).toBe(3);
    backfillLabels(ms, "office");
    expect(ms.map((m) => m.callName)).toEqual(names);
  });

  test("a rename is validated and unique per device; null picks a new animal", () => {
    const [a, b] = [rec("a", "2026-01-01"), rec("b", "2026-01-02")];
    backfillCallNames([a, b]);
    setCallName(a, [a, b], "  Kambing-Biru ");
    expect(a.callName).toBe("kambing-biru");
    expect(() => setCallName(b, [a, b], "kambing-biru")).toThrow("taken");
    expect(() => setCallName(b, [a, b], "X")).toThrow("callName: use");
    setCallName(a, [a, b], "kambing-biru"); // its own name again is no clash
    setCallName(a, [a, b], null);
    expect(a.callName).toBe(a.animal);
    expect(a.callName).not.toBe(b.callName);
  });

  test("a donor keeps the name as \"-old\", unique and within 24 characters, with the same animal", () => {
    const long = "a".repeat(24);
    const ms = [rec("a", "2026-01-01"), rec("b", "2026-01-02"), rec("c", "2026-01-03"), rec("d", "2026-01-04")];
    const [a, b, c, d] = ms as [ManagerRecord, ManagerRecord, ManagerRecord, ManagerRecord];
    backfillCallNames(ms);
    setCallName(a, ms, "boss");
    const animal = a.animal;
    setCallName(b, ms, "boss", a);
    expect(a).toMatchObject({ callName: "boss-old", animal, callNameSource: "auto" });
    expect(b).toMatchObject({ callName: "boss", animal });
    setCallName(c, ms, "boss", b);
    expect([b.callName, c.callName]).toEqual(["boss-old-2", "boss"]);
    setCallName(c, ms, long);
    setCallName(d, ms, long, c);
    expect(c.callName).toBe(`${"a".repeat(20)}-old`);
    expect(CALL_NAME_RE.test(c.callName!)).toBe(true);
    expect(new Set(ms.map((m) => m.callName)).size).toBe(ms.length);
  });

  test("identityLine names the manager by call name and address", () => {
    expect(identityLine({ callName: "kambing", cwd: "/w/shop" }, "office")).toBe("You are kambing (kambing@shop), machine office, project shop.");
    expect(identityLine({ name: "Shopper", cwd: "/w/shop" }, "office")).toBe("You are Shopper, machine office, project shop.");
  });
});

describe("on a live registry", () => {
  test("a started manager gets a call name, the callname verb renames it, and recover new/brain carries it to the new session", async () => {
    mkdirSync(join(home.home, "p"), { recursive: true });
    const s = termSetup(regs, home.home);
    const cwd = realpathSync(join(home.home, "p"));
    const m = await s.reg.start({ cwd });
    expect(m.callName).toBeTruthy();
    expect(m.animal).toBe(m.callName);
    const handlers = buildHandlers({ registry: s.reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    const ctx = { conn: {}, push: () => undefined, onClose: () => undefined };
    const named = (await handlers.callname!({ managerId: m.id, name: "Bagong", by: "t" }, ctx)) as ManagerRecord;
    expect(named.callName).toBe("bagong");
    expect(() => handlers.callname!({ managerId: m.id, name: 5, by: "t" } as never, ctx)).toThrow("string or null");
    const fresh = (await handlers.recover!({ managerId: m.id, how: "new" }, ctx)) as ManagerRecord;
    expect(fresh.id).not.toBe(m.id);
    expect(fresh.callName).toBe("bagong");
    expect(fresh.animal).toBe(named.animal);
    const old = s.reg.status(m.id).manager;
    expect([old.callName, old.animal]).toEqual(["bagong-old", named.animal]); // names stay unique per device
  });
});
