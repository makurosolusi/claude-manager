import { afterEach, beforeEach, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { stepSay, whySay } from "../src/web/lib/quick.say.ts";
import { QUICK_STEPS } from "../src/voice/quick.words.ts";

// T-2373: a spoken order's steps and reasons read as sentences, and typed text is never among them.

beforeEach(() => setCurrentLang("id"));
afterEach(() => setCurrentLang("en"));

const LINES: [line: string, en: string, id: string][] = [
  ['app "Safari"', "Open Safari", "Buka Safari"],
  ['click "Save"', 'Click "Save"', 'Klik "Save"'],
  ['click button "Save" #2 in "Letter" --hold shift', 'Click "Save"', 'Klik "Save"'],
  ['double "Notes"', 'Double-click "Notes"', 'Klik dua kali "Notes"'],
  ['right "Notes"', 'Right-click "Notes"', 'Klik kanan "Notes"'],
  ['hover "Help"', 'Point at "Help"', 'Arahkan ke "Help"'],
  ['fill "Name" "text"', 'Fill in "Name"', 'Isi "Name"'],
  ['type "text"', "Type text", "Ketik teks"],
  ["key cmd+t", "Press ⌘T", "Tekan ⌘T"],
  ["key cmd+shift+alt+ctrl+a", "Press ⌘⇧⌥⌃A", "Tekan ⌘⇧⌥⌃A"],
  ["key cmd++", "Press ⌘+", "Tekan ⌘+"],
  ["key enter", "Press Enter", "Tekan Enter"],
  ["key esc", "Press Esc", "Tekan Esc"],
  ["key shift+tab", "Press ⇧Tab", "Tekan ⇧Tab"],
  ["key down x3", "Press ↓", "Tekan ↓"],
  ['check "Show pictures"', 'Turn on "Show pictures"', 'Nyalakan "Show pictures"'],
  ['uncheck "Show pictures"', 'Turn off "Show pictures"', 'Matikan "Show pictures"'],
  ['scroll "List" 0,300', 'Scroll "List"', 'Gulir "List"'],
  ['scroll "List" to bottom', 'Scroll "List"', 'Gulir "List"'],
  ['wait "Done" --for 30s', 'Wait for "Done"', 'Tunggu "Done"'],
  ['wait gone "Done"', 'Wait until "Done" is gone', 'Tunggu sampai "Done" hilang'],
  ["wait 2s", "Wait a moment", "Tunggu sebentar"],
  ['set "Volume" 40%', 'Set "Volume" to 40%', 'Atur "Volume" ke 40%'],
  ['menu "File > Save"', "Choose File > Save", "Pilih File > Save"],
  ["window left", "Move the window to the left", "Pindahkan jendela ke kiri"],
  ['window "Letter" right', "Move the window to the right", "Pindahkan jendela ke kanan"],
  ["window fill", "Make the window fill the screen", "Penuhi layar dengan jendela"],
  ["window min", "Minimise the window", "Ciutkan jendela"],
  ["window full", "Make the window full screen", "Jadikan jendela layar penuh"],
  ["window close", "Close the window", "Tutup jendela"],
  ["clear notifications", "Clear all notifications", "Tutup semua notifikasi"],
  ["clear notifications (Closed 11 notifications, 2 stayed)", "Clear all notifications", "Tutup semua notifikasi"],
];

test.each(LINES)("%s", (line, en, id) => {
  expect(stepSay(line)).toBe(id);
  setCurrentLang("en");
  expect(stepSay(line)).toBe(en);
});

test("every verb of the quick answer has words", () => {
  for (const verb of QUICK_STEPS) expect(LINES.some(([line, , id]) => line.startsWith(`${verb} `) && id !== "Satu langkah")).toBe(true);
});

test.each(["", "  ", "LOOK", "drag a to b", 'click "Save', "click 12", "click", 'fill "rahasia"', 'set "Volume"', "window sideways", "clear", "clear everything", "rm -rf /"])("%p is one step, never raw", (line) => {
  expect(stepSay(line)).toBe("Satu langkah");
});

test("typed text is never in the words", () => {
  for (const line of ['type "rahasia saya"', 'fill "Nama" "Budi"', "fill field 'Nama' Budi", 'type "rahasia \\"Budi\\""']) {
    expect(stepSay(line)).not.toMatch(/rahasia|Budi/);
  }
});

test("escaped quotes and long names stay readable", () => {
  expect(stepSay('click "Say \\"hi\\""')).toBe('Klik "Say "hi""');
  const long = "x".repeat(200);
  expect(stepSay(`click "${long}"`)).toBe(`Klik "${long}"`);
});

test("reasons in plain words, or nothing", () => {
  expect(whySay("locked")).toBe("Mac terkunci");
  expect(whySay("busy", "Rani")).toBe("Rani sedang memakai Mac");
  expect(whySay("busy")).toBe("agent lain sedang memakai Mac");
  expect(whySay("paused")).toBe("mouse sedang Anda pakai");
  expect(whySay("not-found")).toBe("yang dicari tidak ada di jendela itu");
  expect(whySay("covered")).toBe("yang dicari tertutup sesuatu");
  expect(whySay("disabled")).toBe("yang dicari sedang tidak bisa dipakai");
  for (const why of ["manager", "error", undefined] as const) expect(whySay(why)).toBe("");
  setCurrentLang("en");
  expect(whySay("locked")).toBe("the Mac is locked");
  expect(whySay("busy", "Rani")).toBe("Rani is using the Mac");
  expect(whySay("not-found")).toBe("what was asked for is not in that window");
  expect(whySay("covered")).toBe("something lies over what was asked for");
  expect(whySay("disabled")).toBe("what was asked for is switched off");
});

test.each([
  ["ambiguous", 'click "Arsip"', 'ada lebih dari satu "Arsip"', 'there is more than one "Arsip"'],
  ["not-found", "wait gone button Arsip", '"Arsip" tidak ada di jendela itu', '"Arsip" is not in that window'],
  ["covered", "click --hold 1s link #2 Arsip", '"Arsip" tertutup sesuatu', 'something lies over "Arsip"'],
  ["disabled", 'fill "Arsip" "isi"', '"Arsip" sedang tidak bisa dipakai', '"Arsip" is switched off'],
  ["not-found", 'menu "Arsip" "Buka"', '"Arsip" tidak ada di jendela itu', '"Arsip" is not in that window'],
  ["not-found", "app Arsip", '"Arsip" tidak ada di jendela itu', '"Arsip" is not in that window'],
] as const)("%s names the thing of %p", (why, line, id, en) => {
  expect(whySay(why, undefined, line)).toBe(id);
  setCurrentLang("en");
  expect(whySay(why, undefined, line)).toBe(en);
  setCurrentLang("id");
});

test("without a readable name the reason stays as it is", () => {
  for (const line of [undefined, "", "click 40,60", 'fill "rahasia"', 'type "rahasia"', "key cmd+s", 'click "open', "jump Arsip"]) {
    expect(whySay("not-found", undefined, line)).toBe("yang dicari tidak ada di jendela itu");
  }
  expect(whySay("locked", undefined, 'click "Arsip"')).toBe("Mac terkunci");
});

const both = (line: string, before: string[] = []) => {
  const id = stepSay(line, before);
  setCurrentLang("en");
  const en = stepSay(line, before);
  setCurrentLang("id");
  return [en, id];
};

test.each([
  ["cmd+c", "Copy", "Salin"], ["cmd+x", "Cut", "Potong"], ["cmd+v", "Paste", "Tempel"], ["cmd+z", "Undo", "Batalkan"],
  ["cmd+shift+z", "Redo", "Ulangi"], ["cmd+a", "Select all", "Pilih semua"], ["cmd+s", "Save", "Simpan"], ["cmd+f", "Find", "Cari"],
  ["cmd+p", "Print", "Cetak"], ["cmd+n", "New", "Buat baru"], ["cmd+q", "Quit the app", "Tutup aplikasi"],
])("%s is in words in any app", (keys, en, id) => {
  expect(both(`key ${keys}`)).toEqual([en, id]);
  expect(both(`key ${keys}`, ['app "Notes"'])).toEqual([en, id]);
});

test.each([
  ["cmd+t", "Open a new tab", "Buka tab baru", "⌘T"], ["cmd+w", "Close the tab", "Tutup tab", "⌘W"],
  ["cmd+shift+t", "Reopen the closed tab", "Buka lagi tab yang ditutup", "⌘⇧T"], ["cmd+r", "Reload the page", "Muat ulang halaman", "⌘R"],
  ["cmd+l", "Go to the address box", "Ke kotak alamat", "⌘L"],
])("%s is in words only in a browser", (keys, en, id, glyphs) => {
  expect(both(`key ${keys}`, ['app "Safari"'])).toEqual([en, id]);
  for (const before of [[], ['app "Notes"'], ['app "Safari"', 'app "Notes"']]) {
    expect(both(`key ${keys}`, before)).toEqual([`Press ${glyphs}`, `Tekan ${glyphs}`]);
  }
});

test("every browser is one, in any case, and the last app counts", () => {
  for (const app of ["Safari", "Google Chrome", "chrome", "FIREFOX", "Brave Browser", "Brave", "Microsoft Edge", "Edge", "Arc", "Opera", "Vivaldi"]) {
    expect(stepSay("key cmd+t", ['app "Notes"', `app "${app}"`, 'click "Save"'])).toBe("Buka tab baru");
  }
});

test("modifier order and a repeat do not matter; other keys stay keys", () => {
  expect(stepSay("key shift+cmd+t", ['app "Safari"'])).toBe("Buka lagi tab yang ditutup");
  expect(stepSay("key cmd+c x3")).toBe("Salin");
  for (const keys of ["c", "ctrl+c", "cmd+alt+c", "cmd+shift+c", "cmd++"]) expect(stepSay(`key ${keys}`)).toStartWith("Tekan ");
});
