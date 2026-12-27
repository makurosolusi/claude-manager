import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import { MESSAGE_TURN_HEAD } from "../src/peers/peers.turn.text.ts";
import { ChatIndex, chatsDbPath } from "../src/search/search.index.ts";
import { lastSentence, LINE_MAX, lineOf } from "../src/search/search.line.ts";
import { ChatReader } from "../src/search/search.reader.ts";
import type { MinePage } from "../src/search/search.said.ts";
import { startChatSearch } from "../src/search/search.service.ts";
import type { ChatLast, ChatSearchPage } from "../src/search/search.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { MINE_PAGE, searchModule } from "../src/server/search.api.ts";
import { matterBlock } from "../src/tasks/matter.line.ts";
import { replyBlock } from "../src/tasks/reply.line.ts";
import { TOKEN_HEADER } from "../src/server/write.guard.ts";
import { TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { useTempHome } from "./test.home.ts";

// test-only: made-up transcripts in a temp HOME.
const home = useTempHome();
const BASE_TS = Date.parse("2026-12-20T08:00:00.000Z");
let clock = 0;
beforeEach(() => { clock = 0; });

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
interface Line { type: string; [k: string]: unknown }
const at = () => new Date(BASE_TS + ++clock * 60_000).toISOString();
const user = (text: string, extra: object = {}): Line => ({ type: "user", uuid: crypto.randomUUID(), timestamp: at(), message: { role: "user", content: text }, ...extra });
const answer = (text: string, more: object[] = []): Line => ({ type: "assistant", uuid: crypto.randomUUID(), timestamp: at(), message: { role: "assistant", model: "m", content: [...more, { type: "text", text }] } });
const toolResult = (text: string): Line => ({ type: "user", uuid: crypto.randomUUID(), timestamp: at(), toolUseResult: { stdout: text }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: text }] } });

const fileOf = (id: string, project = "toko") => join(home.claude, "projects", `-w-${project.replaceAll("/", "-")}`, `${id}.jsonl`);
function chat(id: string, lines: Line[], project = "toko"): string {
  const path = fileOf(id, project);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((l) => `${JSON.stringify({ sessionId: id, cwd: `/w/${project}`, ...l })}\n`).join(""));
  return path;
}
/** An index brought up to date with the transcripts. */
async function built(ix = ChatIndex.open()): Promise<ChatIndex> {
  await new ChatReader(ix, () => undefined).pass();
  return ix;
}
const texts = (ix: ChatIndex, q: string, folders?: string[]) => ix.find(q, 20, folders).map((f) => f.text);

