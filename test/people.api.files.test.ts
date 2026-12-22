import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newFileId } from "../src/people/people.crypto.ts";
import { peopleDir } from "../src/people/people.db.ts";
import { filesDir, openFile } from "../src/people/people.files.ts";
import { noteSent } from "../src/people/people.out.ts";
import { prunePeople } from "../src/people/people.prune.ts";
import { CHUNKS_PER_HOUR } from "../src/people/people.send.ts";
import { storeIncoming } from "../src/people/people.store.ts";
import { CHUNK_BYTES, FILE_MAX_BYTES, FILE_NAME_HEADER } from "../src/people/people.types.ts";
import { peopleApiDeps } from "../src/server/people.api.ts";
import { ask,NABILA, people, PNG, refused, send, upload, usePeopleApi } from "./people.api.fixture.ts";
import { chatting, messages, read, relay, seen as online, talk, useRelay } from "./people.flow.helpers.ts";
import { useTempHome } from "./test.home.ts";

// Files and the log lines of /api/people-chat.

useTempHome();
usePeopleApi();
useRelay();
const NO_FILE = "0".repeat(32);

describe("files", () => {
  test("a picture: uploaded, sent, and downloaded with headers that never let it run", async () => {
    const up = await upload(`../../Foto Bila's (1)${String.fromCharCode(0x202e)}.png`); // a mark that turns the text around
    expect(up.status).toBe(200);
    expect(up.body.file).toMatchObject({ name: "Foto Bila's (1) .png", size: PNG.length, state: "staged", picture: true });
    expect(readdirSync(filesDir())).toEqual([up.body.file.id]);
    expect((await send(NABILA, { text: "", file: up.body.file.id })).body.message.file).toMatchObject({ id: up.body.file.id, state: "moving", pause: null });
    const { res, status } = await ask("GET", `/files/${up.body.file.id}`);
    expect(status).toBe(200);
    expect(Object.fromEntries(["content-type", "content-disposition", "x-content-type-options", "content-security-policy", "cache-control"].map((k) => [k, res.headers.get(k)]))).toEqual({
      "content-type": "image/png", "content-disposition": "attachment; filename*=UTF-8''Foto%20Bila%27s%20%281%29%20.png", "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'", "cache-control": "no-store",
    });
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  test("the bytes decide, not the name: a page, a drawing, a PDF and a renamed one are only downloads", async () => {
    for (const [name, text] of [["a.html", "<script>1</script>"], ["a.svg", "<svg onload='1'/>"], ["a.pdf", "%PDF-1.7"], ["a.png", "<html>"]] as const) {
      const { file } = (await upload(name, new TextEncoder().encode(text), { "content-type": "image/png" })).body;
      const { res } = await ask("GET", `/files/${file.id}`);
      expect([name, file.picture, res.headers.get("content-type"), res.headers.get("content-disposition")]).toEqual([name, false, "application/octet-stream", `attachment; filename*=UTF-8''${name}`]);
    }
  });

  test("a file still on its way, one that is not here and a path are all no-file", async () => {
    people((db) => storeIncoming(db, NABILA, { id: "f1", opk: 0, content: { t: "msg", at: 1, n: 1, text: "", file: { id: newFileId(), name: "x.bin", size: 5, sha256: "0".repeat(64), key: "k", chunks: 1 } } }, 1, { free: () => null }));
    const moving = (await ask("GET", `/${NABILA}`)).body.messages[0].file;
    expect(moving.state).toBe("moving");
    for (const id of [moving.id, NO_FILE, "..%2F..%2Fchat.db", "chat.db"]) expect([id, ...refused(await ask("GET", `/files/${id}`))]).toEqual([id, 404, "no-file"]);
  });

  test("too big (declared or only when streamed), empty, no room, a broken name", async () => {
    const big = await upload("a.zip", new Uint8Array(FILE_MAX_BYTES + 1), { "content-length": String(FILE_MAX_BYTES + 1) }); // a browser declares it
    expect([...refused(big), big.body.error]).toEqual([413, "too-big", "This file is 11 MB. The limit is 10 MB."]);
    let sent = 0;
    const raw = new ReadableStream({ pull(c) { sent += 1024 ** 2; c.enqueue(new Uint8Array(1024 ** 2)); } });
    const endless = await ask("POST", "/files", { raw, headers: { [FILE_NAME_HEADER]: "a" } });
    expect([...refused(endless), endless.body.error]).toEqual([413, "too-big", "This file is too big. The limit is 10 MB."]);
    expect(sent).toBeLessThan(FILE_MAX_BYTES * 2);
    expect(refused(await upload("a", new Uint8Array(0)))).toEqual([400, "empty"]);
    expect(refused(await ask("POST", "/files", { raw: PNG, headers: { [FILE_NAME_HEADER]: "%E0%A4" } }))).toEqual([400, "bad-request"]);
    peopleApiDeps.free = () => 1024 ** 3 - 1;
    expect(refused(await upload("a"))).toEqual([409, "disk"]);
    expect(existsSync(filesDir()) ? readdirSync(filesDir()) : []).toEqual([]);
    peopleApiDeps.free = () => 1024 ** 3;
    expect((await upload("ok", new Uint8Array(FILE_MAX_BYTES).fill(1))).body.file.size).toBe(FILE_MAX_BYTES);
  });

  test("an upload that is never sent is removed after a day", async () => {
    const { file } = (await upload("a.png")).body;
    people((db) => prunePeople(db, Date.now() + 86_400_000));
    expect(readdirSync(filesDir())).toEqual([]);
    expect(refused(await send(NABILA, { text: "", file: file.id }))).toEqual([404, "no-file"]);
  });

  test("a moving file says why it stands still, as the sender knows it", async () => {
    const { file } = (await upload("a.png")).body;
    await send(NABILA, { text: "", file: file.id });
    const start = Date.now() - 1000;
    people((db) => noteSent(db, Array(CHUNKS_PER_HOUR).fill("chunk"), start));
    expect((await ask("GET", `/${NABILA}`)).body.messages[0].file.pause).toEqual({ why: "hour", until: start + 3_600_000 });
  });

  test("a file nobody confirmed for hours is \"not sent\"; trying again through the route brings it over whole", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    process.env.CLAUDE_MANAGER_HOME = a.dir; // this dashboard is alpha's
    const bytes = Uint8Array.from({ length: CHUNK_BYTES * 2 + 5 }, (_, i) => (i * 7 + (i >> 8)) & 255);
    const { file } = (await upload("plan.zip", bytes)).body;
    const { id } = (await send(b.id, { text: "the plan", file: file.id })).body.message;
    const shown = async () => (await ask("GET", `/${b.id}`)).body.messages[0];
    await a.people.round();
    await read(b); // the message arrives, no chunk ever does, and nothing b answers comes back
    const lose = () => void r.server.db.query("DELETE FROM peer_msg").run();
    for (let hours = 1; hours <= 12 && (await shown()).state !== "failed"; hours++) {
      lose();
      a.skew = hours * 3_660_000;
      online(a, b);
      await a.people.round();
    }
    lose();
    expect(await shown()).toMatchObject({ id, state: "failed", file: { state: "moving" } });
    expect((await send(b.id, { retry: id })).body.message).toMatchObject({ id, state: "waiting" });
    b.skew = a.skew;
    await talk(a, b);
    expect(await shown()).toMatchObject({ id, state: "delivered", file: { state: "done", moved: bytes.length } });
    const theirs = messages(b, a);
    expect(theirs.map((m) => [m.text, m.file!.state])).toEqual([["the plan", "done"]]); // once, not twice
    expect(Bun.hash(openFile(b.chat, theirs[0]!.file!.id, b.dir).bytes)).toBe(Bun.hash(bytes));
  });
});

describe("a database moved aside because of its old layout", () => {
  const aside = (stamp: number) => {
    const at = [join(peopleDir(), `chat.db.old-${stamp}`), join(peopleDir(), `files.old-${stamp}`)];
    writeFileSync(at[0]!, "an old password");
    mkdirSync(at[1]!);
    writeFileSync(join(at[1]!, NO_FILE), "an old file");
    return at;
  };
  test("goes with the first chat that is deleted, not with one message, and nothing else does", async () => {
    const { id } = (await send(NABILA, { text: "a" })).body.message;
    const old = aside(Date.now());
    const other = join(peopleDir(), "chat.db.old-notes");
    writeFileSync(other, "not ours");
    await ask("DELETE", `/${NABILA}/messages/${id}?mine=1`);
    expect(old.map((p) => existsSync(p))).toEqual([true, true]);
    expect((await ask("DELETE", `/${NABILA}`)).status).toBe(200);
    expect([...old, other].map((p) => existsSync(p))).toEqual([false, false, true]);
    expect((await ask("GET", `/${NABILA}`)).status).toBe(200);
  });
  test("goes by itself after 7 days", async () => {
    await ask("GET", "");
    const now = Date.now(), day = 86_400_000;
    const [fresh, week] = [aside(now - 6 * day), aside(now - 7 * day)];
    people((db) => prunePeople(db, now));
    expect([...fresh, ...week].map((p) => existsSync(p))).toEqual([true, true, false, false]);
  });
});

describe("logs", () => {
  test("no text, name or key reaches a log, also when the database is broken", async () => {
    const logged: string[] = [];
    const spies = (["log", "error", "warn", "info"] as const).map((k) => spyOn(console, k).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" "))));
    await upload("private-name.png");
    await send(NABILA, { text: "private words" });
    people((db) => db.run("ALTER TABLE messages RENAME COLUMN re TO broken"));
    const r = await send(NABILA, { text: "private words" });
    for (const s of spies) s.mockRestore();
    expect([r.status, r.body.error]).toEqual([500, "The chat could not be opened or saved on this computer. Try again."]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toStartWith("people chat: POST /:device/send: ");
    expect(logged[0]).not.toMatch(/private|Nabila|N{16}/);
  });
});
