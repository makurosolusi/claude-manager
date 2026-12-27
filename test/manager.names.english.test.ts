import { describe, expect, test } from "bun:test";
import { ANIMALS, ANIMALS_EN, assignCallName, CALL_NAME_RE, setCallName } from "../src/host/manager.animals.ts";
import { ID_TO_EN } from "../src/host/manager.animals.en.ts";
import { migrateCallNamesToEnglish } from "../src/host/manager.callname.migrate.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { resolveEntry, type Entry } from "../src/peers/peers.directory.ts";
import { FRUIT_NAMES, FRUIT_NAMES_EN, pickName } from "../src/web/lib/terminal.names.ts";

const rec = (id: string, createdAt: string, over: Partial<ManagerRecord> = {}) => ({ id, cwd: "/w/shop", createdAt, restarts: [], ...over }) as unknown as ManagerRecord;

describe("English pools", () => {
  test("100+ distinct lowercase single-word animals, valid call names with emoji", () => {
    expect(ANIMALS_EN.length).toBeGreaterThanOrEqual(100);
    expect(new Set(ANIMALS_EN.map((a) => a.id)).size).toBe(ANIMALS_EN.length);
    for (const a of ANIMALS_EN) {
      expect(CALL_NAME_RE.test(a.id)).toBe(true);
      expect(a.emoji.length).toBeGreaterThan(0);
    }
    for (const w of ["parrot", "octopus", "goat", "eagle", "otter"]) expect(ANIMALS_EN.some((a) => a.id === w)).toBe(true);
  });
  test("every translation points into the English pool", () => {
    for (const [id, en] of Object.entries(ID_TO_EN)) {
      expect(ANIMALS.some((a) => a.id === id)).toBe(true);
      expect(ANIMALS_EN.some((a) => a.id === en)).toBe(true);
    }
  });
  test("35+ distinct English fruits, mango first", () => {
    expect(FRUIT_NAMES_EN.length).toBeGreaterThanOrEqual(35);
    expect(new Set(FRUIT_NAMES_EN).size).toBe(FRUIT_NAMES_EN.length);
    expect(pickName([])).toBe("mango");
    expect(pickName(["mango"], "en")).toBe("rambutan");
  });
  test("nameStyle id picks the Indonesian pools; the default setting is people", () => {
    expect(MANAGERS_DEFAULTS.nameStyle).toBe("people");
    expect(pickName([], "id")).toBe(FRUIT_NAMES[0]);
    const en = rec("a", "2026-01-01"), id = rec("a", "2026-01-01");
    assignCallName(en, [en]);
    assignCallName(id, [id], "id");
    expect(ANIMALS_EN.some((a) => a.id === en.callName)).toBe(true);
    expect(ANIMALS.some((a) => a.id === id.callName)).toBe(true);
    expect(id.callNameSource).toBe("auto");
  });
});

describe("migration to English call names", () => {
  test("auto Indonesian names become English, the old one kept as an alias; owner names stay", () => {
    const ms = [
      rec("a", "2026-01-01", { callName: "beo", animal: "beo" }),
      rec("b", "2026-01-02", { callName: "gurita", animal: "gurita" }),
      rec("c", "2026-01-03", { callName: "boss", animal: "kambing" }),
      rec("d", "2026-01-04", { callName: "kambing", animal: "kambing", callNameSource: "owner" }),
      rec("e", "2026-01-05", { callName: "dugong-2", animal: "dugong" }),
      rec("f", "2026-01-06", { callName: "zebra", animal: "zebra" }),
    ];
    expect(migrateCallNamesToEnglish(ms)).toBe(5);
    expect(ms[0]).toMatchObject({ callName: "parrot", animal: "parrot", aliases: ["beo"], callNameSource: "auto" });
    expect(ms[1]).toMatchObject({ callName: "octopus", aliases: ["gurita"] });
    expect(ms[2]).toMatchObject({ callName: "boss", callNameSource: "owner" });
    expect(ms[2]!.aliases).toBeUndefined();
    expect(ms[3]).toMatchObject({ callName: "kambing", callNameSource: "owner" });
    expect(ANIMALS_EN.some((a) => a.id === ms[4]!.callName!.replace(/-\d+$/, ""))).toBe(true);
    expect(ms[4]!.aliases).toEqual(["dugong-2"]);
    expect(ms[5]).toMatchObject({ callName: "zebra", callNameSource: "auto" });
    expect(ms[5]!.aliases).toBeUndefined();
    expect(new Set(ms.map((m) => m.callName)).size).toBe(ms.length);
  });
  test("idempotent, and a name the host later picks from the Indonesian pool is not renamed", () => {
    const ms = [rec("a", "2026-01-01", { callName: "ular", animal: "ular" })];
    migrateCallNamesToEnglish(ms);
    const once = JSON.stringify(ms);
    expect(migrateCallNamesToEnglish(ms)).toBe(0);
    expect(JSON.stringify(ms)).toBe(once);
    const fresh = rec("n", "2026-02-01");
    assignCallName(fresh, [...ms, fresh], "id");
    const name = fresh.callName;
    migrateCallNamesToEnglish([...ms, fresh]);
    expect(fresh.callName).toBe(name);
  });
  test("a name taken by an owner-set record is skipped for the next free English one", () => {
    const ms = [rec("a", "2026-01-01", { callName: "goat", callNameSource: "owner" }), rec("b", "2026-01-02", { callName: "kambing", animal: "kambing" })];
    migrateCallNamesToEnglish(ms);
    expect(ms[1]!.callName).not.toBe("goat");
    expect(ms[1]!.aliases).toEqual(["kambing"]);
  });
  test("an owner rename is marked owner", () => {
    const a = rec("a", "2026-01-01");
    assignCallName(a, [a]);
    setCallName(a, [a], "chief");
    expect(a.callNameSource).toBe("owner");
  });
});

describe("alias resolution", () => {
  const entry = (over: Partial<Entry>): Entry => ({ deviceId: "d1", deviceName: "office", local: true, project: "shop", label: "office · shop", handle: "d1/shop", status: "idle", address: "office:shop", ...over });
  test("a call address with the old name finds the renamed manager; a current name wins", () => {
    const all = [entry({ call: "parrot", aliases: ["beo"] }), entry({ handle: "d1/x", label: "office · x", project: "x", address: "office:x", call: "beo" })];
    expect(resolveEntry(all, "beo@shop").handle).toBe("d1/shop");
    expect(resolveEntry(all, "beo").handle).toBe("d1/x"); // the manager now called beo
    expect(resolveEntry([all[0]!], "beo").handle).toBe("d1/shop");
    expect(resolveEntry([all[0]!], "parrot").handle).toBe("d1/shop");
  });
});