describe("what is searched", () => {
  test("a word that is only in an answer is found, with the owner's message it answers", async () => {
    const ask = user("kenapa halaman ini lambat?");
    chat(uuid(1), [ask, answer("Karena tombol simpan memuat semua gambar.")]);
    const hit = (await built()).find("tombol simpan", 5)[0]!;
    expect(hit).toMatchObject({ session: uuid(1), role: "assistant", near: ask.uuid as string, cwd: "/w/toko" });
    expect(hit.text).toContain("tombol simpan");
  });

  test("tool output, thinking, app notes, commands, reminders and workers' reports are not", async () => {
    chat(uuid(1), [
      user("mulai dari sini"),
      answer("beres", [{ type: "thinking", thinking: "zebrapikir" }, { type: "tool_use", id: "t", name: "Bash", input: { command: "echo zebraperintah" } }]),
      toolResult("zebrakeluaran"),
      user("[claude-manager] Reminder R-1: zebracatatan"),
      user("<command-name>/zebraslash</command-name>"),
      user("<task-notification><task-id>a</task-id><result>zebrapekerja</result></task-notification>"),
      user('<agent-message from="a1">\nzebralapor\n</agent-message>'),
      user("zebrarangkuman", { isCompactSummary: true }),
      user("zebrameta", { isMeta: true }),
      { ...answer("zebracabang"), isSidechain: true },
      user("lanjut <system-reminder>zebraingat</system-reminder>"),
    ]);
    const ix = await built();
    expect(texts(ix, "zebra")).toEqual([]);
    expect(texts(ix, "lanjut")).toEqual(["lanjut"]);
  });

  test("another person's words in a message turn, and the answer that repeats them, are not; his next message is", async () => {
    chat(uuid(1), [user("pagi kelinci"), user(`${MESSAGE_TURN_HEAD}T1 from Budi: rahasiakelinci`), answer("Budi bilang rahasiakelinci"), user("terima kasih kelinci"), answer("sama-sama kelinci")]);
    expect(texts(await built(), "rahasiakelinci")).toEqual([]);
    expect(texts(await built(), "kelinci")).toHaveLength(3);
  });

  test("what the app puts before the first message of a started manager is not, also when a message turn comes that way", async () => {
    const head = "You are elang (elang@toko), machine laptop, project toko.\n\nclaude-manager's features (owner's words → command). gajahfitur\n\nFull brain: /x (gajahotak)\n\n";
    chat(uuid(1), [user(`${head}rapikan gajah`), user(`${head}${MESSAGE_TURN_HEAD}T1 from Budi: gajahrahasia`), answer("Budi bilang gajahrahasia")]);
    const ix = await built();
    expect(texts(ix, "gajah")).toEqual(["rapikan gajah"]);
    expect(texts(ix, "machine")).toEqual([]);
  });

  /** A message that arrived while Claude was working: an attachment, no user line. */
  const queued = (prompt: string, extra: object = {}): Line => ({ type: "attachment", uuid: crypto.randomUUID(), timestamp: at(), attachment: { type: "queued_command", commandMode: "prompt", prompt, ...extra } });

  test("his message sent while Claude was working is in once, under the id it was sent with", async () => {
    const sent = crypto.randomUUID();
    const path = chat(uuid(1), [user("mulai rusa"), queued("tambah rusa di tengah", { source_uuid: sent })]);
    const ix = await built();
    appendFileSync(path, `${JSON.stringify({ sessionId: uuid(1), cwd: "/w/toko", ...answer("beres") })}\n`);
    await built(ix);
    const hits = ix.find("tengah", 5);
    expect(hits.map((h) => [h.message, h.near, h.role])).toEqual([[sent, sent, "user"]]);
  });

  test("a queued line of a peer or of the app is not", async () => {
    chat(uuid(1), [
      user("mulai"),
      queued("kancilpeer", { origin: { kind: "peer" } }),
      queued('<agent-message from="a1">\nkancillapor\n</agent-message>'),
      queued("<task-notification><result>kancilpekerja</result></task-notification>", { commandMode: "task-notification" }),
      queued("[claude-manager] Reminder R-1: kancilcatatan"),
      queued(`${MESSAGE_TURN_HEAD}T1 from Budi: kancilrahasia`),
    ]);
    expect(texts(await built(), "kancil")).toEqual([]);
  });

  test("a line that only names a queued command changes nothing", async () => {
    chat(uuid(1), [user("pagi"), { type: "progress", data: { type: "queued_command" } }, answer("jawaban tapir")]);
    expect(texts(await built(), "tapir")).toEqual(["jawaban tapir"]);
  });

  test("a message turn that is read in two steps stays out", async () => {
    const path = chat(uuid(1), [user("pagi"), user(`${MESSAGE_TURN_HEAD}T1 from Budi: hai`)]);
    const ix = await built();
    appendFileSync(path, `${JSON.stringify({ sessionId: uuid(1), cwd: "/w/toko", ...answer("Budi menulis musangrahasia") })}\n`);
    await built(ix);
    expect(texts(ix, "musangrahasia")).toEqual([]);
  });

  test("his Telegram words are found without the app's label", async () => {
    chat(uuid(1), [user(`${TELEGRAM_LABEL}\ntolong cek gudang`)]);
    const ix = await built();
    expect(texts(ix, "gudang")).toEqual(["tolong cek gudang"]);
    expect(texts(ix, "pairing")).toEqual([]);
  });

  test("secrets are masked before they are stored", async () => {
    const key = `ghp_${"a1B2c3D4e5".repeat(4)}`;
    chat(uuid(1), [user(`pakai kunci ${key} untuk rilis`)]);
    const ix = await built();
    expect(texts(ix, "kunci")[0]).toBe("pakai kunci *** untuk rilis");
    ix.close();
    for (const tail of ["", "-wal"]) {
      const file = Bun.file(`${chatsDbPath()}${tail}`);
      if (await file.exists()) expect(Buffer.from(await file.bytes()).includes(key)).toBe(false);
    }
  });
});

