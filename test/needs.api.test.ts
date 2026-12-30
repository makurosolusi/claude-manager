import { afterEach, describe, expect, test } from "bun:test";
import { HostCallError, HostDownError, type hostSubscribe } from "../src/host/host.client.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { buildNeeds } from "../src/needs/needs.build.ts";
import type { NeedsView } from "../src/needs/needs.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { hostDownOk } from "../src/server/api.routes.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { makeNeedsModule } from "../src/server/needs.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
afterEach(() => setPrivacy(false));
const PORT = 5759; // test-only
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const db = undefined as never; // the module never touches the database
const VIEW = { at: 1, count: 0, items: [], later: 0, partial: [], closed: [] };

function mod(reply: (verb: string) => unknown = () => VIEW) {
  const sent: { verb: string; args: unknown }[] = [];
  const m = makeNeedsModule(async (r) => {
    sent.push(r);
    const out = reply(r.verb);
    if (out instanceof Error) throw out;
    return out;
  });
  const request = (action: string, body: unknown, h: Record<string, string> = {}) =>
    new Request(`${BASE}/api/needs/${action}`, { method: "POST", headers: { origin: BASE, "content-type": "application/json", "x-cm-token": TOKEN, ...h }, body: JSON.stringify(body) });
  const post = (action: string, body: unknown, o: { h?: Record<string, string>; session?: WriteSession; agent?: boolean } = {}) => {
    const req = request(action, body, o.h);
    if (o.agent) markActor(req, "manager:m1");
    return m.write(req, db, `/api/needs/${action}`, o.session ?? RW, PORT);
  };
  const get = async (req = new Request(`${BASE}/api/needs`)) => m.read(db, new URL(req.url), req, RW)!;
  return { m, sent, post, get };
}

