import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import type { ApiModule } from "../src/server/api.routes.ts";
import { workspaceModule } from "../src/server/workspace.api.ts";
import { cleanName, MAX_IMAGE_BYTES, sniffImage } from "../src/server/workspace.upload.ts";
import { BASE, makeProject, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 1]);
const GIF = new TextEncoder().encode("GIF89a....");
const WEBP = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
const RIFF_WAV = new TextEncoder().encode("RIFF\0\0\0\0WAVEfmt ");

const post = (mod: ApiModule, db: never, query: string, body: Uint8Array, over: { headers?: Record<string, string>; session?: typeof RW } = {}) => {
  const url = `${BASE}/api/workspace/upload${query}`;
  return mod.write(new Request(url, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/octet-stream", ...over.headers }, body: body as BodyInit }), db, "/api/workspace/upload", over.session ?? RW, 5761);
};
const rootQuery = (cwd: string) => `?root=${encodeURIComponent(cwd)}`;

describe("sniffImage and cleanName", () => {
  test("detects by magic bytes, not by name", () => {
    expect(sniffImage(PNG)?.mediaType).toBe("image/png");
    expect(sniffImage(JPEG)?.ext).toBe("jpg");
    expect(sniffImage(GIF)?.mediaType).toBe("image/gif");
    expect(sniffImage(WEBP)?.mediaType).toBe("image/webp");
    expect(sniffImage(RIFF_WAV)).toBeNull();
    expect(sniffImage(new TextEncoder().encode("<svg></svg>"))).toBeNull();
  });

  test("cleans names to a safe base name", () => {
    expect(cleanName("../../etc/passwd")).toBe("passwd");
    expect(cleanName("..\\win\\x.txt")).toBe("x.txt");
    expect(cleanName(".bashrc")).toBe("bashrc");
    expect(cleanName("a\u0000b\nc.txt")).toBe("abc.txt");
    expect(cleanName("report\u202Egpj.exe")).toBe("reportgpj.exe"); // a right-to-left override cannot disguise the extension
    expect(cleanName("")).toBe("file");
    expect(cleanName("x".repeat(500)).length).toBe(120);
  });
});

describe("POST /api/workspace/upload?chat=1", () => {
  test("stages a png by content even when the request calls it .txt", async () => {
    const res = await post(workspaceModule, undefined as never, "?chat=1&name=notes.txt", PNG);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(readdirSync(join(ctx.app, "workspace", "uploads")).sort()).toEqual([id, `${id}.name`]);
    expect(readFileSync(join(ctx.app, "workspace", "uploads", `${id}.name`), "utf8")).toBe("notes.txt"); // the host's storeSent keeps it as the file name
  });

  test("rejects non-images, an svg, an empty body and over the image limit", async () => {
    const db = undefined as never;
    expect((await post(workspaceModule, db, "?chat=1", new TextEncoder().encode("<svg onload=x>"))).status).toBe(400);
    expect((await post(workspaceModule, db, "?chat=1", new Uint8Array())).status).toBe(400);
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    big.set(PNG);
    expect((await post(workspaceModule, db, "?chat=1", big)).status).toBe(413);
  });
});

describe("POST /api/workspace/upload into a project", () => {
  test("saves into uploads/ with a cleaned name and de-dupes", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const body = new TextEncoder().encode("hello");
    const q = `${rootQuery(cwd)}&name=${encodeURIComponent("../report.final.txt")}`;
    const first = (await (await post(workspaceModule, db as never, q, body)).json()) as { path: string };
    const second = (await (await post(workspaceModule, db as never, q, body)).json()) as { path: string };
    expect(first.path).toBe("uploads/report.final.txt");
    expect(second.path).toBe("uploads/report.final (1).txt");
    expect(readFileSync(join(cwd, second.path), "utf8")).toBe("hello");
  });

  test("refuses unknown roots, .., .git and a symlinked dir that leaves the project", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const body = new TextEncoder().encode("x");
    const outside = join(ctx.home, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(cwd, "out"));
    expect((await post(workspaceModule, db as never, `?root=${encodeURIComponent(ctx.home)}&name=a`, body)).status).toBe(404);
    expect((await post(workspaceModule, db as never, `${rootQuery(cwd)}&dir=..&name=a`, body)).status).toBe(400);
    expect((await post(workspaceModule, db as never, `${rootQuery(cwd)}&dir=.git/hooks&name=a`, body)).status).toBe(400);
    expect((await post(workspaceModule, db as never, `${rootQuery(cwd)}&dir=out&name=a`, body)).status).toBe(400);
    expect(existsSync(join(outside, "a"))).toBe(false);
  });

  test("the write gate applies: read-only 403, bad token 403, over-limit 413", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const body = new TextEncoder().encode("x");
    const q = `${rootQuery(cwd)}&name=a`;
    expect((await post(workspaceModule, db as never, q, body, { session: RO })).status).toBe(403);
    expect((await post(workspaceModule, db as never, q, body, { headers: { "x-cm-token": "nope" } })).status).toBe(403);
    expect((await post(workspaceModule, db as never, q, body, { headers: { "content-length": String(51 * 1024 * 1024) } })).status).toBe(413);
  });
});

