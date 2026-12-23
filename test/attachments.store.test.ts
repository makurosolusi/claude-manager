import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePage } from "../src/attachments/attachments.resolve.ts";
import { blobPath, listFor, putBlob, recordRows, removeBlob, rowsFor, thumbPath, thumbsDir } from "../src/attachments/attachments.store.ts";
import { MISSING } from "../src/attachments/attachments.types.ts";
import { sweepUploads, UPLOAD_TTL_MS, uploadsDir } from "../src/host/chat.attachments.ts";
import { keepEventImages, resendImages, stagedNamePath, storeSent, withImages } from "../src/host/chat.images.ts";
import { readPage } from "../src/managers/transcript.read.ts";
import { attachmentsModule } from "../src/server/attachments.api.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; // test-only: 1x1 PNG of the real capture
const PNG = Buffer.from(PNG_B64, "base64");
const SHA = new Bun.CryptoHasher("sha256").update(PNG).digest("hex");
const MGR = "4b0cf840-1111-4222-8333-444455556666"; // test-only manager / session id
const MSG = "fed1bb9f-7331-43e6-9a61-13bff93df5fd"; // test-only message uuid (the capture's)
const STAGED = "00000000-0000-4000-8000-000000000001"; // test-only upload id
const meta = { uuid: MSG, managerId: MGR, sessionId: MGR, by: "loopback" };

function stage(name?: string): void {
  mkdirSync(uploadsDir(), { recursive: true });
  writeFileSync(join(uploadsDir(), STAGED), PNG);
  if (name) writeFileSync(stagedNamePath(STAGED), name);
}

/** A transcript whose user line is the real capture's echo minus its image (as if the CLI kept text only). */
function transcript(withImage: boolean): string {
  const dir = join(home.claude, "projects", "-tmp-proj");
  mkdirSync(dir, { recursive: true });
  const content = [...(withImage ? [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } }] : []), { type: "text", text: "Name this image" }];
  const path = join(dir, `${MGR}.jsonl`);
  writeFileSync(path, `${JSON.stringify({ type: "user", uuid: MSG, timestamp: "2026-12-03T02:36:45.929Z", message: { role: "user", content } })}\n`);
  return path;
}

const get = (path: string, headers: Record<string, string> = {}) =>
  attachmentsModule.read(undefined as never, new URL(`http://127.0.0.1${path}`), new Request(`http://127.0.0.1${path}`, { headers })) as Promise<Response>;

