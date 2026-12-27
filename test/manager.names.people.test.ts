import { describe, expect, test } from "bun:test";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ALL_ANIMALS, ANIMALS, ANIMALS_EN, assignCallName, backfillCallNames, setCallName } from "../src/host/manager.animals.ts";
import { migrateCallNamesToPeople } from "../src/host/manager.callname.migrate.ts";
import { identityLine } from "../src/host/manager.label.ts";
import { PEOPLE, personName, personOf } from "../src/host/manager.people.ts";
import { resolveEntry, type Entry } from "../src/peers/peers.directory.ts";
import { FRUIT_NAMES_EN, pickName } from "../src/web/lib/terminal.names.ts";

const rec = (id: string, createdAt: string, over: Partial<ManagerRecord> = {}) => ({ id, cwd: "/w/shop", createdAt, restarts: [], ...over }) as unknown as ManagerRecord;

describe("a call name as read", () => {
  test("starts with a capital; one that has a capital, or none at all, stays as it is", () => {
    expect(["surya", "lena-2", "peacock", "Central", "mcKay", "SURYA", ""].map(personName)).toEqual(["Surya", "Lena-2", "Peacock", "Central", "mcKay", "SURYA", ""]);
  });

  test("the identity line names the manager with a capital and keeps the address as stored", () => {
    expect(identityLine({ callName: "surya", aliases: ["budi"], cwd: "/w/shop" }, "office")).toBe("You are Surya (surya@shop), formerly Budi, machine office, project shop.");
  });

  test("any case the name is typed in finds the same manager", () => {
    const e = { deviceId: "d", deviceName: "office", local: true, project: "shop", label: "office · shop", handle: "d/shop", call: "surya", callAddress: "surya@shop.office", status: "waiting", address: "office:shop" } as Entry;
    for (const spec of ["surya", "Surya", "SURYA", "Surya@shop"]) expect(resolveEntry([e], spec)).toBe(e);
  });
});

describe("people's names", () => {
  test("100 distinct names, none an animal; the default setting is people", () => {
    expect(PEOPLE.length).toBe(100);
    expect(new Set(PEOPLE).size).toBe(100);
    expect(PEOPLE.filter((n) => ALL_ANIMALS.some((a) => a.id === n))).toEqual([]);
    expect(PEOPLE.slice(0, 4)).toEqual(["malik", "lena", "fahmi", "lisa"]);
    expect(MANAGERS_DEFAULTS.nameStyle).toBe("people");
  });

  test("a new manager gets a name nobody has as call name or former name; the face holds the same", () => {
    const first = rec("a", "2026-01-01");
    assignCallName(first, [first], "people");
    expect(PEOPLE).toContain(first.callName!);
    expect(first).toMatchObject({ animal: first.callName, callNameSource: "auto" });
    for (const taken of [{ callName: first.callName }, { callName: "boss", aliases: [first.callName!] }]) {
      const again = rec("a", "2026-01-02");
      assignCallName(again, [rec("b", "2026-01-01", taken), again], "people");
      expect(PEOPLE).toContain(again.callName!);
      expect(again.callName).not.toBe(first.callName);
    }
  });

  test("with all 100 taken the next is malik-2", () => {
    const full = PEOPLE.map((n, i) => rec(`t${i}`, "2026-01-01", { callName: n }));
    const next = rec("x", "2026-02-01");
    assignCallName(next, [...full, next], "people");
    expect(next).toMatchObject({ callName: "malik-2", animal: "malik" });
  });

  test("a reset gives a person's name", () => {
    const a = rec("a", "2026-01-01", { callName: "boss", animal: "cat", callNameSource: "owner" });
    setCallName(a, [a], null, undefined, "people");
    expect(PEOPLE).toContain(a.callName!);
    expect(a.callNameSource).toBe("auto");
  });

  test("the chat that goes on takes the name, the face and the former names", () => {
    const old = rec("a", "2026-01-01", { callName: "lena", animal: "lena", callNameSource: "auto", aliases: ["parrot"] });
    const next = rec("b", "2026-01-02", { callName: "jun", animal: "jun", callNameSource: "auto" });
    setCallName(next, [old, next], "lena", old, "people");
    expect(next).toMatchObject({ callName: "lena", animal: "lena", aliases: ["parrot"] });
    expect(old.callName).toBe("lena-old");
    expect(old.aliases).toBeUndefined();
  });

  test("en and id keep giving animals; terminals keep English fruit with people", () => {
    for (const [style, pool] of [["en", ANIMALS_EN], ["id", ANIMALS]] as const) {
      const a = rec("a", "2026-01-01");
      assignCallName(a, [a], style);
      expect(pool.some((x) => x.id === a.callName)).toBe(true);
    }
    expect(pickName([], "people")).toBe(FRUIT_NAMES_EN[0]);
  });

  test("a record with a person's name and no face gets that face", () => {
    const a = rec("a", "2026-01-01", { callName: "lena-2" });
    backfillCallNames([a], "people");
    expect(a.animal).toBe("lena");
  });
});

