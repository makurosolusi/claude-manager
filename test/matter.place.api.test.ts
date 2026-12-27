import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { routeIdRead } from "../src/server/managers.id.api.ts";
import { place } from"../src/server/matter.place.api.ts";
import { MID } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Which message a thing that waits on him was talked about in. Made-up transcripts behind a fake host, in a temp HOME.
const home = useTempHome();
const SESSION = "00000000-0000-4000-8000-000000000003";
const BASE = Date.parse("2026-12-20T08:00:00.000Z");
const min = (n: number) => BASE + n * 60_000;

let host: ReturnType<typeof serveHost>;
beforeEach(() => {
  mkdirSync(home.app, { recursive: true });
  const status = (() => ({ manager: { id: MID, projectKey: "-p", sessionId: SESSION, pastSessions: {} } })) as never;
  host = serveHost({ handlers: { status } as unknown as HostHandlers, log: () => undefined });
});
afterEach(() => host.stop());

const uid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const line = (n: number, type: "user" | "assistant", content: unknown) =>
  ({ type, uuid: uid(n), timestamp: new Date(min(n)).toISOString(), message: type === "user" ? { role: type, content } : { id: `msg_${n}`, role: type, model: "m", content } });
const said = (n: number, text: string) => line(n, "assistant", [{ type: "text", text }]);
const his = (n: number, text: string) => line(n, "user", text);
function chat(lines: object[]): void {
  const path = join(home.claude, "projects", "-p", `${SESSION}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((l) => `${JSON.stringify({ sessionId: SESSION, cwd: "/p", ...l })}\n`).join(""));
}

async function ask(query: Record<string, string | number>): Promise<unknown> {
  const url = new URL(`http://localhost/api/managers/${MID}/place`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  return (await place(MID, url)).json();
}

const TITLE = "Which colour should the button be?";

test("the last reply that holds the question's words, not his own message that repeats them", async () => {
  chat([his(1, "a button"), said(2, `**Which colour** should the button be?`), said(3, "Something else"), his(4, TITLE)]);
  expect(await ask({ at: min(4), words: TITLE })).toEqual({ id: "msg_2", words: TITLE });
});

test("worded differently, with a task: the first message about it from the question on", async () => {
  chat([his(1, "a button"), said(2, "[T-5] Looking"), said(4, "[T-5] Red or blue? Your pick."), said(5, "[T-6] Other work"), said(6, "[T-5] Later note")]);
  expect(await ask({ at: min(3), task: 5, words: TITLE })).toEqual({ id: "msg_4", words: "", task: 5 });
});

test("with a task and nothing about it after the question: the last one before", async () => {
  chat([his(1, "a button"), said(2, "[T-5] Red or blue?"), said(3, "[T-5] I need your pick"), said(5, "[T-6] Other work")]);
  expect(await ask({ at: min(4), task: 5, words: TITLE })).toEqual({ id: "msg_3", words: "", task: 5 });
});

test("no task, or no part about it: the first reply from the question on, else the last before", async () => {
  chat([his(1, "a button"), said(2, "Before"), said(4, "After"), said(5, "Much later")]);
  expect(await ask({ at: min(3), words: TITLE })).toEqual({ id: "msg_4", words: "" });
  expect(await ask({ at: min(3), task: 9, words: TITLE })).toEqual({ id: "msg_4", words: "" });
  expect(await ask({ at: min(9) })).toEqual({ id: "msg_5", words: "" });
});

test("a finished request: the last message about it, whatever the words", async () => {
  chat([his(1, "a button"), said(2, `[T-5] ${TITLE}`), said(4, "[T-5] Done, please check"), said(5, "[T-6] Other work")]);
  expect(await ask({ at: min(3), task: 5, words: TITLE, done: 1 })).toEqual({ id: "msg_4", words: "", task: 5 });
});

test("a message far back is found, past many later rows", async () => {
  const later = Array.from({ length: 400 }, (_, i) => said(i + 10, `chatter ${i}`));
  chat([his(1, "a button"), said(2, "[T-5] Red or blue?"), ...later]);
  expect(await ask({ at: min(3), task: 5 })).toEqual({ id: "msg_2", words: "", task: 5 });
});

const WEEKLY = "Laporan mingguan keluar hari Senin atau Jumat?";

test("asked seconds after the reply that discussed it: that reply, not the next turn's", async () => {
  chat([his(1, "atur jadwal"), said(2, "Menurut saya laporan mingguan paling pas keluar hari Senin pagi. Mau saya pasang Senin, atau tetap Jumat?"), his(4, "lanjut"), said(5, "Bagian 8 sudah selesai.")]);
  expect(await ask({ at: min(3), words: WEEKLY })).toEqual({ id: "msg_2", words: "" });
});

test("in the question's turn the reply sharing the most words wins; a tie goes to the first from the question on", async () => {
  chat([
    his(1, "atur jadwal"), said(2, "LAPORAN MINGGUAN: Senin?"), said(4, "Saya catat hari Senin."), said(6, "Selesai."),
    his(7, "lanjut"), said(8, WEEKLY.replace("?", " nanti.")),
  ]);
  expect(await ask({ at: min(3), words: WEEKLY })).toEqual({ id: "msg_2", words: "" });
  expect(await ask({ at: min(3), words: "Hari Senin?" })).toEqual({ id: "msg_4", words: "" });
  expect(await ask({ at: min(5), words: "Zzz" })).toEqual({ id: "msg_6", words: "" });
});

test("a turn only the app or a helper wrote does not end the owner's turn", async () => {
  chat([
    his(1, "atur jadwal"), said(2, "Laporan mingguan hari Senin?"), his(4, "[claude-manager] Drive the open tasks"),
    his(5, "<task-notification>done</task-notification>"), said(6, "Selesai."),
  ]);
  expect(await ask({ at: min(3), words: WEEKLY })).toEqual({ id: "msg_2", words: "" });
});

test("with a task, only its parts are compared, also within the turn", async () => {
  chat([his(1, "atur jadwal"), said(2, "[T-5] Laporan mingguan hari Senin?"), said(3, WEEKLY.replace("?", " nanti.")), said(5, "[T-5] Selesai."), his(6, "lanjut")]);
  expect(await ask({ at: min(4), task: 5, words: WEEKLY })).toEqual({ id: "msg_2", words: "", task: 5 });
});

test("the question's turn without a reply: the first reply from the question on, else the last before", async () => {
  chat([his(1, "a"), said(2, "Before"), his(3, "atur jadwal"), his(5, "lanjut"), said(6, "After")]);
  expect(await ask({ at: min(4), words: WEEKLY })).toEqual({ id: "msg_6", words: "" });
  chat([his(1, "a"), said(2, "Before"), his(3, "atur jadwal")]);
  expect(await ask({ at: min(4), words: WEEKLY })).toEqual({ id: "msg_2", words: "" });
});

test("the route answers on /api/managers/:id/place", async () => {
  chat([his(1, "a button"), said(2, TITLE)]);
  const path = `/api/managers/${MID}/place`;
  const res = await routeIdRead(path, new URL(`http://localhost${path}?at=${min(1)}&words=${encodeURIComponent(TITLE)}`));
  expect(await res!.json()).toEqual({ id: "msg_2", words: TITLE });
});

test("no reply at all gives null, and a bad address is refused", async () => {
  chat([his(1, "a button")]);
  expect(await ask({ at: min(1), words: TITLE })).toBeNull();
  for (const query of ["", "?at=x", "?at=-1", "?at=5&task=0"]) expect((await place(MID, new URL(`http://localhost/p${query}`))).status).toBe(400);
});

test("common words do not count: the short reply with one real word beats the long one without", async () => {
  chat([
    his(1, "atur jadwal"), said(2, "Jadwal."),
    said(3, "Yang itu sudah saya cek dan ada untuk dengan atau juga akan bisa. The and with for this that."), said(4, "Selesai."),
  ]);
  expect(await ask({ at: min(3), words: "Apakah jadwal yang itu dan untuk dengan atau juga sudah ada? And the one with this?" })).toEqual({ id: "msg_2", words: "" });
});

test("a later recap that repeats the question: the reply nearest in time wins; without a time the newest", async () => {
  chat([his(1, "a"), said(2, TITLE), his(3, "lanjut"), said(9, `Recap. ${TITLE}`)]);
  expect(await ask({ at: min(3), words: TITLE })).toEqual({ id: "msg_2", words: TITLE });
  expect(await ask({ at: 0, words: TITLE })).toEqual({ id: "msg_9", words: TITLE });
});

test("a time of 0 gives the newest reply about it, not an error", async () => {
  chat([his(1, "a"), said(2, "[T-5] Laporan mingguan?"), said(3, "[T-5] Laporan mingguan hari Senin?"), said(4, "[T-6] Other"), said(5, "Selesai.")]);
  expect(await ask({ at: 0, task: 5 })).toEqual({ id: "msg_3", words: "", task: 5 });
  expect(await ask({ at: 0, words: "Jadwal mingguan Senin" })).toEqual({ id: "msg_3", words: "" });
  expect(await ask({ at: 0 })).toEqual({ id: "msg_5", words: "" });
});

const picture = (n: number) => line(n, "assistant", [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }]);

test("a reply that is only a picture is not a place to land", async () => {
  chat([his(1, "a"), picture(2)]);
  expect(await ask({ at: min(1), words: TITLE })).toBeNull();
  expect(await ask({ at: 0, words: TITLE })).toBeNull();
  chat([his(1, "a"), said(2, "Text"), picture(3)]);
  expect(await ask({ at: min(3), words: TITLE })).toEqual({ id: "msg_2", words: "" });
});
