import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addNote } from "../src/brain/brain.memory.ts";
import { addOpenedFolder } from "../src/claude/projects.opened.ts";
import { openDb } from "../src/db/db.schema.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { MemoryIndex, memoryKey } from "../src/memory/memory.index.ts";
import { ChatIndex, chatsDbPath } from "../src/search/search.index.ts";
import { SAID_START } from "../src/search/search.said.ts";
import { markActor } from "../src/server/access.guard.ts";
import { memoryModule, type MemoryPage } from "../src/server/memory.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { TOKEN_HEADER } from "../src/server/write.guard.ts";
import { memoryRows } from "../src/web/lib/palette.found.ts";
import type { VerbToast } from "../src/web/lib/palette.verbs.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const TOKEN = "t".repeat(64);
const SECRET = `ghp_${"a1B2c3D4e5".repeat(4)}`;
let db: Database;
let shop = "";
let hiddenDir = "";
let privateDir = "";

const folder = (name: string): string => {
  const path = join(ctx.home, name);
  mkdirSync(path, { recursive: true });
  addOpenedFolder(path);
  return path;
};
const note = (text: string, cwd: string) => addNote({ scope: "project", text, actor: "owner", key: projectKeyOf(cwd) });
const document = (cwd: string, ref: string, text: string) => {
  const index = MemoryIndex.open()!;
  index.replaceFile({ project: memoryKey(cwd), path: ref, mtime: 1, size: 1, hash: ref }, [{ title: "Panduan", text, at: 1, cwd, state: null, hash: ref }]);
  index.close();
};

beforeEach(() => {
  db = openDb();
  [shop, hiddenDir, privateDir] = [folder("shop"), folder("hidden"), folder("private")];
  mkdirSync(ctx.app, { recursive: true });
  writeFileSync(join(ctx.app, "config.json"), JSON.stringify({ hiddenProjects: [hiddenDir], privateProjects: [privateDir] }));
});
afterEach(() => { db.close(); setPrivacy(false); });

async function ask(path: string, agent = false): Promise<{ status: number; body: MemoryPage }> {
  const req = new Request(`http://127.0.0.1:1${path}`, { headers: { [TOKEN_HEADER]: TOKEN } });
  if (agent) markActor(req, "manager:abc");
  const res = (await memoryModule.read(db, new URL(req.url), req, { readOnly: false, token: TOKEN } as never, 1))!;
  return { status: res.status, body: (await res.json()) as MemoryPage };
}

describe("GET /api/memory/search", () => {
  test("finds a note and a document by shared words, with where each opens", async () => {
    const id = (await note("Tombol simpan memuat semua gambar.", shop)).item.id;
    document(shop, "docs/panduan.md", "Cara memakai tombol simpan.");
    const { status, body } = await ask("/api/memory/search?q=tombol+simpan");
    expect(status).toBe(200);
    expect(body.hits.map((h) => h.ref).sort()).toEqual([id, "docs/panduan.md"].sort());
    expect(body.hits.every((h) => h.projectName === "shop" && h.root === shop && h.key === projectKeyOf(shop))).toBe(true);
  });

  test("an agent is refused", async () => {
    expect((await ask("/api/memory/search?q=simpan", true)).status).toBe(403);
  });

  test("the owner's page finds a private project's note and document", async () => {
    const id = (await note("zebra pribadi", privateDir)).item.id;
    document(privateDir, "docs/x.md", "zebra di dokumen");
    for (const path of ["/api/memory/search?q=zebra", `/api/memory/search?q=zebra&project=${encodeURIComponent(privateDir)}`]) {
      expect((await ask(path)).body.hits.map((h) => h.ref).sort()).toEqual([id, "docs/x.md"].sort());
    }
  });

  test("a hidden project's note and document are left out, asked for by name too", async () => {
    await note("zebra rahasia", hiddenDir);
    document(hiddenDir, "docs/x.md", "zebra di dokumen");
    expect((await ask("/api/memory/search?q=zebra")).body.hits).toEqual([]);
    expect((await ask(`/api/memory/search?q=zebra&project=${encodeURIComponent(hiddenDir)}`)).body.hits).toEqual([]);
  });

  test("secrets are masked, and paths too in privacy mode", async () => {
    document(shop, "docs/kunci.md", `kunci jerapah ${SECRET} disimpan di ${shop}/kunci.txt`); // the note store refuses secrets
    setPrivacy(true);
    const { body } = await ask("/api/memory/search?q=jerapah");
    const text = JSON.stringify(body);
    expect(body.hits).toHaveLength(1);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(ctx.home);
  });

  test("chat words never come back", async () => {
    const chats = ChatIndex.open(chatsDbPath());
    chats.add({ session: "s1", path: "s1.jsonl", inode: 1, cwd: shop, from: 0 }, 1, SAID_START, [{ id: "m1", near: null, role: "user", ts: 1, text: "badak di chat" }]);
    chats.close();
    expect((await ask("/api/memory/search?q=badak")).body.hits).toEqual([]);
  });

  test("a limit out of range is refused", async () => {
    expect((await ask("/api/memory/search?q=x&limit=0")).status).toBe(400);
  });
});

describe("palette rows", () => {
  const base = { at: "2026-01-01T00:00:00.000Z", project: "/w/shop", projectName: "shop", text: "isi" };

  test("notes link to the Memory page, documents to the Workspace, tasks are not listed again", () => {
    const rows = memoryRows([
      { ...base, source: "document", ref: "docs/a.md", title: "A", root: "/w/shop" },
      { ...base, source: "note", ref: "n1", key: "-w-shop", replacedBy: "n2" },
      { ...base, source: "task", ref: "T-1" },
    ], () => undefined);
    expect(rows.map((r) => [r.group, r.href])).toEqual([["Documents", "#/workspace?root=%2Fw%2Fshop&file=docs%2Fa.md"], ["Memory", "#/memory/-w-shop?n=n1"]]);
    expect(rows[1]!.hint).toBe("shop · Replaced");
  });

  test("a document the page cannot open copies its path, and says so", async () => {
    const copied: string[] = [];
    const toasts: VerbToast[] = [];
    const [row] = memoryRows([{ ...base, source: "document", ref: "docs/a.md" }], (t) => toasts.push(t), async (t) => void copied.push(t));
    row!.run!();
    await Bun.sleep(0);
    expect(copied).toEqual(["docs/a.md"]);
    expect(toasts).toEqual([{ tone: "success", text: "Path copied." }]);
  });
});
