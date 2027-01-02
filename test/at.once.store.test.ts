import { expect, test } from "bun:test";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtOnceStore } from "../src/server/at.once.store.ts";
import type { AtOnceItem } from "../src/voice/at.once.types.ts";

// The sentences kept for a reload. 12 is the case of the build plan.

const tempFile = () => join(mkdtempSync(join(tmpdir(), "cm-atonce-")), "at-once.json");
const item = (n: number, after = "u1"): AtOnceItem => ({ id: `i${n}`, after, text: `kalimat ${n}`, at: new Date(n * 1000).toISOString(), kind: "named" });

function store(file = tempFile()) {
  const logs: string[] = [];
  return { file, logs, s: createAtOnceStore({ file, log: (line) => logs.push(line) }) };
}

test("12: file mode 0600, the 51st drops the oldest, and it is there after a reload", () => {
  const { file, s } = store();
  for (let i = 1; i <= 51; i++) s.add("m1", item(i));
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(s.list("m1").map((x) => x.id)).toEqual(Array.from({ length: 50 }, (_, i) => `i${i + 2}`));
  expect(store(file).s.list("m1")).toEqual(s.list("m1"));
  s.add("m1", item(51));
  expect(s.list("m1")).toHaveLength(50);
});

test("12: at most 50 chats, the oldest goes", () => {
  const { s } = store();
  for (let i = 1; i <= 51; i++) s.add(`m${i}`, item(i));
  expect(s.list("m1")).toEqual([]);
  expect(s.list("m2")).toHaveLength(1);
});

test("12: drop removes all behind that message; on() hears add and drop until released", () => {
  const { s } = store();
  const heard: [string, string[]][] = [];
  const release = s.on((id, items) => heard.push([id, items.map((x) => x.id)]));
  s.add("m1", item(1));
  s.add("m1", item(2));
  s.add("m1", item(3, "u2"));
  s.drop("m1", "u1");
  s.drop("m1", "u1");
  expect(s.list("m1").map((x) => x.id)).toEqual(["i3"]);
  expect(heard).toEqual([["m1", ["i1"]], ["m1", ["i1", "i2"]], ["m1", ["i1", "i2", "i3"]], ["m1", ["i3"]]]);
  release();
  s.add("m1", item(4));
  expect(heard).toHaveLength(4);
});

test("12: a broken file starts empty and logs the error's code, never the text", () => {
  const file = tempFile();
  writeFileSync(file, '{"m1": [rahasia');
  const { s, logs } = store(file);
  expect(s.list("m1")).toEqual([]);
  expect(logs).toEqual(["at once: reading the sentences (SyntaxError); starting empty"]);
});

test("no file is no error", () => {
  const { s, logs } = store();
  expect(s.list("m1")).toEqual([]);
  expect(logs).toEqual([]);
});
