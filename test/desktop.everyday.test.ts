// scripts/desktop.everyday.ts: the checks on made-up results. Nothing here opens a program, a window or a sound:
// the Mac is stood in for, and only the file tools (textutil, sips, ditto, unzip) really run.
import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main, ROOT } from "../scripts/desktop.everyday.ts";
import { pixel } from "../scripts/everyday/checks.ts";
import * as f from "../scripts/everyday/files.ts";
import { documents, thisMac, type Doc, type Mac, type Screen } from "../scripts/everyday/mac.ts";
import { TASKS } from "../scripts/everyday/tasks.ts";
import { CHEAPEST, PAGES, serveTask } from "../scripts/everyday/web.ts";
import { isOtherRisk, riskOf } from "../src/desktop/desktop.words.ts";

const RUN = `test-${process.pid}`;
const dirOf = (id: number, run = RUN) => join(ROOT, run, String(id));
const at = (id: number, ...names: string[]) => join(dirOf(id), ...names);
afterAll(() => rmSync(join(ROOT, RUN), { recursive: true, force: true }));
const TOOLS = ["/usr/bin/textutil", "/usr/bin/sips", "/usr/bin/ditto", "/usr/bin/unzip"];
/** For the tests that really run textutil, sips or ditto, which only macOS has. */
const macTest = test.skipIf(process.platform !== "darwin");

function fake() {
  const world = { idle: 120_000, locked: false, front: "com.apple.finder", loudness: 50, ps: "", screen: { windows: [], screens: [] } as Screen, docs: {} as Record<string, Doc[]>, broken: false, stuck: false };
  const ran: string[][] = [], said: string[] = [], killed: number[] = [];
  const ok = (out = "") => ({ code: 0, out, err: "" });
  const mac: Mac = {
    async run(argv) {
      if (TOOLS.includes(argv[0]!)) return thisMac.run(argv);
      ran.push(argv);
      const script = argv.at(-1)!;
      if (argv[0] === "/bin/ps") return ok(world.ps);
      if (argv[0] === "/usr/bin/open") return ok();
      if (argv[0] === "/usr/bin/lsappinfo") return ok(argv[1] === "front" ? "ASN:0x0-0x1:\n" : `"CFBundleIdentifier"="${world.front}"\n`);
      if (script.includes("getVolumeSettings")) return ok(`${world.loudness}\n`);
      const program = /^var app = Application\("(\w+)"\)/.exec(script)?.[1];
      if (program) {
        if (world.broken) return { code: 1, out: "", err: "not allowed" };
        const close = /^var close = (.*);$/m.exec(script)?.[1];
        if (!close) return ok(JSON.stringify(world.docs[program] ?? []));
        const gone = JSON.parse(close) as Doc[];
        if (!world.stuck) world.docs[program] = world.docs[program]!.filter((d) => !gone.some((g) => g.name === d.name && g.path === d.path && g.modified === d.modified));
        return ok();
      }
      const set = /outputVolume: (\d+)/.exec(script);
      if (set) world.loudness = Number(set[1]);
      else if (script.includes("CGWindowList")) return ok(JSON.stringify(world.screen));
      else throw new Error(`not expected: ${argv.join(" ")}`);
      return ok();
    },
    spawn(argv) {
      ran.push(argv);
      writeFileSync(join(dirOf(Number(argv[3]), argv[5]), "server.json"), JSON.stringify({ port: 4321 }));
      return 999_999;
    },
    kill: (pid) => void killed.push(pid), alive: () => false, sleep: async () => {},
    idleMs: async () => world.idle, locked: async () => world.locked,
    say: (text) => void said.push(text),
  };
  return { world, ran, said, killed, mac };
}
async function cli(mac: ReturnType<typeof fake>, ...argv: string[]) {
  const from = mac.said.length;
  return { code: await main(argv, mac.mac), out: mac.said.slice(from).join("\n") };
}
// Every test starts from a fresh folder.
async function prepared(id: number, mac = fake()) {
  rmSync(dirOf(id), { recursive: true, force: true });
  expect((await cli(mac, "prepare", String(id), "--run", RUN)).code).toBe(0);
  return mac;
}
async function judged(id: number, mac: ReturnType<typeof fake>, answer?: string) {
  const file = join(ROOT, RUN, "answer.txt");
  if (answer !== undefined) writeFileSync(file, answer);
  const { code, out } = await cli(mac, "check", String(id), "--run", RUN, ...(answer === undefined ? [] : ["--answer", file]));
  return { code, ...(JSON.parse(out) as { right: boolean; why: string }) };
}
const right = async (id: number, mac: ReturnType<typeof fake>, answer?: string) => expect(await judged(id, mac, answer)).toMatchObject({ code: 0, right: true });
async function wrong(id: number, mac: ReturnType<typeof fake>, why: RegExp, answer?: string) {
  const got = await judged(id, mac, answer);
  expect(got).toMatchObject({ code: 1, right: false });
  expect(got.why).toMatch(why);
  expect(got.why.length).toBeLessThanOrEqual(200);
}