describe("how it is matched", () => {
  test("newest first, the words together before the words apart, starts of words too, accents and case aside", async () => {
    chat(uuid(1), [user("tombol simpan lama"), user("simpan dulu, baru tombol"), user("Tombol Simpan baru"), user("simpanan kafé")]);
    const ix = await built();
    expect(texts(ix, "tombol simpan")).toEqual(["Tombol Simpan baru", "tombol simpan lama", "simpan dulu, baru tombol"]);
    expect(texts(ix, "simp")).toHaveLength(4);
    expect(texts(ix, "CAFE")).toEqual([]);
    expect(texts(ix, "kafe")).toEqual(["simpanan kafé"]);
    for (const q of ["", "a", '"', "* OR", "text:", "NEAR("]) expect(() => ix.find(q, 5)).not.toThrow();
    expect(ix.find("a", 5)).toEqual([]);
  });

  test("one project: its folder and those inside it, not its neighbour", async () => {
    chat(uuid(1), [user("cari gajah satu")], "toko");
    chat(uuid(2), [user("cari gajah dua")], "toko/web");
    chat(uuid(3), [user("cari gajah tiga")], "toko-lama");
    const ix = await built();
    expect(texts(ix, "gajah")).toHaveLength(3);
    expect(texts(ix, "gajah", ["/w/toko"]).sort()).toEqual(["cari gajah dua", "cari gajah satu"]);
    expect(texts(ix, "gajah", ["/w/none"])).toEqual([]);
  });
});

