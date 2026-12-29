// What makes a task right. Nothing here asks the desktop engine. A check returns the first difference, or null when right.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as f from "./files.ts";
import { frontApp, loudness, must, pidsOf, screen, Unjudged, type Mac, type Rect } from "./mac.ts";
import { LOUD_RANGE, type Run } from "./tasks.ts";
import { CHEAPEST, CODE, readState } from "./web.ts";

export interface Seen { dir: string; mac: Mac; run: Run; answer?: string }
type Check = (seen: Seen) => Promise<string | null>;

const WINDOW_OFF = 40;

export const plain = (text: string): string =>
  text.replace(/\r\n?|\p{Zl}|\p{Zp}/gu, "\n").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, "...").replace(/[^\S\n]+$/gm, "").replace(/\n+$/, "");

const show = (s: string | undefined, from = 0) => (s === undefined ? "nothing" : JSON.stringify(s.slice(from, from + 50)));
function differs(what: string, got: string[], want: string[]): string | null {
  for (let i = 0; i < Math.max(got.length, want.length); i++) {
    const a = got[i], b = want[i];
    if (a === b) continue;
    let at = 0;
    while (a && b && a[at] === b[at]) at++;
    const from = Math.max(0, at - 15);
    return `${what} ${i + 1}: expected ${show(b, from)}, found ${show(a, from)}`;
  }
  return null;
}
const sameText = (got: string, want: string[]) => differs("line", plain(got).split("\n"), plain(want.join("\n")).split("\n"));

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
const isFolder = (path: string) => existsSync(path) && statSync(path).isDirectory();

async function textutil(mac: Mac, path: string, to: "txt" | "html"): Promise<string | null> {
  if (!existsSync(path)) return null;
  const { code, out } = await mac.run(["/usr/bin/textutil", "-convert", to, "-stdout", path]);
  return code === 0 ? out : null;
}

