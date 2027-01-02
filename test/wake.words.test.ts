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

test("the call is known by its sound", () => {
  expect(call("Hai Menejah, buka halaman tugas.")).toEqual({ rest: "Buka halaman tugas.", id: null });
  for (const said of ["Heei maneijer", "Haei manaiger", "Hey meneger", "Hai mana jer"]) expect([said, call(said)]).toEqual([said, { rest: "", id: null }]);
});

test("manager alone is a call as the first word, followed by nothing, a pause or a request", () => {
  expect(call("Manajer, buka laporan")).toEqual({ rest: "Buka laporan", id: null });
  expect(call("Manajer tolong cek CI")).toEqual({ rest: "Tolong cek CI", id: null });
  expect(call("A manajer, buka laporan")).toEqual({ rest: "Buka laporan", id: null });
  expect(call("Manajer, kirim email")).toEqual({ rest: "Kirim email", id: null });
  expect(call("Hai manager kirim email")).toEqual({ rest: "Kirim email", id: null });
  expect(call("Manager.")).toEqual({ rest: "", id: null });
  expect(call("Eh manager, tolong cek CI")).toEqual({ rest: "Tolong cek CI", id: null });
});

test("after a greeting a call name may be spelt as it sounds; written exactly, it wins over the sound of manager", () => {
  expect(call("Hai Ammel, buka laporan")).toEqual({ rest: "Buka laporan", id: "m-open" });
  expect(call("Oke Sarri")).toEqual({ rest: "", id: "m-s" });
  expect(call("Amel, buka laporan")).toBeNull();
  expect(callIn("Hai Mina, cek", [{ id: "m-mina", name: "Mina" }])).toEqual({ rest: "Cek", id: "m-mina" });
  const minah: CallName[] = [{ id: "m-minah", name: "Minajer" }];
  expect(callIn("Hai Minajer", minah)?.id).toBe("m-minah");
  expect(callIn("Hai Minnajer", minah)?.id).toBeNull();
});

test("in the middle of a talk manager alone counts only after a sentence end", () => {
  expect(call("Jadi begitu ceritanya. Manager, catat itu.", true)).toEqual({ rest: "Catat itu.", id: null });
  expect(call("manager, catat itu", true)).toBeNull();
  expect(call("Jadi begitu, manager, catat itu.", true)).toBeNull();
  expect(call("Jadi begitu. Hai manager, catat itu.", true)).toEqual({ rest: "Catat itu.", id: null });
});

test("stories in English or about a manager are no call, at the start or after a sentence", () => {
  for (const said of ["He managed to fix the bug", "He managed it", "I think he managed it.", "Hei, mana jar kacanya?", "OK, main gear is stuck",
    "Manajer kirim email tadi pagi", "Manajer cek absen setiap pagi", "Manajer siapa yang tanda tangan?", "Manajer buka laporan",
    "A manager, for example, ...", "Amel buat laporan kemarin, cek hasilnya"]) {
    expect([said, call(said), call(said, true), call(`Jadi begitu. ${said}`, true)]).toEqual([said, null, null, null]);
  }
});

test("ok in the middle of a sentence is no greeting; an opening one with a pause wants the name to stand apart", () => {
  const names = [...NAMES, { id: "m-budi", name: "Budi" }];
  for (const said of ["Sudah oke. Manajer belum tanda tangan.", "Menurut saya oke, manajer juga setuju", "Semua oke, manager approved it",
    "Kalau sudah ok manajer baru approve", "Sudah oke. Budi belum datang.", "Oke, Budi belum datang", "Oke. Manajer belum datang.",
    "Oke, manajer juga setuju", "Oke, mana iga bakarnya?", "Oke mana gir motornya", "Oke, mana agar-agarnya?", "Hei, mana jar kacanya?",
    "Manajer-nya belum datang"]) {
    expect([said, callIn(said, names), callIn(said, names, true), callIn(said, names, true, true)]).toEqual([said, null, null, null]);
  }
});