describe("the one-time move to people", () => {
  const start = () => [
    // listed newest first: the move goes by age
    rec("e", "2026-01-05", { callName: "boss", animal: "cat", callNameSource: "owner" }),
    rec("c", "2026-01-03", { callName: "budi", animal: "goat", callNameSource: "owner" }),
    rec("b", "2026-01-02", { callName: "owl-2", animal: "owl", callNameSource: "auto" }),
    rec("a", "2026-01-01", { callName: "parrot", animal: "parrot", callNameSource: "auto" }),
  ];

  test("automatic animal names become people's names, the owner's stay, and a second run changes nothing", () => {
    const ms = start();
    expect(migrateCallNamesToPeople(ms)).toBe(4);
    const [boss, budi, owl, parrot] = ms;
    for (const [m, old] of [[parrot!, "parrot"], [owl!, "owl-2"]] as const) {
      expect(PEOPLE).toContain(m.callName!);
      expect(m.callName).not.toBe("budi");
      expect(m).toMatchObject({ animal: m.callName, aliases: [old], callNameSource: "auto" });
    }
    expect(budi).toMatchObject({ callName: "budi", animal: "budi", callNameSource: "owner" });
    expect(boss).toMatchObject({ callName: "boss", animal: personOf("e"), callNameSource: "owner" });
    expect(boss!.aliases).toBeUndefined();
    expect(new Set(ms.map((m) => m.callName)).size).toBe(4);
    const once = JSON.stringify(ms);
    expect(migrateCallNamesToPeople(ms)).toBe(0);
    expect(JSON.stringify(ms)).toBe(once);
  });

  test("the oldest record gets its own person first", () => {
    const newer = rec("a", "2026-01-02", { callName: "owl", callNameSource: "auto" });
    const older = rec("a", "2026-01-01", { callName: "parrot", callNameSource: "auto" });
    migrateCallNamesToPeople([newer, older]);
    expect(older.callName).toBe(personOf("a"));
    expect(newer.callName).not.toBe(personOf("a"));
  });

  test("a record from before the English move keeps only the name it really had", () => {
    const ms = [rec("a", "2026-01-01", { callName: "kambing", animal: "kambing" }), rec("b", "2026-01-02", { callName: "chief" })];
    migrateCallNamesToPeople(ms);
    expect(PEOPLE).toContain(ms[0]!.callName!);
    expect(ms[0]!.aliases).toEqual(["kambing"]);
    expect(ms[1]).toMatchObject({ callName: "chief", callNameSource: "owner", animal: personOf("b") });
  });

  test("the former name still finds the manager; a current name wins", () => {
    const ms = [rec("a", "2026-01-01", { callName: "parrot", callNameSource: "auto" })];
    migrateCallNamesToPeople(ms);
    const entry = (over: Partial<Entry>): Entry => ({ deviceId: "d1", deviceName: "office", local: false, project: "shop", label: "office · shop", handle: "d1/shop", status: "idle", address: "office:shop", ...over });
    const moved = entry({ call: ms[0]!.callName!, aliases: ms[0]!.aliases! });
    expect(resolveEntry([moved], "parrot").handle).toBe("d1/shop");
    expect(resolveEntry([moved, entry({ handle: "d1/x", label: "office · x", project: "x", address: "office:x", call: "parrot" })], "parrot").handle).toBe("d1/x");
  });

  test("the chat is told its new name, with the former one once", () => {
    const line = identityLine({ callName: "lena", aliases: ["beo", "parrot"], cwd: "/w/shop" }, "office");
    expect(line).toBe("You are Lena (lena@shop), formerly Parrot, machine office, project shop.");
  });
});