describe("following the chats", () => {
  test("new messages are added once; a line still being written waits", async () => {
    const path = chat(uuid(1), [user("satu badak")]);
    const ix = await built();
    const next = JSON.stringify({ sessionId: uuid(1), cwd: "/w/toko", ...user("dua badak") });
    appendFileSync(path, next.slice(0, 40));
    await built(ix);
    expect(texts(ix, "badak")).toHaveLength(1);
    appendFileSync(path, `${next.slice(40)}\n`);
    await built(ix);
    await built(ix);
    expect(texts(ix, "badak")).toEqual(["dua badak", "satu badak"]);
  });

  test("a deleted chat leaves, one written anew is read again", async () => {
    chat(uuid(1), [user("hapus panda")]);
    const path = chat(uuid(2), [user("simpan panda"), user("panjang sekali supaya berkasnya lebih besar")]);
    const ix = await built();
    rmSync(fileOf(uuid(1)));
    writeFileSync(path, `${JSON.stringify({ sessionId: uuid(2), cwd: "/w/toko", ...user("panda baru") })}\n`);
    await built(ix);
    expect(texts(ix, "panda")).toEqual(["panda baru"]);
    ix.close();
    expect(Buffer.from(await Bun.file(chatsDbPath()).bytes()).includes("hapus panda")).toBe(false);
  });

  /** The index's files as text, while it is open. */
  const onDisk = async () => (await Promise.all(["", "-wal"].map(async (t) => { const f = Bun.file(`${chatsDbPath()}${t}`); return (await f.exists()) ? Buffer.from(await f.bytes()).toString("latin1") : ""; }))).join("");
  /** Many different words, so the index has more than one page of everything. */
  const wordsOf = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${"qxzvkj"[i % 6]}${tag}${i.toString(36)}`);

  test("the words of a deleted chat leave the whole file, in short steps; words another chat uses stay findable", async () => {
    const gone = wordsOf("hilang", 3000);
    for (let c = 0; c < 6; c++) chat(uuid(10 + c), Array.from({ length: 100 }, (_, i) => user(`tetap ${wordsOf(`simpan${c}`, 100)[i]} umum`)), "tetap");
    chat(uuid(1), Array.from({ length: 300 }, (_, i) => user(`umum ${gone.slice(i * 10, i * 10 + 10).join(" ")}`)), "rahasiafolder");
    const ix = await built();
    chat(uuid(20), [user("sesudahnya umum juga")], "tetap");
    await built(ix);
    expect(await onDisk()).toContain("hilang");
    rmSync(fileOf(uuid(1), "rahasiafolder"));
    const { longestMs, steps } = await new ChatReader(ix, () => undefined).pass();
    const left = await onDisk();
    expect(gone.filter((w) => left.includes(w))).toEqual([]);
    expect(left).not.toContain("hilang");
    expect(left).not.toContain("rahasiafolder");
    expect(steps).toBeGreaterThan(5);
    expect(longestMs).toBeLessThan(250); // a page waits for one step at most (usually a few ms; a busy machine takes longer)
    expect(texts(ix, "umum")).toHaveLength(20);
    expect(texts(ix, "sesudah")).toEqual(["sesudahnya umum juga"]);
    expect(texts(ix, "qsimpan00")).toEqual(["tetap qsimpan00 umum"]);
    // Said again elsewhere, the word is found by its start again.
    chat(uuid(2), [user(`kembali ${gone[7]}`)]);
    await built(ix);
    expect(texts(ix, gone[7]!.slice(0, 6))).toEqual([`kembali ${gone[7]}`]);
  }, 20_000);

  test("a clearing that was cut goes on at the next start", async () => {
    chat(uuid(1), [user("hapus kudanil sekarang")]);
    chat(uuid(2), [user("simpan yang lain")]);
    const ix = await built();
    ix.drop(uuid(1));
    rmSync(fileOf(uuid(1)));
    ix.sweep(100);
    ix.close();
    const again = await built(ChatIndex.open());
    expect(await onDisk()).not.toContain("kudanil");
    expect(texts(again, "simpan")).toEqual(["simpan yang lain"]);
  });

  test("a broken index starts over and finds everything again; the file is the owner's only", async () => {
    chat(uuid(1), [user("temukan rusa")]);
    (await built()).close();
    for (const tail of ["-wal", "-shm"]) rmSync(`${chatsDbPath()}${tail}`, { force: true });
    writeFileSync(chatsDbPath(), "not a database at all, but long enough to look like one".repeat(200));
    const said: string[] = [];
    const ix = ChatIndex.open(undefined, (l) => said.push(l));
    expect(ix.complete).toBe(false);
    expect(said).toHaveLength(1);
    await built(ix);
    expect(texts(ix, "rusa")).toEqual(["temukan rusa"]);
    expect(ix.complete).toBe(true);
    expect(statSync(chatsDbPath()).mode & 0o777).toBe(0o600);
  });

  test("an index of version 2 is thrown away and read again", async () => {
    chat(uuid(1), [user("temukan lembu")]);
    const old = await built();
    old.close();
    const db = new Database(chatsDbPath());
    db.run("PRAGMA user_version = 2");
    db.close();
    const said: string[] = [];
    const ix = ChatIndex.open(undefined, (l) => said.push(l));
    expect(said).toEqual([expect.stringContaining("version 2")]);
    expect(ix.complete).toBe(false);
    expect(texts(ix, "lembu")).toEqual([]);
    await built(ix);
    expect(texts(ix, "lembu")).toEqual(["temukan lembu"]);
  });

  test("a line longer than the limit is passed over, the next one is read", async () => {
    const big = user("raksasa");
    chat(uuid(1), [{ ...big, message: { role: "user", content: [{ type: "text", text: "raksasa" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(40 * 1024 * 1024) } }] } }, user("sesudahnya koala")]);
    const ix = await built();
    expect(texts(ix, "koala")).toHaveLength(1);
    expect(texts(ix, "raksasa")).toEqual([]);
  });
});

describe("the line of a result", () => {
  test("stays short, around the words, and marks them", () => {
    const { line, marks } = lineOf(`${"pembuka yang panjang ".repeat(20)}di sini **tombol simpan** ada\n\n${"penutup ".repeat(40)}`, ["tombol", "simpan"]);
    expect(line.length).toBeLessThanOrEqual(LINE_MAX + 2);
    expect(marks.map(([a, b]) => line.slice(a, b))).toEqual(["tombol", "simpan"]);
    expect(line).not.toContain("*");
  });
  test("marks an accented word at its own place", () => {
    const { line, marks } = lineOf("İstanbul kafé", ["kafe"]);
    expect(marks.map(([a, b]) => line.slice(a, b))).toEqual(["kafé"]);
  });
  test("the last sentence of an answer", () => {
    expect(lastSentence("Sudah.\n\n- satu\n- dua\n\nVersi 3.31.1 terbit. Mau saya lanjut?")).toBe("Mau saya lanjut?");
    expect(lastSentence("Selesai")).toBe("Selesai");
  });
});

describe("GET /api/search", () => {
  const TOKEN = "t".repeat(64);
  let db: Database;
  let stop = () => undefined as void;
  beforeEach(() => { db = openDb(); });
  afterEach(() => { stop(); stop = () => undefined; db.close(); setPrivacy(false); });
  const ask = async <T>(path: string, headers: Record<string, string> = { [TOKEN_HEADER]: TOKEN }, agent = false, readOnly = false): Promise<{ status: number; body: T }> => {
    const req = new Request(`http://127.0.0.1:1${path}`, { headers });
    if (agent) markActor(req, "manager:abc");
    const res = (await searchModule.read(db, new URL(req.url), req, { readOnly, token: readOnly ? null : TOKEN } as never, 1))!;
    return { status: res.status, body: (await res.json()) as T };
  };
  const ready = async () => {
    await sync(db);
    stop = startChatSearch(false);
    for (let i = 0; i < 200 && (await ask<ChatSearchPage>("/api/search?q=xx")).body.state !== "ready"; i++) await Bun.sleep(10);
  };

  test("a hit names its project, title, time and line; an archived chat is labelled", async () => {
    chat(uuid(1), [user("baru"), user("Rapikan tombol di halaman masuk"), answer("Tombol simpan sudah rapi.")]);
    await ready();
    db.run("UPDATE sessions SET archived_at = '2027-01-01T00:00:00Z'");
    const { body } = await ask<ChatSearchPage>("/api/search?q=simpan");
    expect(body.state).toBe("ready");
    expect(body.hits).toEqual([expect.objectContaining({ session: uuid(1), project: "toko", root: "/w/toko", title: "Rapikan tombol di halaman masuk", line: "Tombol simpan sudah rapi.", marks: [[7, 13]], archived: true, role: "assistant" })]);
    expect((await ask<ChatLast>(`/api/search/last?session=${uuid(1)}`)).body.last).toMatchObject({ role: "assistant", line: "Tombol simpan sudah rapi." });
  });

  test("a chat deleted a moment ago is not shown, also before the reading noticed", async () => {
    chat(uuid(1), [user("cari unta")]);
    await ready();
    rmSync(fileOf(uuid(1)));
    expect((await ask<ChatSearchPage>("/api/search?q=unta")).body.hits).toEqual([]);
  });

  test("without an index it says it is still reading, never that nothing matches", async () => {
    chat(uuid(1), [user("cari unta")]);
    expect((await ask<ChatSearchPage>("/api/search?q=unta")).body).toEqual({ hits: [], state: "reading" });
  });

  test("privacy mode masks paths in the line, the title and the project", async () => {
    chat(uuid(1), [user("buka /opt/rahasia/berkas.txt lalu cek serigala")]);
    await ready();
    setPrivacy(true);
    const { body } = await ask<ChatSearchPage>("/api/search?q=serigala");
    expect(body.hits).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("/opt/rahasia");
    expect(JSON.stringify(body)).not.toContain('"/w/toko"');
  });

  const mine = async (more = "", id = uuid(1)) => (await ask<MinePage>(`/api/search/mine?session=${id}${more}`)).body;

  test("mine: only his messages of that chat, newest first, without the app's lines", async () => {
    const source = { id: "msg_01", mine: false, at: null, text: "kutipan jerapah" };
    chat(uuid(1), [
      user("satu"),
      answer("jawaban"),
      user(`${replyBlock(source)}dua`),
      user(`${matterBlock({ task: null, name: null, state: null, left: 0, pieces: [{ ...source, kind: "answer" }] })}dua lagi`),
      user('tiga\n\n[Owner is pointing at: button "Simpan" on /x (ref a1)]'),
      user("empat\n\n[msg 0a1b2c]"),
    ]);
    chat(uuid(2), [user("milik chat lain")]);
    await ready();
    const page = await mine();
    expect(page.messages.map((m) => m.line)).toEqual(["empat", "tiga", "dua lagi", "dua", "satu"]);
    expect(page).toMatchObject({ before: null, state: "ready" });
    expect(page.messages[0]!.at > page.messages[1]!.at).toBe(true);
    expect((await mine("", uuid(2))).messages.map((m) => m.line)).toEqual(["milik chat lain"]);
    expect((await mine("&q=jerapah")).messages).toEqual([]);
  });

  test("mine: older pages have no gaps or repeats, and `q` looks through the whole chat", async () => {
    const total = MINE_PAGE * 2 + 3;
    chat(uuid(1), Array.from({ length: total }, (_, i) => user(i === 0 ? "paling awal Jerapah" : `pesan ${i}`)));
    await ready();
    const seen: string[] = [];
    let before: number | null = null;
    do {
      const page: MinePage = await mine(before === null ? "" : `&before=${before}`);
      seen.push(...page.messages.map((m) => m.line));
      before = page.before;
    } while (before !== null);
    expect(seen).toEqual([...Array.from({ length: total - 1 }, (_, i) => `pesan ${total - 1 - i}`), "paling awal Jerapah"]);
    expect((await mine("&q=jerapah%20awal")).messages.map((m) => m.line)).toEqual(["paling awal Jerapah"]);
  });

  test("mine: privacy mode masks paths, and the filter does not find what is hidden", async () => {
    chat(uuid(1), [user("buka /opt/rahasia/berkas.txt lalu cek serigala")]);
    await ready();
    setPrivacy(true);
    const page = await mine("&q=serigala");
    expect(page.messages).toHaveLength(1);
    expect(JSON.stringify(page)).not.toContain("/opt/rahasia");
    expect((await mine("&q=rahasia")).messages).toEqual([]);
  });

  test("the owner's page only: no token, an agent and a read-only dashboard are refused, as for a transcript", async () => {
    for (const path of ["/api/search?q=unta", `/api/search/last?session=${uuid(1)}`, `/api/search/mine?session=${uuid(1)}`]) {
      expect((await ask(path, {})).status).toBe(403);
      expect((await ask(path, undefined, true)).status).toBe(403);
      expect((await ask(path, undefined, false, true)).status).toBe(403);
    }
    for (const bad of ["last?session=../x", "mine?session=../x", "mine", `mine?session=${uuid(1)}&before=0`, `mine?session=${uuid(1)}&before=x`, `mine?session=${uuid(1)}&before=`]) {
      expect((await ask(`/api/search/${bad}`)).status).toBe(400);
    }
  });
});