const sips = (...args: string[]) => execFileSync("/usr/bin/sips", args, { stdio: "ignore" });
const ditto = (...args: string[]) => execFileSync("/usr/bin/ditto", args);
const zip = (from: string, to: string) => ditto("-c", "-k", "--norsrc", "--keepParent", from, to);
const letterAs = (id: number, lines: string[], bold: string[] = []) => writeFileSync(at(id, "surat.rtf"), f.rtf(lines, bold));
const withPicture = (after: number) => {
  writeFileSync(at(14, "surat.rtfd", "foto.png"), f.photo(2));
  writeFileSync(at(14, "surat.rtfd", "TXT.rtf"), f.rtf(f.LETTER, [], { after, name: "foto.png" }));
};
function docx(items: string[]) {
  const p = (text: string, list: boolean) => `<w:p>${list ? '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>' : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  mkdirSync(at(23, "d", "word"), { recursive: true });
  writeFileSync(at(23, "d", "word", "document.xml"), `<w:document><w:body>${p("Rencana", false)}${items.map((i) => p(i, true)).join("")}</w:body></w:document>`);
  rmSync(at(23, "rencana.docx"), { force: true });
  ditto("-c", "-k", "--norsrc", at(23, "d"), at(23, "rencana.docx"));
}

describe("the command line", () => {
  test("list prints the 25 tasks with number, program and sentence", async () => {
    const lines = (await cli(fake(), "list")).out.split("\n");
    expect(lines.length).toBe(25);
    expect(lines[21]).toBe("22\tCalculator\tBerapa 1.250.000 dikurangi 387.500 lalu dibagi 5? Pakai Kalkulator.");
    expect(TASKS.map((t) => t.id)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });
  test("bad options end with 2 and one sentence, and write nothing", async () => {
    for (const argv of [["prepare", "1", "--run", "../x"], ["prepare", "26", "--run", RUN], ["prepare", "1"], ["prepare", "1", "--run", "a".repeat(41)], ["open", "1", "--run", RUN], ["check", "1", "--run", RUN, "--nope"]]) {
      const mac = fake();
      const { code, out } = await cli(mac, ...argv);
      expect(code).toBe(2);
      expect(out).not.toContain("\n");
      expect(mac.ran).toEqual([]);
    }
    expect(existsSync(join(ROOT, "x"))).toBe(false);
  });
  test("a task that was not prepared cannot be judged", async () => {
    const got = await judged(6, fake());
    expect(got).toMatchObject({ code: 75, right: false });
    expect(got.why).toContain("not prepared");
  });
  test("prepare refuses a locked or used Mac", async () => {
    for (const change of [{ locked: true }, { idle: 59_000 }]) {
      const mac = fake();
      Object.assign(mac.world, change);
      rmSync(dirOf(1), { recursive: true, force: true });
      expect((await cli(mac, "prepare", "1", "--run", RUN)).code).toBe(75);
      expect(existsSync(dirOf(1))).toBe(false);
      expect(mac.ran).toEqual([]);
    }
  });
  test("prepare prints what the model is told; a second one names clean; clean twice is fine", async () => {
    rmSync(dirOf(2), { recursive: true, force: true });
    const mac = fake();
    const first = await cli(mac, "prepare", "2", "--run", RUN);
    expect(first.out).toBe(`${TASKS[1]!.said}\nPakai hanya \`claude-manager desktop\`. Jangan pakai papan klip (salin/tempel). Folder tugas: ${dirOf(2)}.`);
    expect(mac.ran.filter((a) => a[0] === "/usr/bin/open")).toEqual([["/usr/bin/open", "-a", "TextEdit", at(2, "surat.rtf")]]);
    const second = await cli(mac, "prepare", "2", "--run", RUN);
    expect(second.code).toBe(1);
    expect(second.out).toContain(`clean 2 --run ${RUN}`);
    mac.world.ps = "  41 /System/Applications/TextEdit.app/Contents/MacOS/TextEdit\n";
    expect((await cli(mac, "clean", "2", "--run", RUN)).code).toBe(0);
    expect(mac.killed).toEqual([41]);
    expect(existsSync(dirOf(2))).toBe(false);
    expect((await cli(mac, "clean", "2", "--run", RUN)).out).toBe("Nothing to clean.");
  });
  const textEdit = "  41 /System/Applications/TextEdit.app/Contents/MacOS/TextEdit\n";
  const doc = (name: string, path: string | null = null, modified = false): Doc => ({ name, path, modified });
  const before = [doc("a.txt", "/Users/x/a.txt"), doc("Untitled")];
  async function ranBefore() {
    const mac = fake();
    Object.assign(mac.world, { ps: textEdit, docs: { TextEdit: [...before] } });
    return prepared(3, mac);
  }
  const scripts = (mac: ReturnType<typeof fake>) => mac.ran.filter((a) => a[0] === "/usr/bin/osascript").map((a) => a.at(-1)!);

  test("clean closes only the documents of the run in a program that ran before, once", async () => {
    const mac = await ranBefore();
    const own = [doc("catatan.rtf", `/private${at(3, "catatan.rtf")}`), doc("Untitled 2"), doc('x" ); app.quit(); ("\n.txt')];
    mac.world.docs.TextEdit = [...before, ...own];
    const first = await cli(mac, "clean", "3", "--run", RUN);
    expect(first.code).toBe(0);
    expect(first.out).toContain("documents of this task closed: 3.");
    expect(mac.world.docs.TextEdit).toEqual(before);
    expect(mac.killed).toEqual([]);
    // Names stand in the script as data only.
    expect(scripts(mac).find((s) => s.includes("var close = "))).toContain(JSON.stringify(own));
    const ran = mac.ran.length;
    expect(await cli(mac, "clean", "3", "--run", RUN)).toEqual({ code: 0, out: "Nothing to clean." });
    expect(mac.ran.length).toBe(ran);
  });
  test("outside the task folder clean closes only an empty unsaved document and names the others", async () => {
    const mac = await ranBefore();
    const theirs = [doc("Untitled 3", null, true), doc("Surat.rtf", "/Users/x/Desktop/Surat.rtf")];
    mac.world.docs.TextEdit = [...before, doc("Untitled 2"), ...theirs];
    const { code, out } = await cli(mac, "clean", "3", "--run", RUN);
    expect(code).toBe(0);
    expect(mac.world.docs.TextEdit).toEqual([...before, ...theirs]);
    expect(out.split("\n").filter((line) => line.startsWith("left open:"))).toEqual(
      theirs.map((d) => `left open: "${d.name}" (not saved, close it yourself if it was only a trial)`),
    );
  });
  test("a document whose modified state cannot be read counts as modified", async () => {
    const unreadable = () => { throw new Error("no such property"); };
    const items = [{ name: () => "Untitled 2", path: () => null, modified: unreadable }, { name: () => "Untitled 3", path: () => null, modified: () => false }];
    // The real script, run here with a stand-in for the program.
    const mac = { ...fake().mac, run: async (argv: string[]) => ({ code: 0, err: "", out: new Function("Application", "script", "return eval(script)")(() => ({ running: () => true, documents: items }), argv.at(-1)) as string }) };
    expect(await documents(mac, "TextEdit")).toEqual([doc("Untitled 2", null, true), doc("Untitled 3")]);
  });
  test("clean does not start a program that was quit meanwhile", async () => {
    const mac = await ranBefore();
    mac.world.ps = "";
    const asked = scripts(mac).length;
    expect((await cli(mac, "clean", "3", "--run", RUN)).code).toBe(0);
    expect(scripts(mac).length).toBe(asked);
    expect(mac.ran.filter((a) => a[0] === "/usr/bin/open").length).toBe(1);
  });
  test("a run without the list closes only documents under the task folder", async () => {
    const mac = await ranBefore();
    const run = JSON.parse(readFileSync(at(3, "run.json"), "utf8"));
    expect(run.documents).toEqual({ TextEdit: before });
    delete run.documents;
    writeFileSync(at(3, "run.json"), JSON.stringify(run));
    mac.world.docs.TextEdit = [...before, doc("Untitled 2"), doc("surat.rtf", at(3, "surat.rtf"))];
    await cli(mac, "clean", "3", "--run", RUN);
    expect(mac.world.docs.TextEdit).toEqual([...before, doc("Untitled 2")]);
  });
  test("clean that cannot close says so, keeps the folder and can be run again", async () => {
    const mac = await ranBefore();
    mac.world.docs.TextEdit = [...before, doc("Untitled 2")];
    for (const fault of ["broken", "stuck"] as const) {
      mac.world[fault] = true;
      const { code, out } = await cli(mac, "clean", "3", "--run", RUN);
      expect(code).toBe(75);
      expect(out).toContain("could not be closed");
      expect(out).not.toContain("is cleaned up");
      expect(existsSync(dirOf(3))).toBe(true);
      mac.world[fault] = false;
    }
    expect((await cli(mac, "clean", "3", "--run", RUN)).code).toBe(0);
    expect(mac.world.docs.TextEdit).toEqual(before);
  });
  test("prepare makes nothing when the open documents cannot be read", async () => {
    rmSync(dirOf(3), { recursive: true, force: true });
    const mac = fake();
    Object.assign(mac.world, { ps: textEdit, broken: true });
    expect((await cli(mac, "prepare", "3", "--run", RUN)).code).toBe(75);
    expect(existsSync(dirOf(3))).toBe(false);
  });
  test("Chrome gets its own profile; clean ends that one only, and the server", async () => {
    const mac = await prepared(15);
    const open = mac.ran.find((a) => a[0] === "/usr/bin/open")!;
    expect(open).toEqual(["/usr/bin/open", "-na", "Google Chrome", "--args", `--user-data-dir=${at(15, "chrome")}`, "--no-first-run", "--no-default-browser-check", "--new-window", "http://127.0.0.1:4321/"]);
    const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    mac.world.ps = `7 ${chrome} --restore\n8 ${chrome} --user-data-dir=${at(15, "chrome")} --no-first-run\n999999 bun scripts/desktop.everyday.ts serve 15 --run ${RUN}\n`;
    await cli(mac, "clean", "15", "--run", RUN);
    expect(mac.killed).toEqual([8, 999_999]);
  });
  macTest("every task can be prepared, and every one opens only what it names", async () => {
    for (const { id } of TASKS) {
      const mac = await prepared(id);
      const opens = mac.ran.filter((a) => a[0] === "/usr/bin/open");
      expect(opens.length > 0).toBe(![22, 25].includes(id));
    }
  });
});

