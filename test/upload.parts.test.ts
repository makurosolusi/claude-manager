import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UPLOAD_PART_BYTES } from "../src/server/upload.parts.ts";
import { workspaceModule } from "../src/server/workspace.api.ts";
import { MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES, stagedImageIds, stagingDir } from "../src/server/workspace.upload.ts";
import { BASE, makeProject, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

const png = (length: number) => {
  const bytes = new Uint8Array(length).map((_, i) => i % 251);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
};
const PICTURE = png(130 * 1024);

type Answer = { id?: string; path?: string; name?: string; bytes?: number; received?: number; error?: string };

async function send(query: string, body: Uint8Array | ReadableStream, db: never = undefined as never) {
  const req = new Request(`${BASE}/api/workspace/upload${query}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/octet-stream" }, body: body as BodyInit });
  const res = await workspaceModule.write(req, db, "/api/workspace/upload", RW, 5761);
  return { status: res.status, body: (await res.json()) as Answer };
}

const query = (id: string, offset: number | string, size: number | string, extra = "chat=1&name=cat.png") => `?${extra}&upload=${id}&offset=${offset}&size=${size}`;
/** The part of `file` that starts at `offset`. */
const part = (id: string, file: Uint8Array, offset: number, extra?: string, db?: never) =>
  send(query(id, offset, file.length, extra), file.slice(offset, offset + UPLOAD_PART_BYTES), db);

async function sendAll(id: string, file: Uint8Array, from = 0, extra?: string, db?: never) {
  const answers = [];
  for (let at = from; at < file.length; at += UPLOAD_PART_BYTES) answers.push(await part(id, file, at, extra, db));
  return answers;
}

const staged = () => (existsSync(stagingDir()) ? readdirSync(stagingDir()).sort() : []);
const partFile = (id: string) => join(stagingDir(), `${id}.part`);
const stagedBytes = (id: string) => new Uint8Array(readFileSync(join(stagingDir(), id)));

describe("POST /api/workspace/upload in parts", () => {
  test("a picture in 3 parts is staged whole and the .part file goes", async () => {
    const id = crypto.randomUUID();
    const [first, second, last] = await sendAll(id, PICTURE);
    expect([first!.status, second!.status, last!.status]).toEqual([200, 200, 201]);
    expect(first!.body).toEqual({ received: UPLOAD_PART_BYTES });
    expect(second!.body).toEqual({ received: 2 * UPLOAD_PART_BYTES });
    expect(stagedBytes(last!.body.id!)).toEqual(PICTURE);
    expect(staged()).toEqual([last!.body.id!, `${last!.body.id}.name`].sort());
  });

  test("a .part file is private and can never be sent as a picture", async () => {
    const id = crypto.randomUUID();
    await part(id, PICTURE, 0);
    expect(statSync(partFile(id)).mode & 0o777).toBe(0o600);
    expect(() => stagedImageIds([`${id}.part`])).toThrow("ids must be UUIDs");
    expect(() => stagedImageIds([id])).toThrow("unknown upload");
  });

  test("a repeated or skipped part gets 409 with what the server has, and going on from there finishes", async () => {
    const id = crypto.randomUUID();
    await part(id, PICTURE, 0);
    for (const offset of [0, 2 * UPLOAD_PART_BYTES]) {
      const refused = await part(id, PICTURE, offset);
      expect(refused.status).toBe(409);
      expect(refused.body.received).toBe(UPLOAD_PART_BYTES);
    }
    expect(statSync(partFile(id)).size).toBe(UPLOAD_PART_BYTES);
    const rest = await sendAll(id, PICTURE, UPLOAD_PART_BYTES);
    expect(stagedBytes(rest.at(-1)!.body.id!)).toEqual(PICTURE);
  });

  test("the last part sent twice answers the same and makes one picture", async () => {
    const id = crypto.randomUUID();
    const last = (await sendAll(id, PICTURE)).at(-1)!;
    expect(await part(id, PICTURE, 2 * UPLOAD_PART_BYTES)).toEqual(last);
    expect(staged()).toHaveLength(2); // the picture and its name
  });

  test("the last part of a project file sent twice, also at once, makes no second file", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const extra = `root=${encodeURIComponent(cwd)}&name=big.bin`;
    const id = crypto.randomUUID();
    const file = png(100 * 1024);
    await part(id, file, 0, extra, db as never);
    const [a, b] = await Promise.all([1, 2].map(() => part(id, file, UPLOAD_PART_BYTES, extra, db as never)));
    expect(a!.status).toBe(201);
    expect(a).toEqual(b!);
    expect(await part(id, file, UPLOAD_PART_BYTES, extra, db as never)).toEqual(a!);
    expect(a!.body).toMatchObject({ path: "uploads/big.bin", name: "big.bin", bytes: file.length, tracked: false });
    expect(readdirSync(join(cwd, "uploads"))).toEqual(["big.bin"]);
  });

  test("a .part left by an earlier dashboard is continued", async () => {
    const id = crypto.randomUUID();
    mkdirSync(stagingDir(), { recursive: true });
    writeFileSync(partFile(id), PICTURE.slice(0, 2 * UPLOAD_PART_BYTES));
    expect((await part(id, PICTURE, 0)).body.received).toBe(2 * UPLOAD_PART_BYTES);
    const done = await part(id, PICTURE, 2 * UPLOAD_PART_BYTES);
    expect(stagedBytes(done.body.id!)).toEqual(PICTURE);
  });

  test("a whole .part that was never finished is finished by an empty part at its end", async () => {
    const id = crypto.randomUUID();
    mkdirSync(stagingDir(), { recursive: true });
    writeFileSync(partFile(id), PICTURE);
    const done = await part(id, PICTURE, PICTURE.length);
    expect(done.status).toBe(201);
    expect(stagedBytes(done.body.id!)).toEqual(PICTURE);
  });

  test("an offset with no .part gets 409 received 0", async () => {
    const refused = await part(crypto.randomUUID(), PICTURE, UPLOAD_PART_BYTES);
    expect(refused.status).toBe(409);
    expect(refused.body.received).toBe(0);
    expect(staged()).toEqual([]);
  });

  test("size 0 and a size over the limit get today's sentences and store nothing", async () => {
    const one = new Uint8Array([1]);
    const chat = (size: number, body: Uint8Array) => send(query(crypto.randomUUID(), 0, size), body);
    const project = (size: number, body: Uint8Array) => send(query(crypto.randomUUID(), 0, size, "root=x&name=a"), body);
    expect(await chat(0, new Uint8Array())).toEqual({ status: 400, body: { error: "image: empty body" } });
    expect(await project(0, new Uint8Array())).toEqual({ status: 400, body: { error: "upload: empty body" } });
    expect(await chat(MAX_IMAGE_BYTES + 1, one)).toEqual({ status: 413, body: { error: "cat.png is 3.8 MB; chat images can be at most 3.75 MB (the model's limit)." } });
    expect(await project(MAX_UPLOAD_BYTES + 1, one)).toEqual({ status: 413, body: { error: `body exceeds ${MAX_UPLOAD_BYTES} bytes` } });
    expect(staged()).toEqual([]);
  });

  test("not an image, or an unknown project, is refused at the end and leaves nothing", async () => {
    const text = new TextEncoder().encode("not a picture");
    const id = crypto.randomUUID();
    expect(await part(id, text, 0)).toEqual({ status: 400, body: { error: "image: use png, jpeg, gif or webp" } });
    expect((await part(id, text, 0)).status).toBe(400); // a failure is not remembered as an answer
    const { db } = makeProject(ctx.home);
    expect((await part(crypto.randomUUID(), text, 0, "root=nope&name=a", db as never)).status).toBe(404);
    expect(staged()).toEqual([]);
  });

  test("two parts of one upload at the same moment never mix", async () => {
    const id = crypto.randomUUID();
    const both = await Promise.all([part(id, PICTURE, 0), part(id, PICTURE, 0)]);
    expect(both.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(new Uint8Array(readFileSync(partFile(id)))).toEqual(PICTURE.slice(0, UPLOAD_PART_BYTES));
  });

  test("a part cut off on the way counts for nothing", async () => {
    const id = crypto.randomUUID();
    await part(id, PICTURE, 0);
    const cut = new ReadableStream({
      start(c) {
        c.enqueue(PICTURE.slice(UPLOAD_PART_BYTES, UPLOAD_PART_BYTES + 100));
      },
      pull(c) {
        c.error(new Error("connection lost"));
      },
    });
    await expect(send(query(id, UPLOAD_PART_BYTES, PICTURE.length), cut)).rejects.toThrow("connection lost");
    expect(statSync(partFile(id)).size).toBe(UPLOAD_PART_BYTES);
  });

  test("a bad id, offset or size, and bytes past size, get 400 and make no file", async () => {
    const id = crypto.randomUUID();
    const bad = [
      query("x", 0, 10),
      query("../x", 0, 10),
      query(encodeURIComponent(`../${id}`), 0, 10),
      query(id, -1, 10),
      query(id, 1.5, 10),
      query(id, "", 10),
      query(id, 0, -10),
      query(id, 0, 10.5),
      query(id, 0, "1e3"),
      query(id, 0, 3), // the body below is 4 bytes
      `?chat=1&upload=${id}&size=10`,
    ];
    for (const q of bad) expect([q, (await send(q, new Uint8Array(4))).status]).toEqual([q, 400]);
    expect(staged()).toEqual([]);
  });

  test("a part over the part size is refused", async () => {
    const res = await send(query(crypto.randomUUID(), 0, PICTURE.length), PICTURE);
    expect(res.status).toBe(413);
    expect(staged()).toEqual([]);
  });

  test("without `upload` a picture still goes in one request", async () => {
    const res = await send("?chat=1", PICTURE);
    expect(res.status).toBe(201);
    expect(stagedBytes(res.body.id!)).toEqual(PICTURE);
  });

  test("a project file at the 50 MB limit arrives whole", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const file = png(MAX_UPLOAD_BYTES);
    const answers = await sendAll(crypto.randomUUID(), file, 0, `root=${encodeURIComponent(cwd)}&dir=&name=big.bin`, db as never);
    expect(answers).toHaveLength(MAX_UPLOAD_BYTES / UPLOAD_PART_BYTES);
    expect(answers.at(-1)!.body).toMatchObject({ path: "big.bin", bytes: MAX_UPLOAD_BYTES });
    expect(Buffer.from(file).equals(readFileSync(join(cwd, "big.bin")))).toBe(true);
    expect(staged()).toEqual([]);
  }, 60_000);
});
