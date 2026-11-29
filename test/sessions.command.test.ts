import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { run } from "../src/cli.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
// test-only fixtures: id -> requests; e1 is empty
const SESSIONS: Record<string, number> = { a1: 2, a2: 1, b1: 2, b2: 1, e1: 0 };
const TABLES = ["sessions", "requests", "forgotten_sessions"];
let db: Database;
let out: string[];
let logSpy: ReturnType<typeof spyOn>;

function seed() {
  Object.entries(SESSIONS).forEach(([id, n], i) => {
    const ts = new Date(Date.now() - (i + 1) * 3_600_000).toISOString(); // hours ago: past the idle window that guards empty sessions
    db.run("INSERT INTO sessions (id, project_cwd, title, first_ts, last_ts) VALUES (?, '/w', ?, ?, ?)", [id, `title ${id}`, ts, ts]);
    for (let k = 0; k < n; k++) {
      db.run(
        `INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
         VALUES (?, ?, ?, 'claude-sonnet-5-5', 1, 0, 0, 0, 1, 0, 0, 1, 'test', 0)`,
        [`m-${id}-${k}`, id, ts],
      );
    }
  });
}

const cli = (...args: string[]) => run(["sessions", ...args]);
const api = async (method: string, path: string, body: unknown) =>
  (await handleRequest(new Request(BASE + path, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) }), db, PORT, undefined, RW))!;
const archivedIds = () => db.query<{ id: string }, []>("SELECT id FROM sessions WHERE archived_at IS NOT NULL ORDER BY id").all().map((r) => r.id);
const rowsOf = (ids: string[]) =>
  TABLES.map((t) => db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM ${t} WHERE ${t === "requests" ? "session_id" : "id"} IN (SELECT value FROM json_each(?))`).get(JSON.stringify(ids))!.n);

beforeEach(() => {
  db = openDb();
  seed();
  out = [];
  logSpy = spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
});
afterEach(() => {
  logSpy.mockRestore();
  db.close();
});

describe("sessions CLI", () => {
  test("list hides archived (and empty) sessions; --archived lists only those", async () => {
    expect(await cli("archive", "a1")).toBe(0);
    out = [];
    await cli("list");
    expect(out.map((l) => l.split("  ")[0])).toEqual(["a2", "b1", "b2", '(2 archived; run "claude-manager sessions list --archived")']);
    out = [];
    await cli("list", "--archived");
    expect(out).toEqual([expect.stringMatching(/^a1 .* manual {2}title a1$/), expect.stringMatching(/^e1 .* empty {2}title e1$/)]);
  });

  test("archive / unarchive match the API (same rows, same counts)", async () => {
    await cli("archive", "a1", "a2", "nope");
    expect(out).toEqual(["Archived 2 session(s)."]);
    const viaCli = archivedIds();
    await cli("unarchive", "a1", "a2");
    expect(out.at(-1)).toBe("Unarchived 2 session(s).");
    expect(archivedIds()).toEqual([]);
    const res = await api("PUT", "/api/sessions/archive", { archive: ["a1", "a2", "nope"] });
    expect(await res.json()).toEqual({ archived: 2, unarchived: 0 });
    expect(archivedIds()).toEqual(viaCli);
  });

  test("forget refuses non-archived ids like the API's 409, and both delete the same way", async () => {
    await cli("archive", "a1", "b1");
    const cliErr = await cli("forget", "a1", "a2", "--yes").catch((e: Error) => e.message);
    const apiRes = await api("POST", "/api/sessions/forget", { ids: ["a1", "a2"], confirm: true });
    expect(apiRes.status).toBe(409);
    expect(cliErr).toBe(((await apiRes.json()) as { error: string }).error);
    expect(rowsOf(["a1", "a2"])).toEqual([2, 3, 0]);

    expect(await cli("forget", "a1", "e1", "--yes")).toBe(0);
    expect(out.at(-1)).toBe("Forgot 2 session(s).");
    const apiForget = await api("POST", "/api/sessions/forget", { ids: ["b1"], confirm: true });
    expect(await apiForget.json()).toEqual({ forgotten: 1 });
    expect([rowsOf(["a1", "e1"]), rowsOf(["b1"])]).toEqual([[0, 0, 2], [0, 0, 1]]);
  });

  test("forget refuses an empty session still in its idle window until it is archived by hand", async () => {
    db.run("UPDATE sessions SET last_ts = ? WHERE id = 'e1'", [new Date(Date.now() - 60_000).toISOString()]);
    await expect(cli("forget", "e1", "--yes")).rejects.toThrow("archive them by hand first to forget them: e1");
    expect(rowsOf(["e1"])).toEqual([1, 0, 0]);
    await cli("archive", "e1");
    expect(await cli("forget", "e1", "--yes")).toBe(0);
    expect(rowsOf(["e1"])).toEqual([0, 0, 1]);
  });

  test("forget needs --yes off a terminal; bad usage is a CliError", async () => {
    await cli("archive", "a1");
    const tty = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    try {
      await expect(cli("forget", "a1")).rejects.toThrow("pass --yes when not on a terminal");
    } finally {
      Object.defineProperty(process.stdin, "isTTY", { value: tty, configurable: true });
    }
    expect(rowsOf(["a1"])).toEqual([1, 2, 0]);
    await expect(cli("archive")).rejects.toThrow("sessions archive: missing session ids.\n\nUsage: claude-manager sessions");
    await expect(cli("bogus")).rejects.toThrow('sessions: unknown subcommand "bogus".');
    await expect(cli("archive", "a1", "--yes")).rejects.toThrow("--yes only applies");
    await expect(cli("archive", "x".repeat(201))).rejects.toThrow("at most 200 characters");
  });
});