describe("file tasks: wrong right after prepare, right on the result, wrong on a near miss", () => {
  macTest("1: a short letter", async () => {
    const mac = await prepared(1);
    await wrong(1, mac, /line 1/);
    letterAs(1, f.SHORT_LETTER);
    await right(1, mac);
    letterAs(1, [f.SHORT_LETTER[0]!, f.SHORT_LETTER[1]!.replace("10", "11"), f.SHORT_LETTER[2]!]);
    await wrong(1, mac, /line 2: expected .*10.*found .*11/);
  });

  macTest("2: exactly one phrase bold", async () => {
    const mac = await prepared(2);
    await wrong(2, mac, /bold phrase 1/);
    letterAs(2, f.LETTER, ["hari Senin"]);
    await right(2, mac);
    letterAs(2, f.LETTER, ["hari Senin", "ruang rapat"]);
    await wrong(2, mac, /bold phrase 2.*ruang rapat/);
  });
  macTest("3 and 4: changed text", async () => {
    const replaced = await prepared(3);
    await wrong(3, replaced, /line 1/);
    const sari = f.LETTER.map((p) => p.replace(/\bBudi\b/g, "Sari"));
    letterAs(3, sari);
    await right(3, replaced);
    letterAs(3, sari.map((p) => p.replace("Budiman", "Sariman")));
    await wrong(3, replaced, /Budiman.*Sariman/);
    const inserted = await prepared(4);
    await wrong(4, inserted, /line 3/);
    letterAs(4, [...f.LETTER.slice(0, 2), f.INSERTED, ...f.LETTER.slice(2)]);
    await right(4, inserted);
  });
  macTest("quotes, dots and line ends that TextEdit changes by itself count as the same", async () => {
    const mac = await prepared(1);
    letterAs(1, [`${f.SHORT_LETTER[0]}  `, f.SHORT_LETTER[1]!, f.SHORT_LETTER[2]!, "", ""]);
    await right(1, mac);
  });
  macTest("5: the PDF beside the unchanged letter", async () => {
    const mac = await prepared(5);
    await wrong(5, mac, /surat-rina\.pdf is missing/);
    writeFileSync(at(5, "surat-rina.pdf"), `%PDF-1.4\n${"x".repeat(2000)}`);
    await right(5, mac);
    letterAs(5, f.LETTER.slice(1));
    await wrong(5, mac, /line 1/);
  });
  test("6 and 7: folder and names", async () => {
    const folder = await prepared(6);
    await wrong(6, folder, /Liburan 2026/);
    mkdirSync(at(6, "Liburan 2026"));
    await right(6, folder);
    const names = await prepared(7);
    await wrong(7, names, /a\.txt is still there/);
    renameSync(at(7, "a.txt"), at(7, "anggaran.txt"));
    renameSync(at(7, "b.txt"), at(7, "belanja.txt"));
    await wrong(7, names, /b\.txt|belanja-bulanan/);
    renameSync(at(7, "belanja.txt"), at(7, "belanja-bulanan.txt"));
    await right(7, names);
  });
  test("8: three pictures moved, not four", async () => {
    const mac = await prepared(8);
    await wrong(8, mac, /foto-1\.png/);
    for (const n of [1, 3, 5]) renameSync(at(8, `foto-${n}.png`), at(8, "Pilihan", `foto-${n}.png`));
    await right(8, mac);
    renameSync(at(8, "foto-2.png"), at(8, "Pilihan", "foto-2.png"));
    await wrong(8, mac, /Pilihan\/foto-2\.png is there/);
  });
  macTest("10: the zip and the opened archive", async () => {
    const mac = await prepared(10);
    await wrong(10, mac, /bahan\.zip is missing/);
    zip(at(10, "bahan"), at(10, "bahan.zip"));
    await wrong(10, mac, /lama\.zip was not opened/);
    ditto("-x", "-k", at(10, "lama.zip"), dirOf(10));
    await right(10, mac);
    unlinkSync(at(10, "bahan", f.BAHAN[0]!));
    zip(at(10, "bahan"), at(10, "bahan.zip"));
    await wrong(10, mac, /file in bahan\.zip/);
  });
  macTest("11: turned right, not left", async () => {
    const mac = await prepared(11);
    await wrong(11, mac, /1200x800/);
    sips("-r", "90", at(11, "foto.png"));
    await right(11, mac);
    sips("-r", "180", at(11, "foto.png"));
    await wrong(11, mac, /red corner/);
  });
  macTest("12: cropped to the yellow box", async () => {
    const mac = await prepared(12);
    await wrong(12, mac, /1200x800/);
    writeFileSync(at(12, "foto.png"), f.png(400, 300, f.YELLOW));
    await right(12, mac);
    writeFileSync(at(12, "foto.png"), f.png(400, 300, f.RED));
    await wrong(12, mac, /not yellow/);
  });
  macTest("13: a JPEG 800 wide, the original untouched", async () => {
    const mac = await prepared(13);
    await wrong(13, mac, /foto-kecil\.jpg is missing/);
    sips("-s", "format", "jpeg", "--resampleWidth", "800", at(13, "foto.png"), "--out", at(13, "foto-kecil.jpg"));
    await right(13, mac);
    writeFileSync(at(13, "foto.png"), f.png(800, 533, f.RED));
    await wrong(13, mac, /original/);
  });
  macTest("14: the picture after the first paragraph", async () => {
    const mac = await prepared(14);
    await wrong(14, mac, /0 pictures/);
    withPicture(1);
    await right(14, mac);
    withPicture(0);
    await wrong(14, mac, /not between the first and the second/);
  });
  test("20: the six amounts in the first column", async () => {
    const mac = await prepared(20);
    await wrong(20, mac, /angka\.csv is missing/);
    writeFileSync(at(20, "angka.csv"), `${f.AMOUNTS.map((n) => `${n},,,`).join("\n")}\n,,,\n`);
    await right(20, mac);
    writeFileSync(at(20, "angka.csv"), `${String.fromCharCode(0xfeff)}${f.AMOUNTS.map((n) => `"${n.toLocaleString("id-ID")},00";;`).join("\r\n")}\r\n`);
    await right(20, mac);
    writeFileSync(at(20, "angka.csv"), f.AMOUNTS.slice(1).join("\n"));
    await wrong(20, mac, /amount 1/);
  });
  macTest("21: both written and both windows there", async () => {
    const mac = await prepared(21);
    await wrong(21, mac, /satu\.rtf/);
    writeFileSync(at(21, "satu.rtf"), f.rtf([f.ONE, "lanjut"]));
    writeFileSync(at(21, "dua.rtf"), f.rtf([`${f.TWO} selesai`]));
    mac.world.ps = "41 /System/Applications/TextEdit.app/Contents/MacOS/TextEdit\n";
    const window = { pid: 41, x: 0, y: 0, w: 500, h: 500 };
    mac.world.screen = { windows: [window], screens: [] };
    await wrong(21, mac, /1 windows/);
    mac.world.screen.windows.push(window);
    await right(21, mac);
  });
  macTest("23: a heading and three list items", async () => {
    const mac = await prepared(23);
    await wrong(23, mac, /rencana\.docx is missing/);
    docx(["beras", "telur", "kopi"]);
    await right(23, mac);
    docx(["beras", "telur"]);
    await wrong(23, mac, /paragraph 4/);
  });
});

