import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { assignCallName, setCallName } from "../src/host/manager.animals.ts";
import { nameAvoid, peopleWords } from "../src/host/manager.name.avoid.ts";
import { AGENT_NAMES, NO_AVOID } from "../src/host/manager.name.rules.ts";
import { PEOPLE, pickPerson } from "../src/host/manager.people.ts";
import { noteOwnerWords, ownerAskedToRead, ownerNamed } from "../src/host/owner.words.ts";
import { assertSameProject } from "../src/peers/peers.chat.actions.ts";
import type { LocalManager } from "../src/peers/peers.chat.types.ts";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { openPeersDb } from "../src/peers/peers.db.ts";
import { cacheDirectory, resolveEntry, type Entry } from "../src/peers/peers.directory.ts";
import { formatCallAddress } from "../src/peers/peers.handle.ts";
import { useTempHome } from "./test.home.ts";

// T-1967: a manager's name reaches the manager that was meant, or is refused with help.

useTempHome();
const T = Date.parse("2026-12-27T10:00:00Z"); // test-only

const entry = (call: string, project: string, device = "office", over: Partial<Entry> = {}): Entry =>
  ({ deviceId: device, deviceName: device, local: device === "office", project, label: `${project}-${call}`, handle: `${device}/${project}-${call}`, status: "waiting", address: `${device}:${project}-${call}`, call, callAddress: formatCallAddress(call, project, device), ...over }) as Entry;
const asker = entry("rusa", "toko");

describe("sending by name", () => {
  const annisa = entry("annisa", "toko");
  const bayu = entry("bayu", "web", "office", { task: "Pindah server" });

  test("part of a name is refused and names the likely manager", () => {
    expect(() => resolveEntry([annisa, asker], "nisa", asker.handle)).toThrow(/no manager "nisa".*Maybe: annisa@toko\.office/s);
  });

  test("part of a task text never picks a manager", () => {
    expect(() => resolveEntry([bayu, asker], "indah", asker.handle)).toThrow(/no manager "indah"/);
  });

  test("a name here in another project and on the laptop is refused with both addresses and tasks", () => {
    const here = entry("lena", "web", "office", { task: "Halaman depan" });
    const away = entry("lena", "shop", "laptop", { task: "Kasir" });
    const send = () => resolveEntry([here, away, asker], "lena", asker.handle);
    expect(send).toThrow(/lena@web\.office \(on: Halaman depan\)/);
    expect(send).toThrow(/lena@shop\.laptop \(on: Kasir\)/);
  });

  test("the asker's own project here wins over the laptop", () => {
    const own = entry("lena", "toko");
    expect(resolveEntry([entry("lena", "shop", "laptop"), own, asker], "lena", asker.handle)).toBe(own);
  });

  test("the one manager with a name, or with a former name, is reached", () => {
    const lena = entry("lena", "web", "laptop", { aliases: ["sapi"] });
    expect(resolveEntry([lena, asker], "Lena", asker.handle)).toBe(lena);
    expect(resolveEntry([lena, asker], "sapi", asker.handle)).toBe(lena);
  });
});

