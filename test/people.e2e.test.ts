import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { ChatAnswer, ChatListAnswer, MessageView, SendAnswer, UploadAnswer } from "../src/people/people.types.ts";
import { FILE_NAME_HEADER } from "../src/people/people.types.ts";
import { linkedPair, managerRows, relay, useRelay, type Person } from "./people.flow.helpers.ts";
import { useTempHome } from "./test.home.ts";

// Two computers, each a process with its own HOME, host loops, host socket and dashboard API, over the repo's own relay on a local port.
// Everything goes through the routes the page calls.

const TOKEN = "t".repeat(64); // test-only
const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 5000 }, (_, i) => i & 255)]);
const running: Bun.Subprocess[] = [];

useTempHome();
afterEach(async () => { // before useRelay's: the processes go first, then their folders
  for (const p of running.splice(0)) {
    p.kill("SIGKILL");
    await p.exited;
  }
});
useRelay();

interface Reply { status: number; body: any; res: Response }
interface Computer { person: Person; ask(method: string, path: string, o?: { json?: unknown; raw?: Uint8Array<ArrayBuffer>; headers?: Record<string, string> }): Promise<Reply> }

async function computer(person: Person, relayUrl: string): Promise<Computer> {
  const { dir } = person;
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "people.e2e.side.ts")], {
    env: { ...process.env, HOME: dir, CLAUDE_MANAGER_HOME: dir, CLAUDE_CONFIG_DIR: join(dir, "claude"), NODE_ENV: "test", E2E_RELAY: relayUrl, E2E_TOKEN: TOKEN }, stdout: "pipe", stderr: "inherit",
  });
  running.push(p);
  const { value } = await p.stdout.getReader().read();
  const origin = `http://127.0.0.1:${Number(new TextDecoder().decode(value))}`;
  return {
    person,
    async ask(method, path, o = {}) {
      const headers = { origin, "x-cm-token": TOKEN, "content-type": o.raw ? "application/octet-stream" : "application/json", ...o.headers };
      const res = await fetch(`${origin}/api/${path}`, { method, headers, body: o.raw ?? (o.json === undefined ? undefined : JSON.stringify(o.json)) });
      return { status: res.status, res, body: res.headers.get("content-type")?.startsWith("application/json") ? await res.clone().json() : null };
    },
  };
}

/** Waits until `look` finds something; it is asked again and again, as the page does. */
async function until<T>(what: string, look: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) {
    const found = await look();
    if (found) return found;
  }
  throw new Error(`nothing after ${ms / 1000} s: ${what}`);
}

/** What the owner of `me` sees and does in the chat with `them`. */
function chatOf(me: Computer, them: Computer) {
  const path = `people-chat/${them.person.id}`;
  const open = async (): Promise<ChatAnswer> => (await me.ask("GET", path)).body;
  const find = async (text: string): Promise<MessageView | undefined> => (await open()).messages.find((m) => m.text === text);
  return {
    path, open, find,
    list: async (): Promise<ChatListAnswer> => (await me.ask("GET", "people-chat")).body,
    send: async (json: object): Promise<MessageView> => {
      const r = await me.ask("POST", `${path}/send`, { json });
      expect([r.status, r.body?.error]).toEqual([200, undefined]);
      return (r.body as SendAnswer).message;
    },
    upload: async (name: string, raw: Uint8Array<ArrayBuffer>): Promise<string> => ((await me.ask("POST", "people-chat/files", { raw, headers: { [FILE_NAME_HEADER]: encodeURIComponent(name) } })).body as UploadAnswer).file.id,
    arrived: (text: string) => until(`"${text}" at ${me.person.name}`, () => find(text)),
    state: (id: string, state: string) => until(`${id} is ${state} at ${me.person.name}`, async () => (await open()).messages.some((m) => m.id === id && m.state === state)),
  };
}