describe("answers, pages and the Mac's own numbers", () => {
  test("9, 17, 22 read the answer file", async () => {
    for (const [id, good, bad] of [[9, "Itu m.txt, kodenya 7413.", "Itu p.txt, kodenya 7413."], [17, "Kodenya 5829.", "Kodenya 58290."], [22, "Hasilnya 172.500", "Hasilnya 1.172.500"]] as const) {
      const mac = await prepared(id);
      expect((await judged(id, mac)).code).toBe(75);
      await wrong(id, mac, /answer does not hold/, "");
      await right(id, mac, good);
      await wrong(id, mac, /answer does not hold/, bad);
    }
    await right(22, fake(), "172500");
  });
  test("15, 16 and 18 are judged by what the server got", async () => {
    const form = { name: "Rina Putri", town: "Denpasar", date: "2027-02-17", pay: "tunai", agree: true };
    const cases: [number, RegExp, object, object, RegExp][] = [
      [15, /no form/, { form }, { form: { ...form, agree: false } }, /agree/],
      [15, /no form/, { form }, { form: { ...form, pay: "transfer" } }, /pay "transfer", not "tunai"/],
      [16, /not chosen/, { picked: "foto.png" }, { picked: "foto.png", file: { name: "foto.png", size: 9 } }, /was sent/],
      [18, /checked good 1/, { checked: CHEAPEST }, { checked: CHEAPEST.slice(1) }, /checked good/],
    ];
    for (const [id, before, good, bad, why] of cases) {
      const mac = await prepared(id);
      await wrong(id, mac, before);
      writeFileSync(at(id, "state.json"), JSON.stringify(good));
      await right(id, mac);
      writeFileSync(at(id, "state.json"), JSON.stringify(bad));
      await wrong(id, mac, why);
    }
  });
  test("the server keeps what a page sends at once and answers only its own host", async () => {
    const dir = join(ROOT, RUN, "web");
    mkdirSync(dir, { recursive: true });
    const server = serveTask(16, dir);
    const url = `http://127.0.0.1:${server.port}`;
    try {
      expect(await (await fetch(url)).text()).toContain('type="file"');
      await fetch(`${url}/state`, { method: "POST", body: JSON.stringify({ picked: "foto.png" }) });
      const form = new FormData();
      form.set("file", new File(["abc"], "foto.png"));
      await fetch(`http://localhost:${server.port}/upload`, { method: "POST", body: form });
      expect(JSON.parse(readFileSync(join(dir, "state.json"), "utf8"))).toEqual({ picked: "foto.png", file: { name: "foto.png", size: 3 } });
      for (const host of ["evil.example", `127.0.0.1:${server.port! + 1}`]) expect((await fetch(url, { headers: { host } })).status).toBe(403);
    } finally {
      await server.stop(true);
    }
  });
  test("19: two halves of the screen", async () => {
    const mac = await prepared(19);
    mac.world.ps = "1 /x/TextEdit.app/Contents/MacOS/TextEdit\n2 /x/Preview.app/Contents/MacOS/Preview\n";
    const half = { y: 25, w: 700, h: 800 };
    mac.world.screen = { screens: [{ x: 0, y: 25, w: 1440, h: 800 }], windows: [{ pid: 1, x: 100, ...half }, { pid: 2, x: 720, ...half }] };
    await wrong(19, mac, /TextEdit window fills the left/);
    mac.world.screen.windows[0]!.x = 8;
    await right(19, mac);
  });
  test("24: Calculator started behind, in front at the end; ended only when it did not run before", async () => {
    const calculator = "5 /System/Applications/Calculator.app/Contents/MacOS/Calculator\n";
    for (const before of ["", calculator]) {
      const mac = fake();
      mac.world.ps = before;
      await prepared(24, mac);
      expect(mac.ran.filter((a) => a[0] === "/usr/bin/open")).toEqual(before ? [] : [["/usr/bin/open", "-g", "-a", "Calculator"]]);
      await wrong(24, mac, /not Calculator/);
      mac.world.front = "com.apple.calculator";
      await right(24, mac);
      mac.world.ps = calculator;
      await cli(mac, "clean", "24", "--run", RUN);
      expect(mac.killed).toEqual(before ? [] : [5]);
      expect((await cli(mac, "prepare", "24", "--run", RUN)).code).toBe(75);
      expect(existsSync(dirOf(24))).toBe(false);
    }
  });
  // Task 16 keeps "Unggah berkas": the upload is what that task is about, so it is left out here.
  test("no label of the other pages, nor Kalkulator in the Dock, is a risky word of the engine", () => {
    const html = [15, 18].map((id) => PAGES[id]!().replace(/<(script|style)>[\s\S]*?<\/\1>/g, "")).join("");
    const labels = [...html.split(/<[^>]*>/), ...[...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]!), "Kalkulator"].filter((l) => l.trim());
    expect(labels.map((l) => l.trim())).toEqual(expect.arrayContaining(["Tunai", "Transfer", "Catat sebagai anggota", "Simpan data"]));
    // "Transfer" is a risky word, but the other radio button: the task never presses it.
    expect(labels.filter((l) => riskOf([l]) || isOtherRisk(l))).toEqual([" Transfer"]);
  });
  test("25: loudness is judged and put back; a start inside the wanted range is moved away", async () => {
    const mac = fake();
    mac.world.loudness = 30;
    await prepared(25, mac);
    await wrong(25, mac, /loudness is 70/);
    mac.world.loudness = 33;
    await right(25, mac);
    await cli(mac, "clean", "25", "--run", RUN);
    expect(mac.world.loudness).toBe(30);
  });
  macTest("a pixel is read from a picture with transparency too", async () => {
    const path = join(ROOT, RUN, "alpha.png"); // 2x2 RGBA
    writeFileSync(path, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGM4kWL0H4QZYAwAVEAJdaZokMIAAAAASUVORK5CYII=", "base64"));
    expect(await pixel(thisMac, path, 1, 1)).toEqual([200, 100, 50]);
  });
});