describe("the owner's words", () => {
  let n = 0;
  const opens = (said: string, target: Entry, all: Entry[] = [target], owner: string[] = []): boolean => {
    const id = `gate${++n}`;
    noteOwnerWords(id, said, T);
    return ownerNamed(id, target, { all, people: new Set(owner), owner: new Set(owner) }, T);
  };
  const indah = entry("indah", "web");
  const april = entry("april", "web");

  test("an ordinary word does not open the gate", () => {
    expect(opens("buat tampilan yang indah", indah)).toBe(false);
    expect(opens("bulan April", april)).toBe(false);
  });

  test("@name, or the name with its project, does", () => {
    expect(opens("tanya @Indah", indah)).toBe(true);
    const shop = entry("indah", "toko");
    expect(opens("tanya Indah di proyek toko", shop, [shop, entry("indah", "web", "laptop")])).toBe(true);
  });

  test("a name one manager has opens; a name two have does not", () => {
    const one = entry("lena", "web");
    const two = entry("lena", "shop", "laptop");
    expect(opens("tanya Lena", one)).toBe(true);
    expect(opens("tanya Lena", one, [one, two])).toBe(false);
  });

  test("the owner's own name does not name a manager", () => {
    expect(opens("Malik setuju", entry("malik", "web"), undefined, ["malik"])).toBe(false);
  });

  test("an ordinary word as a manager name does not count as asking to read", () => {
    noteOwnerWords("read1", "buat tampilan yang indah", T);
    expect(ownerAskedToRead("read1", ["indah"], T)).toBe(false);
    noteOwnerWords("read2", "baca pesan", T);
    expect(ownerAskedToRead("read2", [], T)).toBe(true);
  });

  test("the refusal for a name two managers have lists both", () => {
    const here: LocalManager[] = [{ id: "m1", label: "toko-rusa", project: "toko", status: "waiting" }, { id: "c1", label: "central", project: "central", status: "waiting" }];
    const records = [{ id: "m1", projectKey: "toko", cwd: "/w/toko" }, { id: "c1", projectKey: "central", cwd: "/w/c", central: true }] as unknown as ManagerRecord[];
    const all = [entry("lena", "web"), entry("lena", "shop", "laptop")];
    noteOwnerWords("m1", "tanya Lena");
    const open = () => assertSameProject("office", here, { handle: "office/toko-rusa", name: "rusa" }, [all[0]!], { all, people: new Set(), owner: new Set() }, () => records);
    expect(open).toThrow(/lena@web\.office, lena@shop\.laptop/);
  });
});

const rec = (id: string, over: Partial<ManagerRecord> = {}) => ({ id, cwd: "/w/shop", createdAt: "2026-01-01T00:00:00Z", restarts: [], ...over }) as unknown as ManagerRecord;
const config = (text: string) => {
  mkdirSync(appDir(), { recursive: true });
  writeFileSync(join(appDir(), "config.json"), text);
};

describe("new automatic names", () => {
  let lines: string[];
  beforeEach(() => {
    lines = [];
    config(JSON.stringify({ ownerName: "Malik" }));
    const db = openPeersDb();
    saveContact(db, { deviceId: "LAPTOP0000000000", name: "Lena", signPub: "s", boxPub: "b", trust: "contact" });
    cacheDirectory(db, "LAPTOP0000000000", { device: { id: "LAPTOP0000000000", name: "Lena", user: "u" }, projects: [{ project: "site", managers: [{ handle: "LAPTOP0000000000/h", label: "h", call: "bayu", status: "waiting" }] }] });
    db.close();
  });
  afterEach(() => config("{}"));

  const picks = (taken: Set<string>) => {
    const avoid = nameAvoid((l) => lines.push(l));
    return Array.from({ length: 200 }, (_, i) => pickPerson(`seed${i}`, taken, avoid));
  };

  test("never the owner's, a linked person's or an agent's; not a linked or close name while others are free", () => {
    const got = picks(new Set(["annisa"]));
    for (const bad of ["malik", "lena", "annisa", "bayu", "nisa", "ayu", ...AGENT_NAMES]) expect(got).not.toContain(bad);
    expect(lines).toEqual([]);
  });

  test("with every name taken it still gets a unique, never a reserved one", () => {
    const others = PEOPLE.map((p, i) => rec(`t${i}`, { callName: p }));
    const next = rec("next");
    assignCallName(next, [...others, next], "people", nameAvoid((l) => lines.push(l)));
    expect(others.map((m) => m.callName)).not.toContain(next.callName);
    expect(next.callName).toMatch(/-2$/);
    expect(next.callName).not.toMatch(/^(malik|lena)-/);
  });

  test("an unreadable config still gives a name, with one log line", () => {
    config("{not json");
    const avoid = nameAvoid((l) => lines.push(l));
    expect(pickPerson("seed", new Set(), avoid)).toBeTruthy();
    expect(lines).toHaveLength(1);
    const db = openPeersDb();
    expect(peopleWords(db)).toBeNull();
    db.close();
  });
});

describe("renaming", () => {
  test("another manager's former name is refused; his own is fine", () => {
    const me = rec("a", { callName: "rina", aliases: ["sapi"] });
    const other = rec("b", { callName: "tono", aliases: ["kambing"] });
    expect(() => setCallName(me, [me, other], "kambing", undefined, "people", NO_AVOID)).toThrow(/kambing/);
    setCallName(me, [me, other], "sapi", undefined, "people", NO_AVOID);
    expect(me.callName).toBe("sapi");
  });
});
