import { describe, expect, test } from "bun:test";
import { uploadNoteImage } from "../src/web/lib/notes.client.ts";
import { uploadsBusy, whileUploading } from "../src/web/lib/uploads.busy.ts";

describe("uploadsBusy", () => {
  test("busy while an upload runs; an upload that fails releases the hold", async () => {
    let fail!: (e: Error) => void;
    const running = whileUploading(new Promise<void>((_, reject) => { fail = reject; }));
    expect(uploadsBusy()).toBe(true);
    fail(new Error("connection lost"));
    await expect(running).rejects.toThrow("connection lost");
    expect(uploadsBusy()).toBe(false);
  });

  test("a note image holds while it is sent", async () => {
    let answer!: () => void;
    let sent!: () => void;
    const started = new Promise<void>((r) => { sent = r; });
    const fetcher = (() => new Promise<Response>((r) => { answer = () => r(Response.json({ url: "/a.png" })); sent(); })) as unknown as typeof fetch;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ token: "t" })) as unknown as typeof fetch; // the page's session read
    try {
      const upload = uploadNoteImage(new Blob(["x"]), undefined, fetcher);
      await started;
      expect(uploadsBusy()).toBe(true);
      answer();
      await upload;
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(uploadsBusy()).toBe(false);
  });
});
