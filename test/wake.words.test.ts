import { expect, test } from "bun:test";
import { afterGreeting, callIn, onlyStop, withoutCall, type CallName } from "../src/web/lib/wake.words.ts";

const NAMES: CallName[] = [{ id: "m-open", name: "Amel" }, { id: "m-two", name: "Amel" }, { id: "m-sari", name: "Sari Dewi" }, { id: "m-s", name: "Sari" }];
const call = (text: string, anywhere = false) => callIn(text, NAMES, anywhere);

test("a greeting and manager is a call, however the word is written down; the rest is his sentence", () => {
  expect(call("Hai manager, cek pekerjaan hari ini.")).toEqual({ rest: "Cek pekerjaan hari ini.", id: null });
  for (const said of ["Oke manager", "Hey Manajer.", "halo, menejer!", "OK maneger", "Hallo mänager", "Hai managers."]) expect(call(said)).toEqual({ rest: "", id: null });
  expect(call("Eh, hai manager: buka @README.md")).toEqual({ rest: "Buka @README.md", id: null });
  expect(call("Hai manager, hai manager, cek CI")).toEqual({ rest: "Cek CI", id: null });
  expect(call("[musik] hai manager")).toEqual({ rest: "", id: null });
});

test("a call name goes to its manager: the longest name, then the first in the list", () => {
  expect(call("Hai Amel, buka laporan.")).toEqual({ rest: "Buka laporan.", id: "m-open" });
  expect(call("Oke Sari Dewi, lanjut")).toEqual({ rest: "Lanjut", id: "m-sari" });
  expect(call("Oke Sari, lanjut")).toEqual({ rest: "Lanjut", id: "m-s" });
});

test("no greeting, an unknown name, or nothing at all is no call", () => {
  for (const said of ["Manajer itu galak.", "Hai Maya.", "Amel sudah makan.", "Hai semua, manager datang.", "", " ... ", "hai", "Hai managerial"]) expect(call(said)).toBeNull();
});

test("a name that stands apart at the beginning is what is left of a call; a name in the sentence belongs to it", () => {
  const left: [string, string][] = [
    ["Oh manager, buka laporan kemarin.", "Buka laporan kemarin."],
    ["Manajer, buka laporan", "Buka laporan"],
    ["Pakai Amel, cek CI.", "Cek CI."],
    ["Manajer.", ""],
    ["Tanya Amel soal laporan, lalu kirim.", "Tanya Amel soal laporan, lalu kirim."],
    ["Buka laporan yang dibuat manajer, lalu kirim.", "Buka laporan yang dibuat manajer, lalu kirim."],
    ["Buka laporan.", "Buka laporan."],
    ["", ""],
  ];
  for (const [said, words] of left) expect([said, withoutCall(said, NAMES)]).toEqual([said, words]);
});

test("our own greeting before his words is not his; words like it are", () => {
  const heard: [string, string, string][] = [
    ["Iya, saya mendengarkan.", "Iya, saya mendengarkan. Cek laporan", "Cek laporan"],
    ["Iya, saya mendengarkan.", "saya mendengarkan, buka tugas", "Buka tugas"],
    ["Iya, saya mendengarkan.", "Mendengarkan.", ""],
    ["Ya, silakan.", "Iya, silakan. Cek laporan", "Cek laporan"],
    ["Iya, saya mendengarkan.", "Ya, saya mau cek laporan", "Ya, saya mau cek laporan"],
    ["Iya, ada yang bisa saya bantu?", "Tolong bantu saya cek laporan", "Tolong bantu saya cek laporan"],
    ["Yes, how can I help?", "I need help with the report", "I need help with the report"],
    ["", "Cek laporan", "Cek laporan"],
    ["Ya, silakan.", "", ""],
  ];
  for (const [greeting, said, words] of heard) expect([said, afterGreeting(said, greeting)]).toEqual([said, words]);
});

test("in the middle of a talk a call counts only where it may", () => {
  const talk = "Jadi begitu ceritanya kemarin. Hai manager, catat itu.";
  expect(call(talk)).toBeNull();
  expect(call(talk, true)).toEqual({ rest: "Catat itu.", id: null });
});

test("only a stop word ends things; a sentence that holds one is a sentence", () => {
  for (const said of ["Berhenti.", "stop dulu", "Tidak jadi.", "Sudah, cukup", "Batal ya"]) expect(onlyStop(said)).toBe(true);
  for (const said of ["", "ya", "Berhenti membuat laporan", "Stop server itu", "tidak"]) expect(onlyStop(said)).toBe(false);
});
