import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { removeTempDir } from "./test.home.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { createRedactor } from "../src/telegram/telegram.redact.ts";
import { createTextSend, NOT_LINKED_NEXT, SEND_TEXT_MAX, TEXT_DEDUPE_MS, TEXTS_PER_HOUR, type SendDeps } from "../src/telegram/telegram.send.ts";
import type { PushResult } from "../src/telegram/telegram.milestone.ts";
import { useTempHome } from "./test.home.ts";

// `telegram.send`: a short text to the owner's linked Telegram through the outbox. The bot API is faked at `push`.

useTempHome();
const SECRET = "hunter2-very-secret"; // test-only
const MANAGER = "m-1234567890"; // test-only: not in the host registry, so the header comes from the cwd
const CWD = "/work/my-app"; // test-only

let now: number, linked: boolean, pushed: { text: string; dedupe: string }[], logs: string[], audits: [string, number, string][], seen: Set<string>;

function make(over: Partial<SendDeps> = {}) {
  const h = createTextSend({
    sendable: () => linked, managers: () => [{ id: MANAGER, sessionId: "s-1" } as ManagerRecord],
    push: (text, dedupe): PushResult => (seen.has(dedupe) ? "duplicate" : (seen.add(dedupe), pushed.push({ text, dedupe }), "queued")),
    redact: createRedactor(() => [SECRET]), now: () => now, log: (l) => void logs.push(l), machine: () => "office",
    audit: (id, len, status) => void audits.push([id, len, status]), ...over,
  }).handlers["telegram.send"] as (a: unknown, c: unknown) => Promise<any>;
  return async (text: unknown, managerId = MANAGER) => h({ managerId, text, cwd: CWD }, {});
}
const fails = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as CliError);

beforeEach(() => {
  now = Date.parse("2026-12-17T10:00:00Z");
  linked = true;
  pushed = []; logs = []; audits = []; seen = new Set();
});

