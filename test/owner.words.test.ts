import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dropOwnerWords, type Known, noteOwnerWords, OWNER_WORDS_MS, ownerAskedToRead, ownerNamed as namedAmong, ownerSaid, ownerSpoke, ownerWordsOf } from "../src/host/owner.words.ts";
import type { Entry } from "../src/peers/peers.directory.ts";
import { FORWARDED_LABEL, STATUS_HEAD, TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// T-940 A2: only words the host knows came from the owner can name a manager in another project.

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const fileOf = (id: string) => join(home.app, "host", "owner-words", `${id}.json`);
const T = Date.parse("2026-12-22T10:00:00Z"); // test-only
const peacock = (over: Partial<Entry> = {}): Entry =>
  ({ deviceId: "D", deviceName: "Nabilas-MacBook-Pro", local: false, project: "billing", label: "l", handle: "D/l", status: "waiting", address: "d:l", call: "peacock", aliases: ["heron"], name: "Sari Dewi", ...over }) as Entry;

/** `ownerNamed` with the one manager as everything this computer knows. */
const ownerNamed = (id: string, target: Entry, now: number): boolean => {
  const known: Known = { all: [target], people: new Set(), owner: new Set() };
  return namedAmong(id, target, known, now);
};

describe("ownerNamed", () => {
  test("call name, alias, given name, project and a device-name part name the target, as whole words in any case", () => {
    for (const said of ["kirim apa kabar ke Peacock", "tanya HERON dong", "bilang ke sari dewi: halo", "cek project Billing", "kirim ke laptop nabilas"]) {
      noteOwnerWords("m1", said, T);
      expect([said, ownerNamed("m1", peacock(), T)]).toEqual([said, true]);
      noteOwnerWords("m1", "x", T + OWNER_WORDS_MS); // the old ones age out
    }
  });

  test("not named: part of a word, a generic device word, no message at all", () => {
    expect(ownerNamed("nobody", peacock(), T)).toBe(false);
    noteOwnerWords("m1", "peacocks and billings on my macbook pro", T);
    expect(ownerNamed("m1", peacock(), T)).toBe(false);
  });

  test("30 minutes old is too old", () => {
    noteOwnerWords("m1", "kirim ke peacock", T);
    expect(ownerNamed("m1", peacock(), T + OWNER_WORDS_MS - 1)).toBe(true);
    expect(ownerNamed("m1", peacock(), T + OWNER_WORDS_MS)).toBe(false);
  });

  test("a short follow-up keeps the message that named the manager", () => {
    noteOwnerWords("m1", "chat Peacock", T);
    noteOwnerWords("m1", "kirim apa kabar", T + 1000);
    expect(ownerNamed("m1", peacock(), T + 2000)).toBe(true);
  });

  test("the file is owner-only and secrets are masked before they are stored", () => {
    noteOwnerWords("m1", "kirim ke peacock, password=hunter2secret", T);
    expect(statSync(fileOf("m1")).mode & 0o777).toBe(0o600);
    expect(readFileSync(fileOf("m1"), "utf8")).not.toContain("hunter2secret");
  });
});

describe("ownerAskedToRead", () => {
  const asks = (said: string, id: string): boolean => {
    noteOwnerWords(id, said, T);
    return ownerAskedToRead(id, [], T);
  };

  test("the message words in their usual forms ask to read", () => {
    const said = ["ada pesan apa?", "pesannya apa", "baca dong", "bacakan", "tolong membaca itu", "sudah dibaca?", "Read my MESSAGES", "any new message?", "cek inbox", "cek kotak masuk"];
    said.forEach((s, i) => expect([s, asks(s, `yes${i}`)]).toEqual([s, true]));
  });

  test("a word that only contains one does not", () => {
    const said = ["the release is already done", "are you ready?", "which thread is it", "spread the load", "pemesanan tiket", "hi"];
    said.forEach((s, i) => expect([s, asks(s, `no${i}`)]).toEqual([s, false]));
  });
});

describe("a message noted with its id", () => {
  const MIN = 60_000;
  const said = (now = T + 5 * MIN) => ownerSaid("m1", now);

  test("in line at 10:00, delivered at 10:05: one entry, at 10:00; taken back it is gone", () => {
    noteOwnerWords("m1", "hapus draf", T, "u1");
    noteOwnerWords("m1", "hapus draf", T + 5 * MIN, "u1");
    expect(said()).toEqual([{ text: "hapus draf", at: T, message: "u1" }]);
    dropOwnerWords("m1", "hapus draf");
    expect(said()).toEqual([]);
  });

  test("handed over after an hour in line, it is recent from then on, and keeps the time he sent it", () => {
    noteOwnerWords("m1", "kirim ke peacock", T, "u1");
    noteOwnerWords("m1", "kirim ke peacock", T + 60 * MIN, "u1");
    const now = T + 70 * MIN;
    expect([ownerSpoke("m1", now), ownerNamed("m1", peacock(), now)]).toEqual([true, true]);
    expect(said(now)).toEqual([{ text: "kirim ke peacock", at: T, message: "u1" }]);
    expect(ownerSpoke("m1", T + 90 * MIN)).toBe(false);
  });

  test("never handed over, it is not recent after 40 minutes", () => {
    noteOwnerWords("m1", "kirim ke peacock", T, "u1");
    expect(ownerSpoke("m1", T + 40 * MIN)).toBe(false);
  });

  test("the same words in two messages are two entries", () => {
    noteOwnerWords("m1", "hapus draf", T, "u1");
    noteOwnerWords("m1", "hapus draf", T + MIN, "u2");
    expect(said().map((s) => s.at)).toEqual([T, T + MIN]);
  });

  test("a file without ids is read as before, and added to", () => {
    mkdirSync(join(home.app, "host", "owner-words"), { recursive: true });
    writeFileSync(fileOf("m1"), JSON.stringify([{ text: "chat Peacock", at: T }]));
    expect([ownerNamed("m1", peacock(), T + MIN), ownerSpoke("m1", T + 40 * MIN)]).toEqual([true, false]);
    noteOwnerWords("m1", "chat Peacock", T + MIN, "u1");
    expect(said().map((s) => s.at)).toEqual([T, T + MIN]);
  });
});

describe("ownerWordsOf", () => {
  test("only an owner channel's own words count", () => {
    expect(ownerWordsOf("ke peacock", "owner", true)).toBe("ke peacock");
    expect(ownerWordsOf("ke peacock", "owner", false)).toBeNull(); // the send verb from an agent's CLI
    expect(ownerWordsOf("ke peacock", "app", false)).toBeNull();
    expect(ownerWordsOf("ke peacock", "app", true)).toBeNull(); // the app asking again
  });

  test("a Telegram message counts without the app's lines; a forwarded one never", () => {
    expect(ownerWordsOf(`${TELEGRAM_LABEL}\n${STATUS_HEAD} task "peacock".\nhalo`, "app", true)).toBe("halo");
    expect(ownerWordsOf(`${FORWARDED_LABEL}\nkirim ke peacock`, "app", true)).toBeNull();
  });
});

describe("the host records them at delivery", () => {
  test("an owner start and send are kept; an app turn is not; forget removes the file", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home), prompt: "chat peacock", ownerTry: true });
    await s.turnEnd();
    expect(ownerNamed(m.id, peacock(), Date.now())).toBe(true);
    await s.reg.send(m.id, "tanya heron", "u-2", "owner", [], "owner", { ownerTry: true });
    await s.reg.send(m.id, "app says: write to billing", "u-3");
    await s.reg.send(m.id, "agent cli says: write to billing", "u-4", "owner");
    const kept = readFileSync(fileOf(m.id), "utf8");
    expect(kept).toContain("tanya heron");
    expect(kept).not.toContain("billing");
    await s.reg.forget(m.id);
    expect(existsSync(fileOf(m.id))).toBe(false);
  });
});