describe("send → reload → image still there", () => {
  test("storeSent keeps the image under its sha with the upload's name; history and the API serve it", async () => {
    stage("screen shot.png");
    const sent = await storeSent([STAGED], meta);
    expect(sent.blocks[0]!.source.data).toBe(PNG_B64);
    expect(sent.refs).toEqual([{ key: SHA, mime: "image/png", size: PNG.byteLength, name: "screen shot.png" }]);
    const page = resolvePage(readPage(transcript(false), { showUserText: true }), MGR);
    expect(page.items[0]!.images).toEqual(sent.refs.map((r, idx) => ({ ...r, idx }))); // history names each by its index
    const res = await get(`/api/attachments/${SHA}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    expect(listFor(MGR).items).toMatchObject([{ key: SHA, uuid: MSG, kind: "user", by: "loopback", name: "screen shot.png" }]);
  });

  test("the sweep of old staged uploads never takes a sent image", async () => {
    stage();
    await storeSent([STAGED], meta);
    const old = (Date.now() - UPLOAD_TTL_MS - 60_000) / 1000;
    utimesSync(join(uploadsDir(), STAGED), old, old);
    expect(sweepUploads(() => {})).toBe(1);
    expect((await get(`/api/attachments/${SHA}`)).status).toBe(200);
  });

  test("an old message with only the transcript's base64 is served by its transcript key", async () => {
    const page = readPage(transcript(true), { showUserText: true });
    const key = page.items[0]!.images![0]!.key!;
    const res = await get(`/api/attachments/${key}`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await get(`/api/attachments/t.${MGR}.5.0`)).status).toBe(404); // not a line start
  });
});

describe("missing images", () => {
  test("a stored image whose file is gone shows a placeholder reason, and the API says why", async () => {
    stage();
    await storeSent([STAGED], meta);
    rmSync(blobPath(SHA));
    const page = resolvePage(readPage(transcript(false), { showUserText: true }), MGR);
    expect(page.items[0]!.images).toEqual([{ mime: "image/png", size: PNG.byteLength, missing: MISSING.removed, idx: 0 }]);
    const res = await get(`/api/attachments/${SHA}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: MISSING.removed });
  });

  test("the transcript's copy stands in when the stored file is gone", async () => {
    stage();
    await storeSent([STAGED], meta);
    rmSync(blobPath(SHA));
    const page = resolvePage(readPage(transcript(true), { showUserText: true }), MGR);
    expect(page.items[0]!.images![0]!.key).toBe(`t.${MGR}.0.0`);
  });

  test("bad keys and cross-site requests are refused", async () => {
    expect((await get("/api/attachments/..%2Fetc")).status).toBe(400);
    expect((await get(`/api/attachments/${SHA}`, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
});

describe("resend and tool images", () => {
  test("a resend carries the stored images under the new uuid", async () => {
    stage();
    await storeSent([STAGED], meta);
    expect(withImages([MSG, "other"])).toEqual([MSG]);
    const NEXT = "00000000-0000-4000-8000-0000000000ff"; // test-only
    const blocks = resendImages([MSG], { uuid: NEXT, managerId: MGR, sessionId: MGR }, () => {});
    expect(blocks).toMatchObject([{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 }, tag: { n: 1, earlier: 1 } }]);
    expect(rowsFor([NEXT]).get(NEXT)?.map((r) => r.sha)).toEqual([SHA]);
    const logs: string[] = [];
    rmSync(blobPath(SHA));
    expect(resendImages([MSG], { uuid: NEXT, managerId: MGR, sessionId: MGR }, (m) => logs.push(m))).toBeUndefined();
    expect(logs[0]).toContain("gone from the store");
  });

  test("a tool result's image is stored by its tool call id", async () => {
    keepEventImages(MGR, MGR, { type: "tool_result", toolUseId: "toolu_s", isError: false, preview: "", images: [{ key: SHA, mime: "image/png", size: PNG.byteLength, data: PNG_B64 }] });
    expect(rowsFor(["toolu_s"]).get("toolu_s")).toMatchObject([{ kind: "tool", by: "tool", sha: SHA }]);
    expect((await get(`/api/attachments/${SHA}`)).status).toBe(200);
  });
});

describe("the chat's image list", () => {
  test("a page boundary inside one message loses none of its images", async () => {
    const at = Date.now();
    const row = (uuid: string, idx: number, t: number) => ({ uuid, idx, manager_id: MGR, session_id: MGR, kind: "user" as const, sha: SHA, mime: "image/png", name: null, bytes: 70, by: "loopback", at: t });
    recordRows([row("m-new", 0, at), row("m-new", 1, at), row("m-new", 2, at), row("m-old", 0, at - 1)]); // test-only rows
    const seen: string[] = [];
    let next: string | null | undefined;
    do {
      const res = await get(`/api/attachments?manager=${MGR}&limit=2${next ? `&before=${encodeURIComponent(next)}` : ""}`);
      const page = (await res.json()) as { items: { uuid: string; idx?: number }[]; next: string | null };
      seen.push(...page.items.map((i) => i.uuid));
      next = page.next;
    } while (next);
    expect(seen).toEqual(["m-new", "m-new", "m-new", "m-old"]);
    expect(listFor(MGR, { limit: 2 }).next).toBe(`${at}:1:m-new`);
  });

  test("each list item carries its index in the message, which Delete names it by", async () => {
    const at = Date.now();
    const row = (uuid: string, idx: number) => ({ uuid, idx, manager_id: MGR, session_id: MGR, kind: "user" as const, sha: SHA, mime: "image/png", name: null, bytes: 70, by: "loopback", at }); // test-only
    recordRows([row("m-two", 0), row("m-two", 1)]);
    expect(listFor(MGR).items.map((i) => [i.uuid, i.idx])).toEqual([["m-two", 0], ["m-two", 1]]);
    const page = (await (await get(`/api/attachments?manager=${MGR}`)).json()) as { items: { idx: number }[] };
    expect(page.items.map((i) => i.idx)).toEqual([0, 1]);
  });

  test("removeBlob removes the image file and its thumbnail", () => {
    mkdirSync(thumbsDir(), { recursive: true });
    putBlob(SHA, PNG);
    writeFileSync(thumbPath(SHA), "thumb"); // test-only
    removeBlob(SHA);
    expect([existsSync(blobPath(SHA)), existsSync(thumbPath(SHA))]).toEqual([false, false]);
    removeBlob(SHA); // already gone: no error
  });

  test("a bad cursor or a bad % escape is a 400, not a 500", async () => {
    expect((await get(`/api/attachments?manager=${MGR}&before=nope`)).status).toBe(400);
    expect((await get("/api/attachments/%E0%A4%A")).status).toBe(400);
  });
});