describe("GET /api/workspace/roots", () => {
  test("lists the known projects", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const res = await workspaceModule.read(db, new URL(`${BASE}/api/workspace/roots`));
    const { roots } = (await res!.json()) as { roots: { id: string; name: string }[] };
    expect(roots.map((r) => r.id)).toContain(cwd);
  });
});

describe("GET /api/workspace/history", () => {
  test("lists every session of the project newest first, titled by Claude or by the first prompt, and pages with before/next", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const add = (id: string, last: string, title: string | null, prompt?: string) => {
      db.run("INSERT INTO sessions (id, project_cwd, title, last_ts) VALUES (?, ?, ?, ?)", [id, cwd, title, last]);
      if (prompt) db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES (?, ?, ?, ?)", [`u-${id}`, id, last, prompt]);
    };
    add("old", "2025-01-01T00:00:00Z", null, "  fix   the\nlogin bug  ");
    add("mid", "2025-06-01T00:00:00Z", "Named by Claude", "ignored");
    add("new", "2026-01-01T00:00:00Z", null);
    db.run("UPDATE sessions SET main_agent = 'manager' WHERE id = 'mid'");
    db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('other', '/elsewhere', '2026-02-01T00:00:00Z')");
    const page = async (extra: string) => (await (await workspaceModule.read(db, new URL(`${BASE}/api/workspace/history?root=${encodeURIComponent(cwd)}${extra}`)))!.json()) as { items: { sessionId: string; title: string; agent: string }[]; next: string | null };
    const first = await page("&limit=2");
    expect(first.items.map((i) => i.sessionId)).toContain("new");
    expect(first.items.map((i) => i.sessionId)).not.toContain("other");
    const rest = await page(`&before=${encodeURIComponent(first.next!)}&limit=5`);
    const all = [...first.items, ...rest.items];
    expect(all.map((i) => i.sessionId).filter((id) => id !== "s-proj")).toEqual(["new", "mid", "old"]); // newest first; the fixture's own session is dated now
    expect(all.find((i) => i.sessionId === "old")!.title).toBe("fix the login bug");
    expect(all.find((i) => i.sessionId === "mid")!.title).toBe("Named by Claude");
    expect(all.find((i) => i.sessionId === "new")!.title).toBe(`claude ${basename(cwd)}`); // no title or prompt: "<role> <project>"
    expect(all.find((i) => i.sessionId === "mid")).toMatchObject({ agent: "manager" }); // resumed with the agent it ran as
    expect(all.find((i) => i.sessionId === "old")).toMatchObject({ agent: "claude" }); // no agent recorded: a plain chat
    expect(rest.next).toBeNull();
    expect((await workspaceModule.read(db, new URL(`${BASE}/api/workspace/history?root=/nope`)))!.status).toBe(404);
  });

  test("a title that is a command's marked message is read without the mark, stored rows included", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mark = "[claude-manager] Message sent with the command line by cli:\n";
    db.run("INSERT INTO sessions (id, project_cwd, title, last_ts) VALUES ('m1', ?, ?, '2026-03-01T00:00:00Z')", [cwd, `${mark}Order: ship it`]);
    db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('m2', ?, '2026-03-02T00:00:00Z')", [cwd]);
    db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES ('u-m2', 'm2', '2026-03-02T00:00:00Z', ?)", [`${mark}Addendum: skip item 5`]);
    const note = (id: string, ts: string, text: string) => db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES (?, 'n1', ?, ?)", [id, ts, text]);
    db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('n1', ?, '2026-03-03T00:00:00Z')", [cwd]);
    note("n-a", "2026-03-03T00:00:01Z", "[claude-manager] Approval ab12: your worker w1 asks to run the request below.");
    note("n-b", "2026-03-03T00:00:02Z", "Fix the login form"); // a real prompt after the note wins over it
    db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('n2', ?, '2026-03-04T00:00:00Z')", [cwd]);
    db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES ('n2-a', 'n2', '2026-03-04T00:00:01Z', '[claude-manager] Reminder r1 is due: stand up')", []);
    const res = await workspaceModule.read(db, new URL(`${BASE}/api/workspace/history?root=${encodeURIComponent(cwd)}`));
    const items = ((await res!.json()) as { items: { sessionId: string; title: string }[] }).items;
    expect(items.find((i) => i.sessionId === "m1")!.title).toBe("Order: ship it");
    expect(items.find((i) => i.sessionId === "m2")!.title).toBe("Addendum: skip item 5");
    expect(items.find((i) => i.sessionId === "n1")!.title).toBe("Fix the login form");
    expect(items.find((i) => i.sessionId === "n2")!.title).toBe("Reminder");
  });
});
