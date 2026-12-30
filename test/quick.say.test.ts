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
];

test.each(LINES)("%s", (line, en, id) => {
  expect(stepSay(line)).toBe(id);
  setCurrentLang("en");
  expect(stepSay(line)).toBe(en);
});

test("every verb of the quick answer has words", () => {
  for (const verb of QUICK_STEPS) expect(LINES.some(([line, , id]) => line.startsWith(`${verb} `) && id !== "Satu langkah")).toBe(true);
});

test.each(["", "  ", "LOOK", "drag a to b", 'click "Save', "click 12", "click", 'fill "rahasia"', 'set "Volume"', "window sideways", "rm -rf /"])("%p is one step, never raw", (line) => {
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
  expect(whySay("not-found")).toBe("tidak ada di jendela itu");
  for (const why of ["manager", "error", undefined] as const) expect(whySay(why)).toBe("");
  setCurrentLang("en");
  expect(whySay("locked")).toBe("the Mac is locked");
  expect(whySay("busy", "Rani")).toBe("Rani is using the Mac");
});
