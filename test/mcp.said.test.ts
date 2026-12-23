import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { emptyState, saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { RECALL_OUTPUT_MAX, saidTools, trimWorkers } from "../src/mcp/mcp.said.ts";
import { MESSAGE_DENY } from "../src/policy/message.lock.ts";
import { ChatIndex, chatsDbPath } from "../src/search/search.index.ts";
import { ChatReader } from "../src/search/search.reader.ts";
import { useTempHome } from "./test.home.ts";

// test-only: made-up transcripts and host state in a temp HOME.
const home = useTempHome();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BASE_TS = Date.parse("2026-12-20T08:00:00.000Z");
let clock = 0;
const at = () => new Date(BASE_TS + ++clock * 60_000).toISOString();
const user = (text: string, extra: object = {}) => ({ type: "user", uuid: crypto.randomUUID(), timestamp: at(), message: { role: "user", content: text }, ...extra });
const answer = (text: string) => ({ type: "assistant", uuid: crypto.randomUUID(), timestamp: at(), message: { role: "assistant", model: "m", content: [{ type: "text", text }] } });
const condensed = () => user("This session is being continued from a previous conversation. Summary: nothing kept.", { isCompactSummary: true });

function chat(session: string, lines: object[], cwd = "/w/toko"): void {
  const path = join(home.claude, "projects", cwd.replaceAll("/", "-"), `${session}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((l) => `${JSON.stringify({ cwd, ...l })}\n`).join(""));
}
const record = (id: string, more: Partial<ManagerRecord> = {}) => ({ id, cwd: "/w/toko", projectKey: "toko", ...more }) as ManagerRecord;
const managers = (...list: ManagerRecord[]) => saveState({ ...emptyState(), managers: list });
const index = async () => {
  const ix = ChatIndex.open();
  await new ChatReader(ix, () => undefined).pass();
  ix.close();
};
async function recall(query: unknown, args: object = {}, managerId = uuid(1)): Promise<{ text: string; error: boolean }> {
  const r = await saidTools({ managerId }).find((t) => t.name === "chat_recall")!.handler({ query, ...args });
  return { text: r.content[0]!.text, error: r.isError === true };
}

const NAMES = ["anggrek", "bakung", "cempaka", "dahlia", "edelwis", "flamboyan", "gardenia", "hortensia", "iris", "jasmine", "kamboja", "lavender", "melati", "nusaindah", "oleander", "peony", "rafflesia", "seruni", "teratai", "ubiungu", "violet", "wijaya", "xerofit", "yarrow", "zinnia", "akasia", "beringin", "cemara", "damar", "eboni"];
const fact = (n: number) => `keputusan ${NAMES[n]}: port layanan ${NAMES[n]} adalah ${4000 + n}`;

describe("chat_recall", () => {
  test("all 30 facts said before a condensing are found, with time, speaker, words and link", async () => {
    managers(record(uuid(1)));
    chat(uuid(1), [...NAMES.flatMap((_, n) => [n % 2 ? answer(fact(n)) : user(fact(n))]), condensed(), answer("lanjut kerja")]);
    await index();
    let found = 0;
    for (const [n, name] of NAMES.entries()) {
      const r = await recall(`port ${name}`);
      expect(r.error).toBe(false);
      if (r.text.includes(fact(n))) found++;
      expect(r.text).toContain(n % 2 ? "manager:" : "owner:");
    }
    expect(found).toBe(30);
    const one = await recall("melati");
    expect(one.text).toContain("2026-12-20T08:");
    expect(one.text).toContain(`#/workspace?chat=${uuid(1)}&locate=said`);
  });

  test("a question with words that were never said still finds the fact; best match first, then newest", async () => {
    managers(record(uuid(1)));
    chat(uuid(1), [user("warna tombol biru"), user("warna latar putih"), answer("tombol simpan dipindah")]);
    await index();
    const text = (await recall("berapakah warna tombol")).text;
    expect(text.indexOf("warna tombol biru")).toBeGreaterThan(-1);
    expect(text.indexOf("warna tombol biru")).toBeLessThan(text.indexOf("tombol simpan dipindah"));
    expect(text.indexOf("tombol simpan dipindah")).toBeLessThan(text.indexOf("warna latar putih"));
  });

  test("earlier parts of this chat are searched; another session's and another project's words are not", async () => {
    managers(
      record(uuid(1), { sessionId: uuid(2), pastSessions: { [uuid(1)]: "2026-12-20T09:00:00.000Z" }, continuedFrom: { session: uuid(3) } }),
      record(uuid(3)),
      record(uuid(4)),
      record(uuid(5), { projectKey: "lain", cwd: "/w/lain" }),
    );
    chat(uuid(1), [user("kelapa sebelum clear")]);
    chat(uuid(2), [user("kelapa sesudah clear")]);
    chat(uuid(3), [user("kelapa dari chat lama")]);
    chat(uuid(4), [user("kelapa rahasia sebelah")]);
    chat(uuid(5), [user("kelapa proyek lain")], "/w/lain");
    await index();
    const text = (await recall("kelapa")).text;
    for (const own of ["sebelum clear", "sesudah clear", "dari chat lama"]) expect(text).toContain(own);
    expect(text).not.toContain("sebelah");
    expect(text).not.toContain("proyek lain");
    expect((await recall("kelapa", {}, uuid(4))).text).not.toContain("clear");
  });

  test("an earlier chat of another project is never followed", async () => {
    managers(record(uuid(1), { continuedFrom: { session: uuid(5) } }), record(uuid(5), { projectKey: "lain" }));
    chat(uuid(1), [user("pisang sendiri")]);
    chat(uuid(5), [user("pisang proyek lain")]);
    await index();
    expect((await recall("pisang")).text).not.toContain("proyek lain");
  });

  test("a caller without a chat of its own gets nothing", async () => {
    managers(record(uuid(1)));
    chat(uuid(1), [user("mangga")]);
    await index();
    const r = await recall("mangga", {}, "terminal");
    expect(r.error).toBe(true);
    expect(r.text).not.toContain("mangga");
  });

  test("quotes and odd characters do not throw", async () => {
    managers(record(uuid(1)));
    chat(uuid(1), [user('jambu "merah" (matang)')]);
    await index();
    for (const q of ['"', "'", '" OR 1=1 --', "jambu AND (", "*:^-{}", "NEAR(jambu", "😀", "", "a", "x".repeat(5000)]) expect((await recall(q)).error).toBe(false);
    expect((await recall('"jambu" OR (')).text).toContain("merah");
    expect((await recall(undefined)).error).toBe(false);
  });

  test("secrets are masked, at most 10 hits, and the whole answer stays under the cap", async () => {
    managers(record(uuid(1)));
    const long = `${"kata ".repeat(200)}durian ${"lagi ".repeat(200)}`;
    chat(uuid(1), [user("durian API_KEY=abcd1234efgh"), ...Array.from({ length: 20 }, (_, i) => user(`${long} nomor ${i}`))]);
    await index();
    expect((await recall("durian API")).text).not.toContain("abcd1234efgh");
    const r = await recall("durian", { limit: 50 });
    expect(r.text.length).toBeLessThanOrEqual(RECALL_OUTPUT_MAX);
    expect(r.text.match(/ owner: /g)!.length).toBeLessThanOrEqual(10);
    expect((await recall("durian", { limit: 2 })).text.match(/ owner: /g)).toHaveLength(2);
  });

  test("a missing or unreadable index is said so and never created or thrown away", async () => {
    managers(record(uuid(1)));
    const missing = await recall("nanas");
    expect(missing).toMatchObject({ error: true });
    expect(existsSync(chatsDbPath())).toBe(false);
    mkdirSync(dirname(chatsDbPath()), { recursive: true });
    writeFileSync(chatsDbPath(), "not a database, but not ours to delete");
    expect((await recall("nanas")).error).toBe(true);
    expect(readFileSync(chatsDbPath(), "utf8")).toBe("not a database, but not ours to delete");
  });

  test("is shut in a message turn from another person", () => {
    const denies = (name: string) => MESSAGE_DENY.some((d) => name.startsWith(d.slice(0, -1)));
    expect(denies("mcp__cm__chat_recall")).toBe(true);
  });
});

describe("trimWorkers", () => {
  const worker = (n: number, status: string) => ({ taskId: `t${n}`, status, result: "long report", ...(status === "running" ? {} : { endedAt: at() }) });
  test("keeps the ones still going and the last 10 ended, without results, and counts the rest", () => {
    const list = [...Array.from({ length: 25 }, (_, i) => worker(i, "completed")), worker(90, "running"), worker(91, "paused")];
    const out = trimWorkers({ workers: list }) as { workers: { taskId: string }[]; more: number };
    expect(out.workers.map((w) => w.taskId)).toEqual(["t90", "t91", ...Array.from({ length: 10 }, (_, i) => `t${24 - i}`)]);
    expect(out.more).toBe(15);
    expect(JSON.stringify(out)).not.toContain("long report");
  });
  test("leaves an answer of another shape as it is", () => {
    expect(trimWorkers("ok")).toBe("ok");
  });
});
