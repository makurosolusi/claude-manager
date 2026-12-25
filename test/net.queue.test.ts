import { describe, expect, test } from "bun:test";
import { createQueue, priorityOf } from "../src/web/lib/net.queue.ts";

/** A queue over a fake server: each call stays open until the test answers it. */
function setup(slotMs?: number) {
  const sent: { url: string; answer: (res?: Response) => void; fail: (e: Error) => void }[] = [];
  const get = createQueue(
    (input) => new Promise<Response>((resolve, reject) => sent.push({ url: String(input), answer: (res = new Response("ok")) => resolve(res), fail: reject })),
    { max: 5, maxLow: 2, slotMs },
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
