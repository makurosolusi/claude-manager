import { afterEach, expect, test } from "bun:test";
import { PERSONAS } from "../src/roles/roles.persona.ts";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import { assignSlots, MANAGER_NAMES, namesAreFree, setDivisionOrder } from "../src/web/lib/division.persona.ts";

afterEach(() => setDivisionOrder([]));
const ids = (n: number) => Array.from({ length: n }, (_, i) => `team-${i}`);

test("Default is always Max; the curated names never reuse a preset agent's nickname", () => {
  for (const id of ["default", "manager", "main"]) expect(managerPersona(id)).toMatchObject({ nickname: "Max", icon: null });
  expect(namesAreFree()).toBe(true);
  expect(MANAGER_NAMES.length).toBeGreaterThanOrEqual(24);
  for (const n of MANAGER_NAMES) expect(Object.values(PERSONAS).map((p) => p.nickname)).not.toContain(n);
});

test("30 divisions get 30 different names and 30 different faces, none of them Max", () => {
  setDivisionOrder(ids(30));
  const all = ids(30).map((id) => managerPersona(id));
  expect(new Set(all.map((p) => p.nickname)).size).toBe(30);
  expect(new Set(all.map((p) => p.icon)).size).toBe(30);
  expect(all.some((p) => p.nickname === "Max")).toBe(false);
  // The first 24 come from the curated list; only an overflow repeats a name with a number.
  expect(all.filter((p) => (MANAGER_NAMES as readonly string[]).includes(p.nickname))).toHaveLength(24);
});

test("stable across calls, and adding a division never renames an existing one", () => {
  setDivisionOrder(["frontend", "backend", "docs"]);
  const before = ["frontend", "backend", "docs"].map((id) => managerPersona(id));
  expect(["frontend", "backend", "docs"].map((id) => managerPersona(`${id}-manager`))).toEqual(before);
  setDivisionOrder(["frontend", "backend", "docs", "security", "rnd", "ops-release"]);
  expect(["frontend", "backend", "docs"].map((id) => managerPersona(id))).toEqual(before);
  const slots = assignSlots(ids(10));
  for (let n = 11; n <= 30; n++) {
    const grown = assignSlots(ids(n));
    for (const [id, slot] of slots) expect([id, grown.get(id)]).toEqual([id, slot]);
  }
});