describe("telegram.send", () => {
  test("queues the text under the 'machine · project' header", async () => {
    const send = make();
    expect(await send("Test: the connection works")).toEqual({ status: "queued" });
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.text).toMatch(/\*\*office · my-app\*\*/);
    expect(pushed[0]!.text).toContain("Test: the connection works");
  });

  test("not linked is a plain answer with the owner's next step, and nothing is queued or audited", async () => {
    linked = false;
    const r = await make()("hello");
    expect(r).toEqual({ status: "not-linked", next: NOT_LINKED_NEXT });
    expect(NOT_LINKED_NEXT).toContain("Settings › Telegram");
    expect(pushed).toHaveLength(0);
    expect(audits).toHaveLength(0);
  });

  test("an empty or non-text message is a 400-style error", async () => {
    const send = make();
    for (const bad of ["", "   \n  ", 42]) {
      const err = await fails(send(bad));
      expect(err).toBeInstanceOf(CliError);
      expect((err as Error).message).toMatch(/empty|must be text/);
    }
    expect(pushed).toHaveLength(0);
  });

  test("the same text is sent once per rolling 10 minutes, counted from its last send, with no slot edge", async () => {
    const send = make();
    now += 9 * 60_000 + 59_000; // late in what a fixed 10-minute slot would call its slot
    expect(await send("deploy done")).toEqual({ status: "queued" });
    now += 2_000; // across a fixed-slot edge, still within 10 minutes of the send
    expect(await send("  Deploy   DONE ")).toEqual({ status: "duplicate" });
    expect(pushed).toHaveLength(1);
    now += TEXT_DEDUPE_MS - 2_000 - 1;
    expect(await send("deploy done")).toEqual({ status: "duplicate" });
    now += 1;
    expect(await send("deploy done")).toEqual({ status: "queued" });
    expect(pushed).toHaveLength(2);
    expect(new Set(pushed.map((p) => p.dedupe)).size).toBe(2); // each accepted text has its own outbox key
  });

  test("a sender that is not a manager of this host is refused, by id or session id alike accepted", async () => {
    const send = make();
    for (const id of ["", "intruder"]) {
      const err = await fails(send("hello", id));
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe("not-a-manager");
      expect((err as CliError).exitCode).toBe(403);
    }
    expect(pushed).toHaveLength(0);
    expect(await send("hello", "s-1")).toEqual({ status: "queued" });
  });

  test("a text over the limit is refused with the limit named; fences and tables are sent as they are", async () => {
    const send = make();
    const err = await fails(send("x".repeat(SEND_TEXT_MAX + 1)));
    expect((err as Error).message).toContain(`limit is ${SEND_TEXT_MAX}`);
    expect(pushed).toHaveLength(0);
    const rich = "Result:\n```\nok 12\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n" + "line\n".repeat(10);
    expect(await send(rich)).toEqual({ status: "queued" });
    for (const part of ["```", "| a | b |", "|---|---|", "line\nline\nline\nline\nline\nline\nline\nline\nline\nline"]) expect(pushed[0]!.text).toContain(part);
    expect(await send("y".repeat(SEND_TEXT_MAX))).toEqual({ status: "queued" });
    expect(pushed[1]!.text.length).toBeLessThan(4096);
  });

  test("with the real outbox a repeat that still waits there is a duplicate, not a refusal; a restart keeps the limits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tg-send-"));
    const db = openTelegramDb(join(dir, "telegram.db"));
    try {
      const store = createStore({ db, now: () => now });
      const real = (): Partial<SendDeps> => ({
        push: (text, dedupe) => (store.enqueue({ kind: "done", text, urgent: true, dedupe }, now) !== null ? "queued" : store.sent(dedupe) ? "duplicate" : "refused"),
        state: { load: () => store.get("textSends"), save: (v) => store.set("textSends", v) },
      });
      const first = make(real());
      expect(await first("deploy done")).toEqual({ status: "queued" });
      expect(await first("deploy done")).toEqual({ status: "duplicate" }); // still queued, never sent
      for (let i = 1; i < TEXTS_PER_HOUR; i++) expect(await first(`text ${i}`)).toEqual({ status: "queued" });
      expect(store.due(now, 100)).toHaveLength(TEXTS_PER_HOUR);
      const restarted = make(real()); // a new host over the same telegram.db
      expect(await restarted("deploy done")).toEqual({ status: "duplicate" });
      expect(((await fails(restarted("one more"))) as CliError).exitCode).toBe(429);
    } finally {
      db.close();
      removeTempDir(dir);
    }
  });

  test("the 21st text within an hour is refused with 429; an hour later it works again", async () => {
    const send = make();
    for (let i = 0; i < TEXTS_PER_HOUR; i++) expect(await send(`text ${i}`)).toEqual({ status: "queued" });
    const err = await fails(send("one more"));
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).exitCode).toBe(429);
    expect(pushed).toHaveLength(TEXTS_PER_HOUR);
    now += 3_600_000;
    expect(await send("one more")).toEqual({ status: "queued" });
  });

  test("a repeated text does not use the hourly allowance", async () => {
    const send = make();
    for (let i = 0; i < TEXTS_PER_HOUR; i++) await send("same");
    expect(await send("different")).toEqual({ status: "queued" });
  });

  test("secrets in the text are masked before they are queued", async () => {
    await make()(`the key is ${SECRET} and a token 123456789:ABCdefGHIjklMNOpqrsTUVwxyz0123456789`);
    expect(pushed[0]!.text).not.toContain(SECRET);
    expect(pushed[0]!.text).not.toContain("ABCdefGHIjklMNOpqrsTUVwxyz0123456789");
    expect(pushed[0]!.text).toContain("***");
  });

  test("the log and the audit hold the length, never the text", async () => {
    const text = "private launch plan for friday";
    await make()(text);
    expect(logs.join("\n")).not.toContain("private");
    expect(logs.join("\n")).toContain(`(${text.length} chars)`);
    expect(audits).toEqual([[MANAGER, text.length, "queued"]]);
  });

  test("a refused push (settings do not take it) says so and counts nothing", async () => {
    const send = make({ push: () => "refused" });
    const err = await fails(send("hello"));
    expect((err as Error).message).toMatch(/nothing was sent/);
    expect(audits).toHaveLength(0);
  });

  test("the default audit writes one line with the length and no text", async () => {
    const send = make({ audit: undefined });
    await send("secret-ish plan");
    expect(existsSync(policyAuditFilePath())).toBe(true);
    const line = readFileSync(policyAuditFilePath(), "utf8").trim();
    expect(JSON.parse(line)).toMatchObject({ role: "manager", tool: "claude-manager", rule: "telegram-send:queued", decision: "allow" });
    expect(line).not.toContain("secret-ish");
    expect(line).toContain("15 chars");
  });
});
