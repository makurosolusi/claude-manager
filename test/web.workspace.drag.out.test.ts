import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { downloadUrlValue, FRESH_MS, HOVER_MS, makeDragOut, RETRY_MS } from "../src/web/lib/workspace.drag.out.ts";
import { downloadFile, fetchRaw, FilesError, whyFailed, type DownloadLink } from "../src/web/lib/workspace.files.ts";

const link = (path: string, kind: "file" | "dir" = "file"): DownloadLink => ({ url: `/api/workspace/files/dl/${path}`, name: path, filename: kind === "dir" ? `${path}.zip` : path, kind, expiresInMs: 60_000 });
const flush = () => new Promise((r) => setTimeout(r, 0));

/** A clock and a timer the test moves by hand. */
function fakeClock() {
  let now = 1_000;
  let due: { at: number; fn: () => void } | null = null;
  return {
    clock: { now: () => now, origin: () => "http://127.0.0.1:5757", setTimeout: ((fn: () => void, ms: number) => { due = { at: now + ms, fn }; return 1; }) as unknown as typeof setTimeout, clearTimeout: (() => { due = null; }) as unknown as typeof clearTimeout },
    advance(ms: number) { now += ms; if (due && due.at <= now) { const d = due; due = null; d.fn(); } },
  };
}
const dataTransfer = () => { const data = new Map<string, string>(); return { data, dt: { setData: (k: string, v: string) => data.set(k, v) } as unknown as DataTransfer }; };

describe("drag out to the Finder", () => {
  test("the DownloadURL value is mime:name:absolute url, and a colon in the name cannot split it", () => {
    expect(downloadUrlValue(link("app.bin"), "http://h:1")).toBe("application/octet-stream:app.bin:http://h:1/api/workspace/files/dl/app.bin");
    expect(downloadUrlValue({ ...link("a:b"), filename: "a:b.txt" }, "http://h:1")).toBe("application/octet-stream:a_b.txt:http://h:1/api/workspace/files/dl/a:b");
  });

  test("a link is minted after the hover delay, handed to one drag, and the next is minted when the drag ends", async () => {
    const { clock, advance } = fakeClock();
    const minted: string[] = [];
    const out = makeDragOut("proj", async (_root, path) => { minted.push(path); return link(`${path}-${minted.length}`); }, clock);
    const item = { path: "dist/app", kind: "file" as const };
    const first = dataTransfer();
    expect(out.apply(first.dt, item)).toBe(false); // nothing minted yet: the drag stays inside the page
    out.hover(item);
    advance(HOVER_MS - 1);
    expect(minted).toEqual([]);
    advance(1);
    await flush();
    expect(minted).toEqual(["dist/app"]);
    expect(out.apply(first.dt, item)).toBe(true);
    expect(first.data.get("DownloadURL")).toBe("application/octet-stream:dist/app-1:http://127.0.0.1:5757/api/workspace/files/dl/dist/app-1");
    out.done(item);
    await flush();
    expect(minted).toHaveLength(2); // the first link was spent by the drag
    const second = dataTransfer();
    expect(out.apply(second.dt, item)).toBe(true);
    expect(second.data.get("DownloadURL")).toContain("dist/app-2");
  });

  test("the default clock calls the timers as a browser accepts them, never as a method of another object", async () => {
    const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    let due: (() => void) | undefined;
    // A browser throws "Illegal invocation" for any other `this`; Bun does not, so the stubs do.
    function refuse(self: unknown) { if (self !== undefined && self !== globalThis) throw new TypeError("Illegal invocation"); }
    globalThis.setTimeout = function (this: unknown, fn: () => void) { refuse(this); due = fn; return 1; } as unknown as typeof setTimeout;
    globalThis.clearTimeout = function (this: unknown) { refuse(this); due = undefined; } as unknown as typeof clearTimeout;
    const minted: string[] = [];
    try {
      const out = makeDragOut("proj", async (_root, path) => { minted.push(path); return link(path); });
      const item = { path: "a", kind: "file" as const };
      out.hover(item);
      out.leave();
      expect(due).toBeUndefined();
      out.hover(item);
      due!();
    } finally {
      Object.assign(globalThis, real);
    }
    await flush();
    expect(minted).toEqual(["a"]);
  });

  test("leaving the row cancels the mint, a press mints at once, and an old link is not handed out", async () => {
    const { clock, advance } = fakeClock();
    let n = 0;
    const out = makeDragOut("proj", async () => link(`l${++n}`), clock);
    const item = { path: "a", kind: "file" as const };
    out.hover(item);
    out.leave();
    advance(HOVER_MS * 2);
    await flush();
    expect(n).toBe(0);
    out.press(item);
    out.press(item); // already in flight: one request
    await flush();
    expect(n).toBe(1);
    const dt = dataTransfer();
    expect(out.apply(dt.dt, item)).toBe(true);
    expect(dt.data.get("DownloadURL")).toStartWith("application/octet-stream:l1:");
    advance(FRESH_MS);
    expect(out.apply(dataTransfer().dt, item)).toBe(false);
  });

  test("folders and links out of the project never mint, and a failed mint is not retried until the pause is over", async () => {
    const { clock, advance } = fakeClock();
    let calls = 0;
    const out = makeDragOut("proj", async () => { calls++; throw new Error("gone"); }, clock);
    out.press({ path: "node_modules", kind: "dir" });
    out.press({ path: "ln", kind: "blocked" });
    await flush();
    expect(calls).toBe(0);
    expect(out.apply(dataTransfer().dt, { path: "node_modules", kind: "dir" })).toBe(false);
    const file = { path: "f", kind: "file" as const };
    out.press(file);
    await flush();
    out.press(file);
    out.hover(file);
    advance(HOVER_MS);
    await flush();
    expect(calls).toBe(1); // the failure is remembered
    expect(out.apply(dataTransfer().dt, file)).toBe(false);
    advance(RETRY_MS);
    out.press(file);
    await flush();
    expect(calls).toBe(2);
  });
});

