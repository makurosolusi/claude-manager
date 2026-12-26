import { describe, expect, test } from "bun:test";
import { createQueue, priorityOf } from "../src/web/lib/net.queue.ts";

/** A queue over a fake server: each call stays open until the test answers it. */
function setup(slotMs?: number, lowWaitMs?: number) {
  const sent: { url: string; answer: (res?: Response) => void; fail: (e: Error) => void }[] = [];
  const get = createQueue(
    (input) => new Promise<Response>((resolve, reject) => sent.push({ url: String(input), answer: (res = new Response("ok")) => resolve(res), fail: reject })),
    { max: 5, maxLow: 2, slotMs, lowWaitMs },
  );
  return { get, sent, urls: () => sent.map((s) => s.url) };
}
const settle = () => Bun.sleep(5);
const fill = (get: ReturnType<typeof setup>["get"], n: number) => Array.from({ length: n }, (_, i) => get(`/api/r${i}`));

describe("the read queue", () => {
  test("background paths are low priority", () => {
    for (const path of ["/api/whatsnew", "/api/feedback/inbox?x=1", "/api/update", "/api/companion", "/api/usage/teams"]) expect(priorityOf(path)).toBe("low");
    for (const path of ["/api/overview", "/api/usages", "/api/agent-use"]) expect(priorityOf(path)).toBe("high");
  });

  test("what makes the page usable is first; slow counts over every project are low", () => {
    for (const path of ["/api/workspace/roots", "/api/workspace/sidebar"]) expect(priorityOf(path)).toBe("first");
    for (const path of ["/api/managers", "/api/managers/m1", "/api/managers/m1/transcript?limit=50", "/api/managers/divisions?cwd=%2Fp", "/api/divisions"]) expect(priorityOf(path)).toBe("next");
    for (const path of ["/api/projects?hidden=include", "/api/workspace/git"]) expect(priorityOf(path)).toBe("low");
    for (const path of ["/api/managers/m1/workers", "/api/workspace/history?root=p", "/api/divisions/web/stats"]) expect(priorityOf(path)).toBe("high");
  });

  test("the slow list of outside sessions gets no turn ahead of others", () => {
    for (const path of ["/api/managers/outside", "/api/managers/outside?x=1"]) expect(priorityOf(path)).toBe("high");
    expect(priorityOf("/api/managers/outsider")).toBe("next");
  });

  test("the page's own reads pass those that waited longer, and slow ones hold two turns at most", async () => {
    const { get, sent, urls } = setup();
    void get("/api/projects?a");
    void get("/api/projects?b");
    void get("/api/workspace/git");
    void fill(get, 4); // r3 waits
    void get("/api/divisions");
    void get("/api/workspace/roots");
    expect(urls()).toEqual(["/api/projects?a", "/api/projects?b", "/api/r0", "/api/r1", "/api/r2"]);
    for (const i of [2, 3, 4]) sent[i]!.answer();
    await settle();
    expect(urls().slice(5)).toEqual(["/api/workspace/roots", "/api/divisions", "/api/r3"]);
    sent[5]!.answer();
    await settle();
    expect(sent).toHaveLength(8); // a turn stays free: git waits for one of the slow ones
    sent[0]!.answer();
    await settle();
    expect(urls()[8]).toBe("/api/workspace/git");
  });

  test("a low read that waited long enough goes before the high ones, still at most two at once", async () => {
    const { get, sent, urls } = setup(undefined, 20);
    void fill(get, 5);
    void get("/api/usage/a");
    void get("/api/usage/b");
    void get("/api/usage/c");
    await Bun.sleep(30);
    for (const n of [5, 6]) void get(`/api/r${n}`);
    for (const i of [0, 1, 2]) sent[i]!.answer();
    await settle();
    expect(urls().slice(5)).toEqual(["/api/usage/a", "/api/usage/b", "/api/r5"]);
  });

  test("five reads at once; the next goes when a body has ended", async () => {
    const { get, sent, urls } = setup();
    void fill(get, 7);
    expect(urls()).toEqual(["/api/r0", "/api/r1", "/api/r2", "/api/r3", "/api/r4"]);
    let close = () => {};
    sent[0]!.answer(new Response(new ReadableStream({ start: (c) => { close = () => c.close(); } })));
    await settle();
    expect(sent).toHaveLength(5); // headers alone do not free the turn
    close();
    await settle();
    expect(urls()[5]).toBe("/api/r5");
  });

  test("at most two low reads at once, and a waiting high one goes before them", async () => {
    const { get, sent, urls } = setup();
    void get("/api/usage/a");
    void get("/api/usage/b");
    void get("/api/usage/c");
    expect(urls()).toEqual(["/api/usage/a", "/api/usage/b"]);
    void fill(get, 4);
    expect(sent).toHaveLength(5);
    sent[0]!.answer();
    await settle();
    expect(urls()[5]).toBe("/api/r3"); // asked after /api/usage/c
    sent[1]!.answer();
    await settle();
    expect(urls()[6]).toBe("/api/usage/c");
  });

  test("an aborted read leaves the queue and is never sent", async () => {
    const { get, sent, urls } = setup();
    void fill(get, 5);
    const ctrl = new AbortController();
    const gone = get("/api/gone", { signal: ctrl.signal });
    void get("/api/next");
    ctrl.abort();
    await expect(gone).rejects.toMatchObject({ name: "AbortError" });
    await expect(get("/api/late", { signal: ctrl.signal })).rejects.toMatchObject({ name: "AbortError" });
    sent[0]!.answer();
    await settle();
    expect(urls().slice(5)).toEqual(["/api/next"]);
  });

  test("a failed request and a failed body free their turn", async () => {
    const { get, sent, urls } = setup();
    const [first] = fill(get, 7);
    sent[0]!.fail(new Error("offline"));
    await expect(first!).rejects.toThrow("offline");
    sent[1]!.answer(new Response(new ReadableStream({ start: (c) => c.error(new Error("cut")) })));
    await settle();
    expect(urls().slice(5)).toEqual(["/api/r5", "/api/r6"]);
  });

  test("a stream frees its turn at the headers", async () => {
    const { get, sent } = setup();
    void fill(get, 6);
    sent[0]!.answer(new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } }));
    await settle();
    expect(sent).toHaveLength(6);
  });

  test("a read that hangs frees its turn after the time limit", async () => {
    const { get, sent } = setup(20);
    void fill(get, 6);
    expect(sent).toHaveLength(5);
    await Bun.sleep(40);
    expect(sent).toHaveLength(6);
  });

  test("writes, keepalive, the token, the sync tick, the events stream and other URLs never wait", () => {
    const { get, sent } = setup();
    void fill(get, 5);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) void get("/api/tasks", { method });
    void get("/api/notes/1", { keepalive: true });
    for (const url of ["/api/session", "/api/meta", "/api/remotes/events", "/assets/vad/model.onnx", "http://127.0.0.1:1/api/x"]) void get(url);
    expect(sent).toHaveLength(15);
  });
});
