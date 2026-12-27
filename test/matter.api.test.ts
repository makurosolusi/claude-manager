import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { requestHandlers } from "../src/board/requests.host.ts";
import { uploadsDir } from "../src/host/chat.attachments.ts";
import { storeSent } from "../src/host/chat.images.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { MATTER_BYTES_MAX, matter } from "../src/server/matter.api.ts";
import { matterBlock, type Matter } from "../src/tasks/matter.line.ts";
import { replyBlock } from "../src/tasks/reply.line.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { withdrawReply } from "../src/tasks/tasks.reply.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

// test-only: made-up transcripts and a real tasks db behind a fake host, in a temp HOME.
const home = useTempHome();
const EARLIER = "00000000-0000-4000-8000-000000000001";
const NOW_SESSION = "00000000-0000-4000-8000-000000000002";
const BY = "manager:11111111";
const BASE = Date.parse("2026-12-20T08:00:00.000Z");

let clock = 0;
let tasks: ReturnType<typeof startTasks>;
let host: ReturnType<typeof serveHost>;
let sessionId = NOW_SESSION;
let pastSessions: Record<string, string> = {};

beforeEach(() => {
  clock = 0;
  sessionId = NOW_SESSION;
  pastSessions = {};
  const reg = fakeReg([{ id: MID, cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
  mkdirSync(home.app, { recursive: true });
  tasks = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(home.app, "tasks.db"), everyMs: 3_600_000 });
  const status = (() => ({ manager: { id: MID, projectKey: "-p", sessionId, pastSessions } })) as never;
  const requests = requestHandlers(tasks.db, () => null, Date.now, () => []);
  host = serveHost({ handlers: { ...tasks.handlers, ...requests, status } as HostHandlers, log: () => undefined });
});
afterEach(() => {
  host.stop();
  tasks.dispose();
});

const at = () => new Date(BASE + ++clock * 60_000).toISOString();
const uid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const user = (uuid: string, text: string, extra: object = {}) => ({ type: "user", uuid, timestamp: at(), message: { role: "user", content: text }, ...extra });
const answer = (uuid: string, text: string) => ({ type: "assistant", uuid, timestamp: at(), message: { id: `msg_${uuid}`, role: "assistant", model: "m", content: [{ type: "text", text }] } });
function chat(session: string, lines: object[]): void {
  const path = join(home.claude, "projects", "-p", `${session}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((l) => `${JSON.stringify({ sessionId: session, cwd: "/p", ...l })}\n`).join(""));
}
/** Calls a task verb as the host would; these need no stream. */
const verb = async (name: "tasks.capture" | "tasks.file", args: object) => tasks.handlers[name]!(args as never, undefined as never);
const capture = (uuid: string, text: string) => verb("tasks.capture", { managerId: MID, uuid, text, channel: "web" });
/** An owner message filed as the request's order; returns its number. */
async function order(uuid: string, text: string, title: string): Promise<number> {
  const { id } = (await capture(uuid, text)) as { id: number };
  const filed = (await verb("tasks.file", { ids: [id], action: "task", title, by: BY })) as { task: { id: number } };
  return filed.task.id;
}
/** What the chat holds when he replies about the request: the reply block, then his words. */
const reply = (task: number, words: string) => `${replyBlock({ id: uid(99), mine: false, at: null, task, text: "noted" })}${words}`;
const follow = (uuid: string, task: number, words: string) => capture(uuid, reply(task, words));

async function get(query: string) {
  const res = await matter(MID, new URL(`http://localhost/api/managers/${MID}/matter${query}`));
  return { status: res.status, body: (await res.json()) as Matter & { error?: string } };
}
const words = (m: Matter) => m.pieces.map((p) => [p.kind, p.text]);

describe("the matter of a request", () => {
  async function seeded() {
    const task = await order(uid(1), "add a logout button to the header", "Add a logout button");
    await follow(uid(2), task, "make it red");
    await follow(uid(3), task, "and put it on the right");
    chat(NOW_SESSION, [
      user(uid(1), "add a logout button to the header"),
      answer(uid(10), `[T-${task}] First answer.`),
      user(uid(2), reply(task, "make it red")),
      user(uid(3), reply(task, "and put it on the right")),
      answer(uid(11), `[T-${task}] The button is red and on the right.`),
    ]);
    return task;
  }

  test("is the order, both follow-ups and the last answer, in time order", async () => {
    const task = await seeded();
    for (const query of [`?task=${task}`, `?message=${uid(2)}`]) {
      const { status, body } = await get(query);
      expect(status).toBe(200);
      expect(body).toMatchObject({ task, left: 0 });
      expect(body.pieces.map((p) => p.kind)).toEqual(["order", "said", "said", "answer"]);
      expect(body.pieces.map((p) => p.id).slice(0, 3)).toEqual([uid(1), uid(2), uid(3)]);
      expect(body.pieces[3]!.text).toContain("red and on the right");
    }
  });

  test("finds an order given before a condense or a /clear, whole", async () => {
    const long = `add a logout button to the header. ${"Keep the old look. ".repeat(150)}END`;
    const task = await order(uid(1), long, "Add a logout button");
    chat(EARLIER, [user(uid(1), long), answer(uid(10), `[T-${task}] Started.`)]);
    chat(NOW_SESSION, [user(uid(5), "This session is being continued from a previous conversation.", { isCompactSummary: true }), answer(uid(11), `[T-${task}] Finished.`)]);
    pastSessions = { [EARLIER]: "2026-12-20T09:00:00.000Z" };
    const { body } = await get(`?task=${task}`);
    expect(words(body)).toEqual([["order", long], ["answer", expect.stringContaining("Finished.")]]);
    expect(body.pieces[0]!.cut).toBeUndefined();
  });

  test("gives the pressed older answer whole, not cut to the older-answer limit", async () => {
    const task = await order(uid(1), "add a logout button to the header", "Add a logout button");
    const old = `[T-${task}] ${"The old plan stays. ".repeat(150)}END`;
    chat(NOW_SESSION, [
      user(uid(1), "add a logout button to the header"),
      answer(uid(10), old),
      answer(uid(11), `[T-${task}] Finished.`),
    ]);
    const { body } = await get(`?task=${task}&message=msg_${uid(10)}`);
    const pressed = body.pieces.find((p) => p.id === `msg_${uid(10)}`)!;
    expect(pressed.text).toBe(old.slice(`[T-${task}] `.length));
    expect(pressed.cut).toBeUndefined();
    expect(body.pieces).toHaveLength(3);
  });

  test("of a pressed answer about two requests takes only the asked part, and all of one without marks", async () => {
    const five = await order(uid(1), "add a logout button to the header", "Add a logout button");
    const six = await order(uid(2), "make the footer sticky on every page", "Make the footer sticky");
    chat(NOW_SESSION, [
      user(uid(1), "add a logout button to the header"),
      answer(uid(10), `[T-${five}] Button part.\n[T-${six}] Footer part.`),
      answer(uid(11), "Nothing marked here."),
      answer(uid(12), `[T-${five}] Finished.`),
    ]);
    const textOf = async (message: string) => (await get(`?task=${five}&message=msg_${message}`)).body.pieces.find((p) => p.id === `msg_${message}`)!.text;
    expect(await textOf(uid(10))).toBe("Button part.");
    expect(await textOf(uid(11))).toBe("Nothing marked here.");
  });

  test("leaves out a message he took back", async () => {
    const task = await seeded();
    withdrawReply(tasks.db!, uid(3), Date.now());
    const { body } = await get(`?task=${task}`);
    expect(body.pieces.map((p) => p.id)).not.toContain(uid(3));
    expect(body.pieces.map((p) => p.id)).toContain(uid(2));
  });

  test("over 16 KiB keeps the order up to its own cap, counts what was left and fits", async () => {
    const big = (word: string) => `${word} ${"é".repeat(5000)}`;
    const task = await order(uid(1), big("ORDER"), "Add a logout button");
    const lines = [user(uid(1), big("ORDER"))];
    for (let i = 2; i <= 6; i++) {
      await follow(uid(i), task, big(`FOLLOW${i}`));
      lines.push(user(uid(i), big(`FOLLOW${i}`)));
    }
    chat(NOW_SESSION, lines);
    const { body } = await get(`?task=${task}`);
    expect(body.left).toBeGreaterThan(0);
    expect(body.pieces[0]).toMatchObject({ kind: "order", text: big("ORDER") });
    expect(Buffer.byteLength(matterBlock(body))).toBeLessThanOrEqual(MATTER_BYTES_MAX);
  });

  /** An order, one pressed follow-up and a marked answer; returns the pressed follow-up's matter. */
  async function pressed(first: string, then: string, said: string) {
    const task = await order(uid(1), first, "Add a logout button");
    await follow(uid(2), task, then);
    chat(NOW_SESSION, [user(uid(1), first), user(uid(2), reply(task, then)), answer(uid(10), `[T-${task}] ${said}`)]);
    return (await get(`?message=${uid(2)}`)).body;
  }

  // Each follows a sync loop that never ended, which no test timeout can stop.
  test("ends when a piece cannot be shortened any further", async () => {
    const body = await pressed("a".repeat(8000), "c".repeat(8000), "b".repeat(500));
    expect(body.pieces.map((p) => p.kind)).toEqual(["order", "said", "answer"]);
    for (const p of body.pieces) expect(p.text.length).toBeGreaterThanOrEqual(1);
    expect(body.pieces.at(-1)!.text.length).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(matterBlock(body))).toBeLessThanOrEqual(MATTER_BYTES_MAX);
  }, 5000);

  test.each(["€", "😀", "a\n"])("fits when every message is full of %j", async (unit) => {
    const full = (count: number) => `WORD ${unit.repeat(count)}`;
    const body = await pressed(full(3990), full(3990), full(2000));
    expect(body.pieces.map((p) => p.kind)).toEqual(["order", "said", "answer"]);
    expect(Buffer.byteLength(matterBlock(body))).toBeLessThanOrEqual(MATTER_BYTES_MAX);
  }, 5000);

  test("404s a task of another project and a task that is no owner request, with none of its text", async () => {
    const make = (project: string, source: "owner" | "manager") =>
      upsertTask(tasks.db!, { project, cwd: "/p", title: "SECRETWORD plan", source }, BY, Date.now()).task.id;
    chat(NOW_SESSION, []);
    for (const id of [make("-other", "owner"), make("-p", "manager"), 9999]) {
      const { status, body } = await get(`?task=${id}`);
      expect(status).toBe(404);
      expect(JSON.stringify(body)).not.toContain("SECRETWORD");
    }
  });
});

describe("the pictures of the matter", () => {
  const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; // test-only 1x1 PNG
  const picture = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } };
  const shown = (uuid: string, ...blocks: object[]) => ({ type: "user", uuid, timestamp: at(), message: { role: "user", content: blocks } });
  const counts = (m: Matter) => m.pieces.map((p) => [p.text, p.images?.length ?? 0]);

  test("are the message's own: not those sent along from an earlier one, and one without words stays listed", async () => {
    chat(NOW_SESSION, [
      shown(uid(1), { type: "text", text: "Image 1 from earlier message 1:" }, picture, { type: "text", text: "Image 1:" }, picture, { type: "text", text: "[Gambar 1] the button is covered" }),
      answer(uid(10), "Looking."),
      shown(uid(2), picture),
      answer(uid(11), "Seen."),
    ]);
    expect(counts((await get(`?message=${uid(1)}`)).body)).toEqual([["[Gambar 1] the button is covered", 1], ["Looking.", 0]]);
    expect(counts((await get(`?message=msg_${uid(11)}`)).body)).toEqual([["", 1], ["Seen.", 0]]);
  });

  test("come from the request's stored message when the chat no longer holds it", async () => {
    const staged = "00000000-0000-4000-8000-000000000077"; // test-only upload id
    mkdirSync(uploadsDir(), { recursive: true });
    writeFileSync(join(uploadsDir(), staged), Buffer.from(PNG_B64, "base64"));
    await storeSent([staged], { uuid: uid(1), managerId: MID, sessionId: NOW_SESSION, by: "loopback" });
    const task = await order(uid(1), "[Gambar 1] the button is covered", "Uncover the button");
    chat(NOW_SESSION, []);
    expect(counts((await get(`?task=${task}`)).body)).toEqual([["[Gambar 1] the button is covered", 1]]);
  });
});

