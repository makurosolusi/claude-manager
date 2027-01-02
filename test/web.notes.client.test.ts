import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { addImages, imageFiles, imageProblem } from "../src/web/lib/notes.image.ts";
import { addSpoken, decisionToBrain, isConflict, itemToTask, listNotes, saveNote, uploadNoteImage } from "../src/web/lib/notes.client.ts";
import { NOTE_IMAGE_MAX_BYTES } from "../src/notes/notes.types.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown }
const realFetch = globalThis.fetch;
let calls: Call[] = [];
let answer: (c: Call) => { status?: number; json: unknown } = () => ({ json: {} });

// test-only: a dashboard that hands out a session token and answers each notes call with `answer`.
beforeEach(() => {
  calls = [];
  resetSession();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/session") return Response.json({ write: true, token: "tok-1" });
    const c: Call = { url, method: init?.method ?? "GET", headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])), body: init?.body };
    calls.push(c);
    const r = answer(c);
    return Response.json(r.json, { status: r.status ?? 200 });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

const png = (name = "shot.png", size = 8) => new File([new Uint8Array(size).fill(1)], name, { type: "image/png" });

describe("pasting and dropping images", () => {
  test("uploads the raw bytes to the notes route with the token and the project", async () => {
    answer = () => ({ status: 201, json: { sha: "a".repeat(64), ext: "png", url: "/api/notes/assets/x?project=p" } });
    const file = png();
    const out = await uploadNoteImage(file, "proj-key");
    expect(out.url).toBe("/api/notes/assets/x?project=p");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/api/notes/assets?project=proj-key");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers["x-cm-token"]).toBe("tok-1");
    expect(calls[0]!.headers["content-type"]).toBe("image/png");
    expect(calls[0]!.body).toBe(file);
  });

  test("a 12 MB picture is made to fit the note limit; an 8 MB one goes as it is", async () => {
    answer = () => ({ status: 201, json: { url: "/u" } });
    const MIB = 1024 * 1024;
    const g = globalThis as unknown as { createImageBitmap: unknown; document: unknown };
    const before = { createImageBitmap: g.createImageBitmap, document: g.document };
    g.createImageBitmap = async () => ({ width: 4000, height: 3000, close() {} });
    g.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }), toBlob: (done: (b: Blob) => void, type: string) => done(new Blob([new Uint8Array(6 * MIB)], { type })) }) };
    try {
      await uploadNoteImage(png("big.png", 12 * MIB));
      const small = png("fits.png", 8 * MIB);
      await uploadNoteImage(small);
      expect((calls[0]!.body as File).size).toBeLessThanOrEqual(NOTE_IMAGE_MAX_BYTES);
      expect(calls[0]!.headers["content-type"]).toBe("image/webp");
      expect(calls[1]!.body).toBe(small);
    } finally {
      Object.assign(g, before);
    }
  });

  test("a refused upload says why", async () => {
    answer = () => ({ status: 400, json: { error: "not an image" } });
    await expect(uploadNoteImage(png())).rejects.toThrow("not an image");
  });

  test("pasted pictures are picked out, uploaded in order and inserted by URL", async () => {
    const files = [png("a.png"), new File(["x"], "n.txt", { type: "text/plain" }), png("b.png")];
    const pics = imageFiles(files);
    expect(pics.map((f) => f.name)).toEqual(["a.png", "b.png"]);
    const inserted: [string, string][] = [];
    const sent: string[] = [];
    const n = await addImages(pics, async (f) => { sent.push(f.name); return { url: `/u/${f.name}` }; }, (url, alt) => inserted.push([url, alt]), () => { throw new Error("no problem expected"); });
    expect([n, sent, inserted]).toEqual([2, ["a.png", "b.png"], [["/u/a.png", "a"], ["/u/b.png", "b"]]]);
  });

  test("an empty, oversized or failing picture is reported and the others still go in", async () => {
    expect(imageProblem({ name: "e.png", size: 0 })).toContain("empty");
    expect(imageProblem({ name: "big.png", size: NOTE_IMAGE_MAX_BYTES + 1 })).toBeNull();
    expect(imageProblem({ name: "huge.png", size: 60 * 1024 * 1024 })).toContain("50 MB");
    const problems: string[] = [];
    const inserted: string[] = [];
    const n = await addImages([png("ok.png"), png("bad.png"), png("empty.png", 0)], async (f) => { if (f.name === "bad.png") throw new Error("disk full"); return { url: f.name }; }, (u) => inserted.push(u), (m) => problems.push(m));
    expect([n, inserted]).toEqual([1, ["ok.png"]]);
    expect(problems).toHaveLength(2);
    expect(problems.join(" ")).toContain("disk full");
  });
});

describe("notes API calls", () => {
  test("a save sends the etag it read as If-Match, and a 409 is a conflict", async () => {
    answer = () => ({ status: 409, json: { error: "the note changed" } });
    const err = await saveNote("note1234", { body: "x" }, "etag-1").catch((e: unknown) => e);
    expect(calls[0]!.method).toBe("PUT");
    expect(calls[0]!.url).toBe("/api/notes/note1234");
    expect(calls[0]!.headers["if-match"]).toBe("etag-1");
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ body: "x" });
    expect(err).toBeInstanceOf(FilesError);
    expect(isConflict(err)).toBe(true);
    expect(isConflict(new Error("409"))).toBe(false);
  });

  test("the list asks for one kind of note, and for every kind when none is given", async () => {
    answer = () => ({ json: { items: [], total: 0, search: null } });
    await listNotes({ kind: "voice", tag: "work" });
    await listNotes({});
    expect(calls.map((c) => c.url)).toEqual(["/api/notes?tag=work&kind=voice", "/api/notes"]);
  });

  test("spoken words are posted to the note's voice route with the token", async () => {
    answer = () => ({ json: { ok: true } });
    expect(await addSpoken("note/1234", "buy milk")).toEqual({ ok: true });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("/api/notes/note%2F1234/voice");
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ text: "buy milk" });
    expect(calls[0]!.headers["x-cm-token"]).toBe("tok-1");
  });

  test("Make task posts the checklist key and the project folder", async () => {
    answer = () => ({ status: 200, json: { task: { id: 52 } } });
    const r = await itemToTask("note1234", "call-bank", "root-1");
    expect(r.task.id).toBe(52);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("/api/notes/note1234/items/call-bank/task");
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ cwd: "root-1" });
    expect(calls[0]!.headers["x-cm-token"]).toBe("tok-1");
  });

  test("Save decision to brain posts to the decision's route", async () => {
    answer = () => ({ json: { added: true, text: "use sqlite" } });
    await decisionToBrain("note1234", "use-sqlite");
    expect(calls[0]!.url).toBe("/api/notes/note1234/decisions/use-sqlite/brain");
  });
});