test("a call that opens his speech, however its pause or hyphen is written", () => {
  const calls: [string, string][] = [
    ["Oke manager buka laporan", "Buka laporan"], ["Oke, manager, buka laporan", "Buka laporan"], ["Oke, manager tolong cek tugas", "Tolong cek tugas"],
    ["Oke. Manager.", ""], ["Eh, oke manager, cek tugas", "Cek tugas"], ["He-i manager, cek tugas", "Cek tugas"], ["Hai mana-jer, cek tugas", "Cek tugas"],
    ["Manajer… cek tugas", "Cek tugas"], ["Manajer — cek tugas", "Cek tugas"], ["Hai, manager buka laporan", "Buka laporan"],
    ["Manager, cek tugas", "Cek tugas"], ["Oke manager, cek tugas", "Cek tugas"],
  ];
  for (const [said, rest] of calls) {
    const want = { rest, id: null };
    expect([said, call(said), callIn(said, NAMES, true, true)]).toEqual([said, want, want]);
  }
});

test("where the start of his speech is unknown, ok greets only after a sentence end", () => {
  expect(call("oke manajer baru approve", true)).toBeNull();
  expect(call("begitu ya. Oke manager, cek tugas", true)).toEqual({ rest: "Cek tugas", id: null });
  expect(call("jadi begitu hai manager cek tugas", true)).toEqual({ rest: "Cek tugas", id: null });
});

test("after a call, an ok that goes on is part of the sentence; a sum keeps its sign", () => {
  for (const anywhere of [false, true]) {
    expect(callIn("Hai manager, oke manajer proyek minta laporan", NAMES, anywhere, true)?.rest).toBe("Oke manajer proyek minta laporan");
    expect(callIn("Hai manager, hai manager, cek tugas", NAMES, anywhere, true)?.rest).toBe("Cek tugas");
    expect(callIn("Hai manager, $5 cukup?", NAMES, anywhere, true)?.rest).toBe("$5 cukup?");
    expect(callIn("Hai manager, -5 derajat", NAMES, anywhere, true)?.rest).toBe("-5 derajat");
  }
});

test("a hyphen in a call name is said as two words or written joined", () => {
  const names = [{ id: "m", name: "Sari-Dewi" }];
  expect([callIn("Hai Sari Dewi", names)?.id, callIn("Hai Sari-Dewi", names)?.id]).toEqual(["m", "m"]);
});

test("a very long word is answered at once", () => {
  const started = performance.now();
  expect(call(`m${"a".repeat(20_000)}`)).toBeNull();
  expect(call(`Hai mana m${"a".repeat(20_000)}`)).toBeNull();
  for (const said of ["", "a".repeat(10_000)]) expect([call(said), call(said, true)]).toEqual([null, null]);
  expect(performance.now() - started).toBeLessThan(50);
});

test("a call name longer than what was said is no match; written exactly, it beats one that only sounds the same", () => {
  expect(callIn("Hai Sari", [{ id: "h", name: "sari-h" }])).toBeNull();
  for (const [a, b] of [["Cici", "Kiki"], ["Sari", "Sarry"]] as const) {
    const pair = [{ id: a, name: a }, { id: b, name: b }];
    for (const names of [pair, [...pair].reverse()]) expect([callIn(`Hai ${a}`, names)?.id, callIn(`Hai ${b}`, names)?.id]).toEqual([a, b]);
  }
  expect(callIn("Hai Sary", [{ id: "one", name: "Sari" }, { id: "two", name: "Sarry" }])?.id).toBe("one");
});

test("talk about a manager, an unknown name, or nothing at all is no call", () => {
  for (const said of ["Manajer itu galak.", "Manajer saya sedang cuti.", "Manajernya belum datang.", "Hai Maya.", "Amel sudah makan.",
    "Hai semua, manager datang.", "Oke, minggir.", "Hai, mangga dua kilo", "Oke, mana jeruknya?", "", " ... ", "hai", "Hai managerial"]) {
    expect([said, call(said)]).toEqual([said, null]);
  }
});

test("a name that stands apart at the beginning is what is left of a call; a name in the sentence belongs to it", () => {
  const left: [string, string][] = [
    ["Oh manager, buka laporan kemarin.", "Buka laporan kemarin."],
    ["Manajer, buka laporan", "Buka laporan"],
    ["Pakai Amel, cek CI.", "Cek CI."],
    ["Manajer.", ""],
    ["Manajer tolong cek CI", "Tolong cek CI"],
    ["Manajer buka laporan", "Manajer buka laporan"],
    ["Amel buat laporan kemarin, cek hasilnya", "Amel buat laporan kemarin, cek hasilnya"],
    ["Amel tolong cek", "Amel tolong cek"],
    ["Eh, mana jer, cek CI", "Cek CI"],
    ["Manajer proyek saya siapa?", "Manajer proyek saya siapa?"],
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
