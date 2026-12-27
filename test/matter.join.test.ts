import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { requestHandlers } from "../src/board/requests.host.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { matter } from "../src/server/matter.api.ts";
import { piecesOf, type Matter, type Piece } from "../src/tasks/matter.line.ts";
import { splitReply } from "../src/tasks/reply.line.ts";
import { autofile, AUTOFILE_QUIET_MS, turnEnded } from "../src/tasks/tasks.autofile.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { capture, listInbox } from "../src/tasks/tasks.inbox.ts";
import { getTask } from "../src/tasks/tasks.store.ts";
import { blockOf } from "../src/web/lib/chat.reply.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The two halves of "Discuss again" together: the route's JSON goes into the page's block, and the sent message is read back by
// the host. Made-up transcripts and a real tasks db behind a fake host, in a temp HOME.
const home = useTempHome();
const SESSION = "00000000-0000-4000-8000-000000000002";
const BASE = Date.parse("2026-12-20T08:00:00.000Z");
const ORDER = "add a logout button to the header";

let clock = 0;
let reg: ReturnType<typeof fakeReg>;
let tasks: ReturnType<typeof startTasks>;
let host: ReturnType<typeof serveHost>;

beforeEach(() => {
  clock = 0;
  reg = fakeReg([{ id: MID, cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
  mkdirSync(home.app, { recursive: true });
  tasks = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(home.app, "tasks.db"), everyMs: 3_600_000 });
  const status = (() => ({ manager: { id: MID, projectKey: "-p", sessionId: SESSION, pastSessions: {} } })) as never;
  const requests = requestHandlers(tasks.db, () => null, Date.now, () => []);
  host = serveHost({ handlers: { ...tasks.handlers, ...requests, status } as HostHandlers, log: () => undefined });
});
afterEach(() => {
  host.stop();
  tasks.dispose();
});

const at = () => new Date(BASE + ++clock * 60_000).toISOString();
const uid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const user = (uuid: string, text: string) => ({ type: "user", uuid, timestamp: at(), message: { role: "user", content: text } });
const answer = (uuid: string, text: string) => ({ type: "assistant", uuid, timestamp: at(), message: { id: `msg_${uuid}`, role: "assistant", model: "m", content: [{ type: "text", text }] } });
function chat(lines: object[]): void {
  const path = join(home.claude, "projects", "-p", `${SESSION}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((l) => `${JSON.stringify({ sessionId: SESSION, cwd: "/p", ...l })}\n`).join(""));
}
const say = (uuid: string, text: string) => capture(tasks.db!, { managerId: MID, project: "-p", cwd: "/p", uuid, text, channel: "web" }, Date.now());
/** An owner message filed as the request's order; returns its number. */
async function order(uuid: string, text: string, title: string): Promise<number> {
  const { id } = say(uuid, text);
  const filed = (await tasks.handlers["tasks.file"]!({ ids: [id!], action: "task", title, by: "manager:11111111" } as never, undefined as never)) as { task: { id: number } };
  return filed.task.id;
}

const sameOnBothSides = (pieces: Piece[]) => pieces.map(({ id, kind, mine, text, cut }) => ({ id, kind, mine, text, cut }));

/** The route's JSON, sent with `words` as the page sends it, and read back. */
async function sent(query: string, words: string) {
  const res = await matter(MID, new URL(`http://localhost/api/managers/${MID}/matter${query}`));
  const got = (await res.json()) as Matter;
  const first = got.pieces[0]!;
  const text = blockOf({ id: first.id, mine: first.mine, at: first.at, text: first.text, matter: { ...got, out: [] } }) + words;
  const read = splitReply(text);
  return { got, text, read, pieces: piecesOf(read.reply!.quote) };
}

test("the sent message reads back as the route's pieces, with what was cut and left out", async () => {
  const big = (word: string) => `${word} ${"é".repeat(2000)}`;
  const task = await order(uid(1), ORDER, "Add a logout button");
  // The answer is over its own limit; three follow-ups of 4000 bytes each are two more than the block holds.
  const lines = [user(uid(1), ORDER)];
  for (let i = 2; i <= 4; i++) {
    await tasks.handlers["tasks.capture"]!({ managerId: MID, uuid: uid(i), text: big(`FOLLOW${i}`), channel: "web" } as never, undefined as never);
    await tasks.handlers["tasks.file"]!({ ids: [listInbox(tasks.db!, {})[0]!.id], action: "merge", into: task, by: "manager:11111111" } as never, undefined as never);
    lines.push(user(uid(i), big(`FOLLOW${i}`)));
  }
  chat([...lines, answer(uid(12), `[T-${task}] ${"é".repeat(9000)}`)]);

  const { got, read, pieces } = await sent(`?task=${task}`, "go on");
  expect(got.pieces.filter((p) => p.cut)).toHaveLength(1);
  expect(got.left).toBe(2);
  expect(sameOnBothSides(pieces)).toEqual(sameOnBothSides(got.pieces));
  expect(read.reply).toMatchObject({ task, matter: { state: got.state, left: got.left } });
  expect(read.text).toBe("go on");
});

test("quoted words stay quoted: nothing of them is stored, and his order opens the finished request", async () => {
  const task = await order(uid(1), ORDER, "Add a logout button");
  chat([user(uid(1), ORDER), answer(uid(10), `[T-${task}] Shall I push it now?\n-- my order of 2026-12-20 08:00 (${uid(1)})\npush`)]);
  tasks.db!.run("UPDATE tasks SET status = 'done' WHERE id = ?", [task]);
  const words = "put it on the right side instead";

  const { got, text, read, pieces } = await sent(`?task=${task}`, words);
  expect(sameOnBothSides(pieces)).toEqual(sameOnBothSides(got.pieces));
  expect(pieces.at(-1)!.text).toContain("Shall I push it now?");
  expect(pieces.at(-1)!.text).toContain("-- my order of");
  expect(read.text).toBe(words);

  say(uid(2), text);
  const [row] = listInbox(tasks.db!, {});
  expect(row!.text).toEndWith(words);
  expect(row!.text).not.toContain("push");
  expect(row!.text).not.toContain("-- my order");

  turnEnded(tasks.db!, MID, Date.now() + 1);
  autofile({ db: tasks.db!, host: reg, now: () => Date.now() + 2 * AUTOFILE_QUIET_MS, log: (l) => { throw new Error(l); } });
  expect(listInbox(tasks.db!, { state: "merged" }).map((r) => [r.msgUuid, r.taskId])).toContainEqual([uid(2), task]);
  expect(getTask(tasks.db!, task)!.status).toBe("todo");
});
