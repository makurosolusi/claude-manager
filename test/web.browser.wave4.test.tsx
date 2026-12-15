import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChooserView, CHOOSER_MAX_BYTES, CHOOSER_MAX_FILES, FileChooser, chooserProblem, uploadFiles } from "../src/web/components/browser.chooser.tsx";
import { DownloadsButton, DownloadsView, downloadsPath, fetchDownloadList, saveDownload, sizeText } from "../src/web/components/browser.downloads.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";

class Sock {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() {}
  push(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); }
}

async function readyFeed() {
  const sock = new Sock();
  const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
  await Promise.resolve();
  sock.onopen?.({});
  sock.push({ type: "ready" });
  sock.sent.length = 0;
  return { sock, feed };
}

const noop = () => {};
const file = (name: string, size = 3) => new File([new Uint8Array(size)], name);
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

describe("file chooser box", () => {
  const view = (multiple: boolean, extra: { busy?: boolean; error?: string | null } = {}) =>
    renderToStaticMarkup(<ChooserView multiple={multiple} busy={extra.busy ?? false} error={extra.error ?? null} onFiles={noop} onCancel={noop} />);

  test("asks for a file, with Choose and Cancel", () => {
    const html = view(false);
    expect(html).toContain("The page wants a file");
    expect(html).toContain("Choose files…");
    expect(html).toContain("Cancel");
    expect(html).toContain('type="file"');
    expect(html).not.toContain("multiple");
  });

  test("respects multiple", () => {
    const html = view(true);
    expect(html).toContain("The page wants files");
    expect(html).toContain('multiple=""');
  });

  test("shows the upload state and the error, and locks the buttons while busy", () => {
    const html = view(false, { busy: true, error: "Too big" });
    expect(html).toContain("Uploading…");
    expect(html).toContain("Too big");
    expect(html.match(/disabled=""/g)?.length).toBe(2);
  });

  test("shows nothing without control or before a chooser opens", () => {
    expect(renderToStaticMarkup(<FileChooser feed={null} id="b1" enabled={false} />)).toBe("");
    expect(renderToStaticMarkup(<FileChooser feed={null} id="b1" enabled />)).toBe("");
  });
});

describe("chooser caps", () => {
  test("accepts a normal pick", () => {
    expect(chooserProblem([file("a")], false)).toBeNull();
    expect(chooserProblem([file("a"), file("b")], true)).toBeNull();
  });

  test("refuses nothing, several for a single chooser, too many and too big", () => {
    expect(chooserProblem([], true)).toContain("at least one");
    expect(chooserProblem([file("a"), file("b")], false)).toContain("one file");
    const many = Array.from({ length: CHOOSER_MAX_FILES + 1 }, (_, i) => file(`f${i}`));
    expect(chooserProblem(many, true)).toContain(`${CHOOSER_MAX_FILES}`);
    expect(chooserProblem([{ size: CHOOSER_MAX_BYTES + 1 }], true)).toContain("50 MB");
    expect(chooserProblem([{ size: CHOOSER_MAX_BYTES / 2 }, { size: CHOOSER_MAX_BYTES / 2 }], true)).toBeNull();
  });
});

describe("upload", () => {
  const fake = (answer: Response, calls: { url: string; init: RequestInit }[]) => {
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "tok" });
      calls.push({ url, init });
      return answer;
    }) as never;
  };

  test("posts multipart field files to the session's upload route with the token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    fake(Response.json({ ok: true }), calls);
    await uploadFiles("b-1", [file("a.txt"), file("b.txt")]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/api/browser/sessions/b-1/upload");
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>)["X-CM-Token"]).toBe("tok");
    const body = calls[0]!.init.body as FormData;
    expect(body.getAll("files").map((f) => (f as File).name)).toEqual(["a.txt", "b.txt"]);
  });

  test("throws the server's message when the page refused", async () => {
    fake(Response.json({ ok: false, error: "No chooser is open." }, { status: 409 }), []);
    await expect(uploadFiles("b-1", [file("a")])).rejects.toThrow("No chooser is open.");
  });

  test("the cancel goes out as an exact bchooser message", async () => {
    const { sock, feed } = await readyFeed();
    expect(feed.cancelChooser("b-1")).toBe(true);
    expect(sock.sent).toEqual([{ type: "bchooser", id: "b-1", cancel: true }]);
  });

  test("the feed passes on bchooser, closed and bdownloads", async () => {
    const { sock, feed } = await readyFeed();
    const got: unknown[] = [];
    feed.on("chooser", (c) => got.push(c));
    feed.on("downloads", (d) => got.push(d));
    sock.push({ type: "bchooser", id: "b-1", multiple: true });
    sock.push({ type: "bchooser", id: "b-1", closed: true });
    sock.push({ type: "bdownloads", id: "b-1", count: 2 });
    expect(got).toEqual([{ type: "bchooser", id: "b-1", multiple: true }, { type: "bchooser", id: "b-1", closed: true }, { type: "bdownloads", id: "b-1", count: 2 }]);
  });
});