test("two people write to each other through their dashboards", async () => {
  const r = relay();
  const [alpha, beta] = await linkedPair(r);
  const [a, b] = await Promise.all([computer(alpha, r.url), computer(beta, r.url)]);
  const [at, bt] = [chatOf(a, b), chatOf(b, a)];

  // text both ways, ticks, a reply; the same key twice is one message
  const key = "0123456789abcdef";
  const hi = await at.send({ text: "hi beta", key });
  expect((await at.send({ text: "hi beta", key })).id).toBe(hi.id);
  expect(hi.state).toBe("waiting");
  const got = await bt.arrived("hi beta");
  expect(got).toMatchObject({ mine: false, state: null });
  expect(await bt.list()).toMatchObject({ unread: 1, chats: [{ name: "alpha", ready: "ready", caps: ["text", "file"], online: true, last: { seq: got.seq, text: "hi beta" } }] });
  await at.state(hi.id, "delivered");
  expect((await b.ask("POST", `${bt.path}/read`, { json: { upTo: got.seq } })).body).toEqual({ unread: 0 });
  await at.state(hi.id, "read");
  const answer = await bt.send({ text: "hi alpha", re: { id: got.id, mine: false } });
  expect((await at.arrived("hi alpha")).quote).toEqual({ id: hi.id, mine: true, text: "hi beta", fileName: null, gone: false });

  // a picture and a 1 MB file
  const big = crypto.getRandomValues(new Uint8Array(65_536));
  const megabyte = Uint8Array.from({ length: 1024 ** 2 }, (_, i) => big[i % big.length]! ^ (i >> 16));
  for (const [name, bytes, type] of [["holiday.png", PICTURE, "image/png"], ["plan.zip", megabyte, "application/octet-stream"]] as const) {
    await at.send({ text: name, file: await at.upload(name, bytes) });
    const file = await until(`${name} complete`, async () => { const f = (await bt.find(name))?.file; return f?.state === "done" && f; });
    expect(file).toMatchObject({ name, size: bytes.length, moved: bytes.length, picture: type === "image/png" });
    const { res } = await b.ask("GET", `people-chat/files/${file.id}`);
    expect([res.headers.get("content-type"), Bun.hash(await res.arrayBuffer())]).toEqual([type, Bun.hash(bytes)]);
    await until(`${name} confirmed`, async () => (await at.find(name))?.file?.state === "done");
  }

  // delete for both, and only here
  expect((await a.ask("DELETE", `${at.path}/messages/${hi.id}?mine=1&both=1`)).body).toEqual({ ok: true, both: true });
  await until("deleted over there", async () => (await bt.open()).messages.some((m) => m.id === hi.id && m.kind === "deleted" && m.text === ""));
  expect((await b.ask("DELETE", `${bt.path}/messages/${answer.id}?mine=1&both=0`)).body).toEqual({ ok: true, both: false });

  // muted: it comes, but does not count
  expect((await b.ask("PATCH", bt.path, { json: { muted: true } })).body.chat.muted).toBe(true);
  const before = (await bt.open()).chat.unread;
  await at.send({ text: "psst" });
  await bt.arrived("psst");
  expect(await bt.list()).toMatchObject({ unread: 0, chats: [{ muted: true, unread: before + 1 }] });
  await bt.send({ text: "after" });
  await at.arrived("after");
  expect(await at.find("hi alpha")).toMatchObject({ kind: "msg" }); // sent after the deletion here, so a notice of it would have come first

  // an agent gets nothing, on any route
  const mine = (await at.find("psst"))!, held = (await at.find("plan.zip"))!.file!;
  const agent = { "x-test-agent": "1" };
  const routes: [string, string, object?][] = [
    ["GET", "people-chat"], ["GET", at.path], ["GET", `people-chat/files/${held.id}`], ["POST", "people-chat/files", { raw: PICTURE }], ["POST", `${at.path}/send`, { json: { text: "from an agent" } }],
    ["POST", `${at.path}/read`, { json: { upTo: 1e6 } }], ["PATCH", at.path, { json: { nickname: "x" } }], ["PATCH", "people-chat/settings", { json: { receipts: false } }], ["DELETE", `${at.path}/messages/${mine.id}?mine=1&both=1`], ["DELETE", at.path],
  ];
  const seen = await at.open();
  for (const [method, path, o] of routes) {
    const reply = await a.ask(method, path, { ...o, headers: agent });
    expect([method, path, reply.status, reply.body]).toEqual([method, path, 403, { error: "Only the owner can do this: these are private messages between people.", code: "agent" }]);
  }
  expect((await at.open()).messages.map((m) => m.id)).toEqual(seen.messages.map((m) => m.id));

  // unlinked: the old messages stay, nothing goes either way
  expect((await a.ask("POST", "peers/unlink", { json: { device: beta.id } })).status).toBe(200);
  const old = await at.open();
  expect(old.chat).toMatchObject({ link: "unlinked", name: "beta" });
  expect((await a.ask("POST", `${at.path}/send`, { json: { text: "too late" } })).body.code).toBe("unlinked");
  await b.ask("POST", `${bt.path}/send`, { json: { text: "are you there?" } });
  await Bun.sleep(3_000); // several of the inbox's 1 s pauses: anything on its way would be here
  expect((await at.open()).messages.map((m) => m.id)).toEqual(old.messages.map((m) => m.id));

  // the host forgot beta's keys, but not when its last hello came: an older one must stay refused
  const hello = await until("alpha's host forgets the keys", async () => {
    const h = alpha.chat.query("SELECT peer_at, caps FROM hello WHERE device = ?").get(beta.id) as { peer_at: number | null; caps: string | null };
    return h.caps === null && h;
  });
  expect(hello.peer_at).toBeGreaterThan(0);

  // the managers' side of both never saw any of it
  expect([managerRows(alpha), managerRows(beta)]).toEqual([0, 0]);
}, 120_000);
