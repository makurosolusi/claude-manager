import { expect, test } from "bun:test";
import { TurnReader } from "../src/voice/voice.turn.reader.ts";

// Which words of a manager are read, each once, over the end of its turns (T-2345).

function rig() {
  const r = { reads: true, out: [] as string[] };
  const reader = new TurnReader({
    begin: () => r.reads,
    say: (c) => void r.out.push(c),
    next: (n) => void r.out.push(`next ${n}`),
    skip: (n) => void r.out.push(`skip ${n}`),
  });
  return Object.assign(r, { reader });
}

test("a message read in one turn is not read in the next, streamed or whole, with other white space or not", () => {
  const h = rig();
  h.reader.delta("a", "Sudah selesai.");
  h.reader.end();
  h.reader.message("a", "Sudah  selesai.\n");
  h.reader.message("b", "Kabar lain.");
  h.reader.end();
  h.reader.message("b", "Kabar lain.");
  h.reader.message("a", "Sudah selesai.");
  expect(h.out).toEqual(["Sudah selesai.", "next 14", "Kabar lain.", "next 11"]);
});

test("the same words in another message are read again", () => {
  const h = rig();
  h.reader.message("a", "Oke.");
  h.reader.message("b", "Oke.");
  expect(h.out).toEqual(["Oke.", "next 4", "Oke.", "next 4"]);
});

test("a message that is not read says how long it was, once", () => {
  const h = rig();
  h.reads = false;
  h.reader.delta("a", "Tidak ");
  h.reader.delta("a", "dibaca.");
  h.reader.message("a", "Tidak dibaca.");
  h.reader.message("b", "Ini juga.");
  expect(h.out).toEqual(["skip 13", "skip 9"]);
});

test("mute: the rest of the message being written is not read, the next one is", () => {
  const h = rig();
  h.reader.delta("a", "Kalimat pertama yang panjang. Kalimat");
  h.reader.mute();
  h.reader.delta("a", " kedua yang panjang. ");
  h.reader.message("a", "Kalimat pertama yang panjang. Kalimat kedua yang panjang.");
  h.reader.message("b", "Yang baru.");
  expect(h.out).toEqual(["Kalimat pertama yang panjang.", "Yang baru.", "next 10"]);
});