describe("downloads", () => {
  const files = [{ name: "report 1.pdf", size: 2048, mtime: 1_700_000_000_000 }, { name: "a.csv", size: 12, mtime: 1_700_000_100_000 }];

  test("lists each file with a download link to the GET route", () => {
    const html = renderToStaticMarkup(<DownloadsView id="b-1" files={files} />);
    expect(html).toContain('href="/api/browser/sessions/b-1/downloads/report%201.pdf"');
    expect(html).toContain('download="report 1.pdf"');
    expect(html).toContain("2.0 KB");
    expect(html).toContain("12 B");
    expect(html.match(/<li/g)?.length).toBe(2);
  });

  test("a click fetches the file with the token and saves it through a blob link", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    globalThis.fetch = (async (url: string) => (url === "/api/session" ? Response.json({ token: "tok" }) : new Response("x"))) as never;
    const doFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return new Response("hello");
    }) as never;
    const link = { href: "", download: "", clicked: false, removed: false, click() { this.clicked = true; }, remove() { this.removed = true; } };
    const revoked: string[] = [];
    const realDoc = (globalThis as { document?: unknown }).document;
    const realCreate = URL.createObjectURL;
    const realRevoke = URL.revokeObjectURL;
    (globalThis as { document?: unknown }).document = { createElement: () => link, body: { appendChild: noop } };
    URL.createObjectURL = () => "blob:test";
    URL.revokeObjectURL = (u: string) => { revoked.push(u); };
    try {
      await saveDownload("b-1", "a b.txt", doFetch);
    } finally {
      (globalThis as { document?: unknown }).document = realDoc;
      URL.createObjectURL = realCreate;
      URL.revokeObjectURL = realRevoke;
    }
    expect(calls).toEqual([{ url: "/api/browser/sessions/b-1/downloads/a%20b.txt", headers: { "X-CM-Token": "tok" } }]);
    expect(link).toMatchObject({ href: "blob:test", download: "a b.txt", clicked: true, removed: true });
    expect(revoked).toEqual(["blob:test"]);
  });

  test("a refused file throws the server's message and the list parses a bare array", async () => {
    globalThis.fetch = (async () => Response.json({ token: "tok" })) as never;
    const refuse = (async () => Response.json({ error: "Not allowed." }, { status: 403 })) as never;
    await expect(saveDownload("b-1", "a", refuse)).rejects.toThrow("Not allowed.");
    const list = (async () => Response.json([{ name: "a", size: 1, mtime: 2 }])) as never;
    expect(await fetchDownloadList("b-1", list)).toEqual([{ name: "a", size: 1, mtime: 2 }]);
  });

  test("the view shows an error line", () => {
    expect(renderToStaticMarkup(<DownloadsView id="b-1" files={files} error="Not allowed." />)).toContain("Not allowed.");
  });

  test("paths and sizes", () => {
    expect(downloadsPath("b-1")).toBe("/api/browser/sessions/b-1/downloads");
    expect(sizeText(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  test("the button is hidden at zero and without control", () => {
    expect(renderToStaticMarkup(<DownloadsButton feed={null} id="b-1" enabled />)).toBe("");
    expect(renderToStaticMarkup(<DownloadsButton feed={null} id="b-1" enabled={false} />)).toBe("");
  });
});
