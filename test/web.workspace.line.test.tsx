// T-1152: his message that waits for a free place stands in the chat as his own, until the echo of the same uuid replaces it.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueuedLine } from "../src/web/components/workspace.queue.tsx";

const probe = async (scene: string) => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "line.send.probe.ts"), scene], { stdout: "pipe", stderr: "inherit" });
  return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!) as Record<string, any>;
};
const noop = () => {};
const line = (message: object) => renderToStaticMarkup(createElement(QueuedLine, { message, running: false, name: "Kambing", onTakeBack: noop, onEdit: noop, onDismiss: noop } as never));
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("a message waiting for a free place", () => {
  test("says how many are before it and can be changed or taken back while nothing runs", () => {
    expect(text(line({ uuid: "u", before: 2 }))).toBe("Waits for a free place (2 before it) Change Take back");
    expect(text(line({ uuid: "u", before: 0, bare: true }))).toBe("Waits for a free place (0 before it) Take back");
    expect(text(line({ uuid: "u", before: 2, back: "done" }))).toStartWith("Taken back.");
  });
  test("two of them are listed from the record alone (a reload, a new chat) and stay once sent", async () => {
    const r = await probe("sent");
    expect(r.waiting).toEqual([{ text: "first", uuid: "u1", before: 2 }, { text: "second", uuid: "u2", before: 3, bare: true }]);
    expect(r.moved).toEqual([1, 2]);
    expect(r.sent).toEqual([{ text: "first", uuid: "u1" }, { text: "second", uuid: "u2", bare: true }]); // the echo of its uuid replaces it
  });
  test("one sent from this tab is listed once", async () => {
    const r = await probe("own");
    expect(r.waiting).toEqual([{ text: "hello", at: expect.any(Number), uuid: expect.any(String), before: 1 }]);
    expect(r.sent).toEqual([{ text: "hello", at: r.waiting[0].at, uuid: r.waiting[0].uuid }]);
  });
  test("tried again, it keeps the time he first sent it", async () => {
    const r = await probe("retry");
    expect(r.failed).toEqual([{ text: "hello", at: expect.any(Number), error: "budget paused for today" }]);
    expect(r.retried[0].at).toBe(r.failed[0].at);
    expect(r.retried[0].error).toBeUndefined();
  });
  test("taken back: said so, and its words go into the box", async () => {
    const r = await probe("takeback");
    expect(r.gone).toBe(true);
    expect(r.after[0]).toMatchObject({ text: "first", back: "done" });
    expect(r.taken).toEqual({ text: "first", images: [], uuid: "u1" });
    expect(r.left).toEqual(["second"]);
  });
  test("stopped before it started: not sent, and Try again goes out under a new id", async () => {
    const r = await probe("stopped");
    expect(r.stopped.map((p: { error: string }) => p.error)).toEqual(["It did not start.", "It did not start."]);
    expect(r.retried).toHaveLength(1);
    expect(r.retried[0]).not.toBe("u1");
  });
});