describe("who may use it", () => {
  test("an agent is refused on every route, and nothing reaches the host", async () => {
    const { sent, post, get } = mod();
    const bodies = { answer: { answers: [{ id: 1, answer: "yes" }] }, undo: { ids: [1] }, snooze: { keys: ["question:1"], until: "tonight" }, finish: { ids: [1] }, ask: { key: "question:1", text: "why?" } };
    for (const [action, body] of Object.entries(bodies)) expect([action, (await post(action, body, { agent: true })).status]).toEqual([action, 403]);
    const read = new Request(`${BASE}/api/needs`);
    markActor(read, "manager:m1");
    expect((await get(read)).status).toBe(403);
    expect(sent).toEqual([]);
  });

  test("the same write checks as every route: token, origin, a read-only dashboard", async () => {
    const { sent, post } = mod();
    const body = { ids: [1] };
    expect((await post("undo", body, { h: { "x-cm-token": "" } })).status).toBe(403);
    expect((await post("undo", body, { h: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await post("undo", body, { session: { readOnly: true, token: null } })).status).toBe(403);
    expect((await post("other", body)).status).toBe(405);
    expect(sent).toEqual([]);
  });

  test("who acts is the server's word: a `by` in the body is refused, not used", async () => {
    const { sent, post } = mod(() => ({ items: [] }));
    expect((await post("answer", { answers: [{ id: 1, answer: "yes" }], by: "owner:someone" })).status).toBe(400);
    expect(sent).toEqual([]);
    await post("answer", { answers: [{ id: 1, answer: "push now" }] });
    await post("undo", { ids: [1] });
    await post("snooze", { keys: ["job:j1:r1"], until: "dismiss" });
    await post("finish", { batch: "b", undo: true });
    expect(sent).toEqual([
      { verb: "questions.answer", args: { answers: [{ id: 1, answer: "push now" }], by: "owner:loopback" } }, // never `send`, where a push would be an order
      { verb: "questions.undo", args: { ids: [1], by: "owner:loopback" } },
      { verb: "needs.snooze", args: { keys: ["job:j1:r1"], until: "dismiss", by: "owner:loopback" } },
      { verb: "tasks.finish", args: { batch: "b", undo: true, by: "owner:loopback" } },
    ]);
  });
});

describe("answers", () => {
  test("a question goes to the host as his, and its 400, 404 and 409 pass", async () => {
    const { sent, post } = mod(() => ({ ask: { id: 1 } }));
    expect((await post("ask", { key: "question:1", text: "why?", to: "m2" })).status).toBe(200);
    expect(sent).toEqual([{ verb: "needs.ask", args: { key: "question:1", text: "why?", to: "m2", by: "owner:loopback" } }]);
    for (const status of [400, 404, 409]) expect((await mod(() => new HostCallError("no", status)).post("ask", { key: "k", text: "t" })).status).toBe(status);
  });

  test("the list as the host has it; its own status passes, and a stopped host is no failed request", async () => {
    expect(await (await mod().get()).json()).toEqual(VIEW);
    const taken = await mod(() => new HostCallError("Q-1 is already answered", 409)).post("answer", { answers: [{ id: 1, answer: "yes" }] });
    expect([taken.status, await taken.json()]).toEqual([409, { error: "Q-1 is already answered" }]);
    const down = mod(() => new HostDownError("host down"));
    expect((await down.get()).status).toBe(503);
    const soft = await hostDownOk(down.m).read(db, new URL(`${BASE}/api/needs`), new Request(`${BASE}/api/needs`), RW)!;
    expect([soft.status, await soft.json()]).toEqual([200, expect.objectContaining({ hostDown: true })]);
    expect((await mod().get(new Request(`${BASE}/api/needs/other`))).status).toBe(404);
  });

  test("privacy mode masks the paths in every text, and an option sent back masked reaches the manager whole", async () => {
    const path = `${home.home}/client/logo.png`;
    const item = { key: "question:3", title: `Use ${path}?`, options: [path, "no"] };
    const { sent, post, get } = mod((verb) => (verb === "needs.list" ? { ...VIEW, count: 1, items: [item] } : { items: [] }));
    setPrivacy(true);
    const shown = (await (await get()).json()) as { items: { title: string; options: string[] }[] };
    expect(JSON.stringify(shown)).not.toContain(home.home);
    expect(shown.items[0]!.options[0]).toBe("~/client/logo.png");
    await post("answer", { answers: [{ id: 3, answer: shown.items[0]!.options[0] }, { id: 4, answer: "no" }] });
    expect(sent.at(-1)!.args).toMatchObject({ answers: [{ id: 3, answer: path }, { id: 4, answer: "no" }] });
  });

  test("privacy mode masks the facts behind a text as it masks the text", async () => {
    const path = `${home.home}/client/run.sh`;
    const view = buildNeeds({
      approvals: [], requests: [], questions: [], parked: [], friends: [], tools: [], closed: [], partial: [],
      browsers: [{ id: "b", managerId: null, name: "Max's browser", agent: "Max", why: `upload ${path}`, at: 1 }],
      chats: [{ id: "m1", resumes: false, view: { state: "failed", reason: "crash", since: 1, workers: 0, asks: 0, detail: `crash: ${path} not found` } }],
      jobs: [{ id: "j", runId: "r", subject: `run ${path}`, timeout: false, managerId: null, at: 1 }], finished: [{ id: 1, key: "finished:1:1", managerId: null, project: "p", title: "t", moved: 1, why: "unverified" }],
    }, new Map(), 2);
    expect(view.items.map((i) => JSON.stringify(i.say?.facts).includes(path))).toEqual([true, true, true, false]);
    setPrivacy(true);
    const shown = (await (await mod(() => view).get()).json()) as NeedsView;
    expect(JSON.stringify(shown)).not.toContain(home.home);
    expect(shown.items.map((i) => i.say)).toEqual([
      { code: "browser", facts: { agent: "Max", why: "upload ~/client/run.sh" } }, { code: "chat-stopped", facts: { exit: "crash: ~/client/run.sh not found" } },
      { code: "job-failed", facts: { job: "run ~/client/run.sh" } }, { code: "finished", facts: { why: "unverified" } },
    ]);
  });
});

describe("the hub", () => {
  const tab = (hello = true) => {
    const frames: string[] = [];
    return { frames, data: { deviceId: null, hello, subs: new Set<string>(), helloTimer: null }, readyState: 1, send: (f: string) => frames.push(f), getBufferedAmount: () => 0, close: () => {} };
  };
  const rig = (tabs: ReturnType<typeof tab>[]) => {
    const emit = new Map<string, (e: HostEvent) => void>();
    const closed = new Map<string, () => void>();
    let t = 0;
    const feeds = createFeeds({
      subscribe: ((id: string, onEvent: (e: HostEvent) => void, o: { onClose(): void }) => (emit.set(id, onEvent), closed.set(id, o.onClose), () => {})) as unknown as typeof hostSubscribe,
      voiceTo: () => tabs as unknown as Ws[], resubscribeMs: 60_000, voice: { now: () => t },
    });
    t = 20_000; // a server that just started gives the voice to nobody yet
    return { feeds, emit, closed };
  };
  const work = (n: number): HostEvent => ({ type: "work", id: `w${n}`, managerIds: ["m-1"] });
  const types = (t: ReturnType<typeof tab>) => t.frames.map((f) => (JSON.parse(f) as { type: string }).type);

  test("work reaches every tab once, from the host-wide feed only, and 60 of them do not repeat a voice clip", () => {
    const [a, b, early] = [tab(), tab(), tab(false)];
    const { feeds, emit } = rig([a, b, early]);
    feeds.watchVoice(a as unknown as Ws);
    feeds.join("m-1", a as unknown as Ws);
    const clip: HostEvent = { type: "voice", id: "c1", text: "Halo.", at: 9 };
    emit.get("*")!(clip);
    for (let n = 0; n < 60; n++) for (const feed of ["*", "m-1"]) emit.get(feed)!(work(n));
    emit.get("m-1")!(clip);
    const count = (t: typeof a) => [types(t).filter((x) => x === "voice").length, types(t).filter((x) => x === "work").length];
    expect([count(a), count(b)]).toEqual([[1, 60], [0, 60]]); // a clip goes to one page; b never said hello to the voice relay
    expect(early.frames).toEqual([]);
    feeds.stop();
  });

  test("when the host goes away the tabs are told to read again, once", () => {
    const a = tab();
    const { feeds, closed } = rig([a]);
    feeds.watchVoice(a as unknown as Ws);
    closed.get("*")!();
    closed.get("*")!();
    expect(types(a)).toEqual(["work"]);
    feeds.stop();
  });
});