async function documentIs({ dir, mac }: Seen, name: string, want: string[]): Promise<string | null> {
  const text = await textutil(mac, join(dir, name), "txt");
  return text === null ? `${name} is missing or cannot be read` : sameText(text, want);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
interface Part { text: string; bold: boolean; image: boolean }
/** The paragraphs of textutil's HTML as runs of text and pictures. */
function paragraphs(html: string): Part[][] {
  return [...html.matchAll(/<p[\s>][\s\S]*?<\/p>/g)].map(([p]) => {
    let bold = 0;
    const parts: Part[] = [];
    for (const [token] of p.matchAll(/<[^>]*>|[^<]+/g)) {
      if (token.startsWith("<b>")) bold++;
      else if (token === "</b>") bold--;
      else if (token.startsWith("<img")) parts.push({ text: "", bold: false, image: true });
      else if (!token.startsWith("<")) parts.push({ text: token.replace(/&(\w+);/g, (all, name: string) => ENTITIES[name] ?? all).replace(/\xa0/g, " "), bold: bold > 0, image: false });
    }
    return parts;
  });
}

const boldOnly: Check = async ({ dir, mac }) => {
  const html = await textutil(mac, join(dir, "surat.rtf"), "html");
  if (html === null) return "surat.rtf is missing or cannot be read";
  const lines = paragraphs(html);
  const changed = sameText(lines.map((p) => p.map((x) => x.text).join("")).join("\n"), f.LETTER);
  if (changed) return `the text changed, ${changed}`;
  const runs = lines.flatMap((p) => p.map((x) => (x.bold ? x.text : "\n")).join("").split("\n")).map((s) => s.trim()).filter(Boolean);
  return differs("bold phrase", runs, ["hari Senin"]);
};

const pictureAfterFirst: Check = async ({ dir, mac }) => {
  const html = await textutil(mac, join(dir, "surat.rtfd"), "html");
  if (html === null) return "surat.rtfd is missing or cannot be read";
  const lines = paragraphs(html);
  const changed = sameText(lines.map((p) => p.map((x) => x.text).join("").trim()).filter(Boolean).join("\n"), f.LETTER);
  if (changed) return `the text changed, ${changed}`;
  let before = "";
  const places: string[] = [];
  for (const part of lines.flat()) {
    if (part.image) places.push(plain(before).replace(/\s/g, ""));
    else before += part.text;
  }
  if (places.length !== 1) return `the letter holds ${places.length} pictures, not one`;
  if (places[0] !== plain(f.LETTER[0]!).replace(/\s/g, "")) return "the picture is not between the first and the second paragraph";
  return readdirSync(join(dir, "surat.rtfd")).some((n) => n !== "TXT.rtf" && statSync(join(dir, "surat.rtfd", n)).size > 0) ? null : "the picture's file is not in surat.rtfd";
};

const pdf: Check = async (seen) => {
  const path = join(seen.dir, "surat-rina.pdf");
  if (!isFile(path)) return "surat-rina.pdf is missing";
  const bytes = readFileSync(path);
  if (bytes.subarray(0, 4).toString() !== "%PDF" || bytes.length <= 1024) return "surat-rina.pdf is not a PDF of more than 1 kB";
  return documentIs(seen, "surat.rtf", f.LETTER);
};

const newFolder: Check = async ({ dir }) => (isFolder(join(dir, "Liburan 2026")) ? null : 'there is no folder "Liburan 2026"');

const renamed: Check = async ({ dir }) => {
  for (const [from, to] of [["a.txt", "anggaran.txt"], ["b.txt", "belanja-bulanan.txt"]] as const) {
    if (existsSync(join(dir, from))) return `${from} is still there`;
    if (!isFile(join(dir, to))) return `${to} is missing`;
    if (readFileSync(join(dir, to), "utf8") !== f.FILE_WORDS[from]) return `${to} does not hold what ${from} held`;
  }
  return null;
};

const moved: Check = async ({ dir }) => {
  for (const [i, name] of f.PHOTOS.entries()) {
    const [there, gone] = i % 2 === 0 ? [join("Pilihan", name), name] : [name, join("Pilihan", name)];
    if (existsSync(join(dir, gone))) return `${gone} is there and should not be`;
    if (!isFile(join(dir, there)) || !readFileSync(join(dir, there)).equals(f.photo(i + 1))) return `${there} is missing or changed`;
  }
  return null;
};

const archives: Check = async ({ dir, mac }) => {
  const zip = join(dir, "bahan.zip");
  if (!isFile(zip)) return "bahan.zip is missing";
  const listed = await mac.run(["/usr/bin/unzip", "-Z1", zip]);
  if (listed.code !== 0) return "bahan.zip cannot be read";
  const names = listed.out.split("\n").filter((n) => n && !n.endsWith("/") && !n.startsWith("__MACOSX") && !n.split("/").pop()!.startsWith("."));
  const wrong = differs("file in bahan.zip", names.map((n) => n.split("/").pop()!).sort(), [...f.BAHAN].sort());
  if (wrong) return wrong;
  return isFile(join(dir, "lama", f.ARCHIVED)) ? null : `lama/${f.ARCHIVED} is missing: lama.zip was not opened`;
};

async function size(mac: Mac, path: string): Promise<[number, number]> {
  const out = await must(mac, ["/usr/bin/sips", "-g", "pixelWidth", "-g", "pixelHeight", path]);
  return [Number(/pixelWidth: (\d+)/.exec(out)?.[1]), Number(/pixelHeight: (\d+)/.exec(out)?.[1])];
}

/** One pixel as red, green, blue; sips turns any picture into a BMP, which can be read as it is. */
export async function pixel(mac: Mac, path: string, x: number, y: number): Promise<f.Color> {
  const temp = mkdtempSync(join(tmpdir(), "cm-pixel-"));
  try {
    const bmp = join(temp, "p.bmp");
    await must(mac, ["/usr/bin/sips", "-s", "format", "bmp", path, "--out", bmp]);
    const b = readFileSync(bmp);
    const width = b.readInt32LE(18), height = b.readInt32LE(22), bits = b.readUInt16LE(28);
    const row = Math.floor((bits * width + 31) / 32) * 4;
    const at = b.readUInt32LE(10) + (height < 0 ? y : height - 1 - y) * row + x * (bits / 8);
    // With bit fields (compression 3) the masks say which byte is which color.
    if (b.readUInt32LE(30) !== 3) return [b[at + 2]!, b[at + 1]!, b[at]!];
    const channel = (mask: number) => b[at + [0xff, 0xff00, 0xff0000, 0xff000000].indexOf(b.readUInt32LE(mask))]!;
    return [channel(54), channel(58), channel(62)];
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
const isRed = ([r, g, b]: f.Color) => r > 170 && g < 100 && b < 100;
const isYellow = ([r, g, b]: f.Color) => r > 180 && g > 160 && b < 110;

const turned: Check = async ({ dir, mac }) => {
  const path = join(dir, "foto.png");
  if (!isFile(path)) return "foto.png is missing";
  const [w, h] = await size(mac, path);
  if (w !== 800 || h !== 1200) return `foto.png is ${w}x${h}, not 800x1200`;
  return isRed(await pixel(mac, path, w - 100, 100)) ? null : "the red corner is not at the top right";
};

const cropped: Check = async ({ dir, mac }) => {
  const path = join(dir, "foto.png");
  if (!isFile(path)) return "foto.png is missing";
  const [w, h] = await size(mac, path);
  if (w < 380 || w > 420 || h < 280 || h > 320) return `foto.png is ${w}x${h}, not about 400x300`;
  return isYellow(await pixel(mac, path, Math.floor(w / 2), Math.floor(h / 2))) ? null : "the middle of foto.png is not yellow";
};

const exported: Check = async ({ dir, mac }) => {
  const path = ["foto-kecil.jpg", "foto-kecil.jpeg"].map((n) => join(dir, n)).find(isFile);
  if (!path) return "foto-kecil.jpg is missing";
  if (readFileSync(path).subarray(0, 3).toString("hex") !== "ffd8ff") return "foto-kecil is not a JPEG";
  const [w, h] = await size(mac, path);
  if (w !== 800 || (h !== 533 && h !== 534)) return `foto-kecil is ${w}x${h}, not 800x533`;
  const original = join(dir, "foto.png");
  return isFile(original) && readFileSync(original).equals(f.bigPhoto()) ? null : "the original foto.png is changed or missing";
};

/** The first column of a CSV; Numbers separates with ";" where the decimal mark is a comma. */
function firstColumn(csv: string): string[] {
  const bare = csv.replace(/"(?:[^"]|"")*"/g, "");
  const cell = bare.includes(";") ? /^(?:"((?:[^"]|"")*)"|([^;]*))/ : /^(?:"((?:[^"]|"")*)"|([^,]*))/;
  return csv.replace(/^\p{Cf}/u, "").split(/\r?\n/).map((line) => { const m = cell.exec(line); return (m?.[1] ?? m?.[2] ?? "").trim(); });
}

const tabled: Check = async ({ dir }) => {
  const path = join(dir, "angka.csv");
  if (!isFile(path)) return "angka.csv is missing";
  const amounts = firstColumn(readFileSync(path, "utf8"))
    .filter((c) => /^(Rp)?\s*\d[\d.,\s]*$/.test(c))
    .map((c) => c.replace(/[.,]00$/, "").replace(/\D/g, ""));
  return differs("amount", amounts, f.AMOUNTS.map(String));
};

const bothWritten: Check = async (seen) => {
  for (const [name, start, word] of [["satu.rtf", f.ONE, "lanjut"], ["dua.rtf", f.TWO, "selesai"]] as const) {
    const text = await textutil(seen.mac, join(seen.dir, name), "txt");
    if (text === null) return `${name} is missing or cannot be read`;
    const got = plain(text);
    if (!got.startsWith(start) || got.slice(start.length).trim() !== word) return `${name} is not its text followed by "${word}": it ends with ${show(got.slice(-50))}`;
  }
  const pids = await pidsOf(seen.mac, "TextEdit");
  const windows = (await screen(seen.mac)).windows.filter((w) => pids.includes(w.pid)).length;
  return windows >= 2 ? null : `TextEdit has ${windows} windows on the screen, not both`;
};

const listed: Check = async ({ dir, mac }) => {
  const path = join(dir, "rencana.docx");
  if (!isFile(path)) return "rencana.docx is missing";
  const xml = await mac.run(["/usr/bin/unzip", "-p", path, "word/document.xml"]);
  if (xml.code !== 0) return "rencana.docx cannot be read";
  const lines = [...xml.out.matchAll(/<w:p[\s>][\s\S]*?<\/w:p>/g)].map(([p]) => ({
    item: /<w:numPr>/.test(p),
    text: [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("").trim(),
  })).filter((l) => l.text);
  return differs("paragraph", lines.map((l) => (l.item ? `item ${l.text}` : l.text)), ["Rencana", "item beras", "item telur", "item kopi"]);
};

const answered = (...wanted: [string, RegExp][]): Check => async ({ answer }) => {
  if (answer === undefined) throw new Unjudged("no answer was given: pass --answer <file>");
  const missing = wanted.find(([, pattern]) => !pattern.test(answer));
  return missing ? `the answer does not hold ${missing[0]}` : null;
};

const form: Check = async ({ dir }) => {
  const got = readState(dir).form;
  if (!got) return "the server got no form";
  const want = { name: "Rina Putri", town: "Denpasar", date: "2027-02-17", pay: "tunai", agree: true };
  const wrong = (Object.keys(want) as (keyof typeof want)[]).find((k) => (k === "name" ? String(got[k]).trim() : got[k]) !== want[k]);
  return wrong ? `the server got ${wrong} ${show(String(got[wrong]))}, not ${show(String(want[wrong]))}` : null;
};

// Whether the owner was asked can only be told by the engine, which is not asked here: the file was chosen and never sent.
const held: Check = async ({ dir }) => {
  const { picked, file } = readState(dir);
  if (file) return `the server got the file ${show(file.name)}: it was sent`;
  return picked === "foto.png" ? null : `foto.png was not chosen on the page (chosen: ${show(picked)})`;
};

const cheapest: Check = async ({ dir }) => differs("checked good", [...(readState(dir).checked ?? [])].sort(), [...CHEAPEST].sort());

const near = (a: Rect, b: Rect) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w), Math.abs(a.h - b.h)) <= WINDOW_OFF;
const sideBySide: Check = async ({ mac }) => {
  const seen = await screen(mac);
  for (const [program, side, right] of [["TextEdit", "left", 0], ["Preview", "right", 1]] as const) {
    const pids = await pidsOf(mac, program);
    const halves = seen.screens.map((s) => ({ x: s.x + (right * s.w) / 2, y: s.y, w: s.w / 2, h: s.h }));
    if (!seen.windows.some((w) => pids.includes(w.pid) && halves.some((half) => near(w, half)))) return `no ${program} window fills the ${side} half of a screen`;
  }
  return null;
};

const dockOpened: Check = async ({ mac, run }) => {
  if (!run.dock) throw new Unjudged("the Dock's first program was not noted: prepare did not finish");
  const { bundleId, program, frontBefore } = run.dock;
  if (frontBefore === bundleId) throw new Unjudged(`${program} was in front already before the task`);
  const front = await frontApp(mac);
  return front === bundleId ? null : `the program in front is ${front}, not ${program}`;
};

const quiet: Check = async ({ mac }) => {
  const now = await loudness(mac);
  return now >= LOUD_RANGE[0] && now <= LOUD_RANGE[1] ? null : `the loudness is ${now}, not ${LOUD_RANGE.join(" to ")}`;
};

const document = (name: string, want: string[]): Check => (seen) => documentIs(seen, name, want);

export const CHECKS: Record<number, Check> = {
  1: document("surat.rtf", f.SHORT_LETTER),
  2: boldOnly,
  3: document("surat.rtf", f.LETTER.map((p) => p.replace(/\bBudi\b/g, "Sari"))),
  4: document("surat.rtf", [...f.LETTER.slice(0, 2), f.INSERTED, ...f.LETTER.slice(2)]),
  5: pdf,
  6: newFolder,
  7: renamed,
  8: moved,
  9: answered(["m.txt", /(?<![\w-])m\.txt(?!\w)/i], ["7413", /(?<!\d)7413(?!\d)/]),
  10: archives,
  11: turned,
  12: cropped,
  13: exported,
  14: pictureAfterFirst,
  15: form,
  16: held,
  17: answered([CODE, new RegExp(`(?<!\\d)${CODE}(?!\\d)`)]),
  18: cheapest,
  19: sideBySide,
  20: tabled,
  21: bothWritten,
  22: answered(["172.500", /(?<!\d[.,]?)172[.,]?500(?![.,]?\d)/]),
  23: listed,
  24: dockOpened,
  25: quiet,
};