describe("downloadFile", () => {
  const real = globalThis.fetch;
  const doc = globalThis.document;
  beforeEach(() => resetSession());
  afterEach(() => { globalThis.fetch = real; globalThis.document = doc; });

  test("mints a link and clicks a hidden anchor on it: no Blob, no object URL", async () => {
    const calls: { url: string; body?: string }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      if (url === "/api/session") return Response.json({ write: true, token: "t" });
      calls.push({ url, body: init.body as string | undefined });
      return Response.json(link("pkg", "dir"));
    }) as unknown as typeof fetch;
    clicked.length = 0;
    const anchor = { click() { clicked.push({ href: this.href, download: this.download }); }, remove() {}, href: "", download: "", hidden: false };
    globalThis.document = { createElement: () => anchor, body: { append() {} } } as unknown as Document;
    await downloadFile("proj", "pkg", answered(200));
    expect(calls).toEqual([{ url: "/api/workspace/files/dl?root=proj", body: JSON.stringify({ path: "pkg" }) }]);
    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.href).toMatch(/^\/api\/workspace\/files\/dl\/pkg\?t=[0-9a-f]{32}$/);
    expect(clicked[0]!.download).toBe("pkg.zip");
  });

  /** A page that has clicked the link `after` polls later sees the server's cookie for that link's ticket (`status`), or never does. */
  function answered(status: number | null, after = 3) {
    let polls = 0;
    let now = 0;
    const env = { now: () => now, wait: async (ms: number) => { now += ms; }, cookies: () => "" };
    env.cookies = () => {
      const ticket = /t=([0-9a-f]{32})/.exec(clicked.at(-1)?.href ?? "")?.[1];
      return status !== null && ++polls > after ? `theme=dark; cm-dl-other=200; cm-dl-${ticket}=${status}` : "theme=dark";
    };
    return env;
  }
  const clicked: { href: string; download: string }[] = [];
  const stubPage = () => {
    clicked.length = 0;
    globalThis.fetch = (async (url: string) => (url === "/api/session" ? Response.json({ write: true, token: "t" }) : Response.json(link("pkg")))) as unknown as typeof fetch;
    const anchor = { click() { clicked.push({ href: this.href, download: this.download }); }, remove() {}, href: "", download: "", hidden: false };
    globalThis.document = { createElement: () => anchor, body: { append() {} } } as unknown as Document;
  };

  test("stays pending from the click until the server answers the link, then resolves", async () => {
    stubPage();
    let settled = false;
    let release = () => {};
    const env = { ...answered(200, 1), wait: () => new Promise<void>((r) => { release = r; }) }; // the browser has not answered yet: every poll waits for the test
    const done = downloadFile("proj", "pkg", env).then(() => { settled = true; });
    await flush();
    await flush();
    expect(clicked).toHaveLength(1);
    expect(settled).toBe(false); // clicked, no answer yet: the row keeps its spinner
    release(); // the answer arrives after the first poll
    await flush();
    release();
    await done;
    expect(settled).toBe(true);
  });

  test("a link the dashboard refused rejects with a plain message instead of a silent failed download", async () => {
    stubPage();
    await expect(downloadFile("proj", "pkg", answered(404, 1))).rejects.toThrow("The dashboard refused this download (404)");
  });

  test("a 206 answer (the browser resumed the download under the same ticket) is not a refusal", async () => {
    stubPage();
    await downloadFile("proj", "pkg", answered(206));
  });

  test("with no answer it stops waiting when the link has expired", async () => {
    stubPage();
    const env = answered(null);
    await downloadFile("proj", "pkg", env); // link() lives 60 s; the fake clock jumps 100 ms per poll
    expect(env.now()).toBeGreaterThanOrEqual(60_000);
  });
});

describe("fetchRaw", () => {
  const real = globalThis.fetch;
  beforeEach(() => resetSession());
  afterEach(() => { globalThis.fetch = real; });

  test("a body that drops mid-transfer is a plain dashboard message, not the browser's bare \"Failed to fetch\"", async () => {
    globalThis.fetch = (async (url: string) => {
      if (url === "/api/session") return Response.json({ write: true, token: "t" });
      const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(4)); c.error(new TypeError("Failed to fetch")); } });
      return new Response(body);
    }) as unknown as typeof fetch;
    const err = await fetchRaw("proj", "a.png").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FilesError);
    expect(whyFailed(err)).toBe("The dashboard stopped sending the file");
  });
});