describe("the matter of a talk", () => {
  test("is the question and its answer, with no task", async () => {
    chat(NOW_SESSION, [user(uid(1), "why is the build slow?"), answer(uid(10), "The cache is off.")]);
    for (const message of [uid(1), `msg_${uid(10)}`]) {
      const { status, body } = await get(`?message=${message}`);
      expect(status).toBe(200);
      expect(body).toMatchObject({ task: null, name: null, state: null, left: 0 });
      expect(words(body)).toEqual([["said", "why is the build slow?"], ["answer", "The cache is off."]]);
    }
  });

  test("gives a message without links its own neighbour", async () => {
    chat(NOW_SESSION, [user(uid(1), "first question"), answer(uid(10), "First answer."), user(uid(2), "second question"), answer(uid(11), "Second answer.")]);
    const first = ["first question", "First answer."], second = ["second question", "Second answer."];
    for (const [message, pair] of [[uid(1), first], [`msg_${uid(10)}`, first], [uid(2), second], [`msg_${uid(11)}`, second]] as const) {
      const { body } = await get(`?message=${message}`);
      expect([message, body.pieces.map((p) => p.text)]).toEqual([message, [...pair]]);
    }
  });

  test("gives an answer the last of his messages before it", async () => {
    chat(NOW_SESSION, [user(uid(1), "first question"), user(uid(2), "second question"), answer(uid(10), "One answer."), user(uid(3), "later question"), answer(uid(11), "Later answer.")]);
    const { body } = await get(`?message=msg_${uid(10)}`);
    expect(words(body)).toEqual([["said", "second question"], ["answer", "One answer."]]);
  });

  test("404s a message that is not in the chat", async () => {
    chat(NOW_SESSION, [user(uid(1), "hello there")]);
    expect((await get(`?message=${uid(7)}`)).status).toBe(404);
  });
});

test("400s when neither is named or a value is malformed", async () => {
  for (const query of ["", "?message=", "?message=a%20b", "?task=0", "?task=T-1", "?task=1.5", "?task=1234567890"]) {
    expect([query, (await get(query)).status]).toEqual([query, 400]);
  }
});
