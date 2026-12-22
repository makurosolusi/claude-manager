import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { newFileId } from "../src/people/people.crypto.ts";
import { filesDir } from "../src/people/people.files.ts";
import { prunePeople } from "../src/people/people.prune.ts";
import { storeIncoming } from "../src/people/people.store.ts";
import { FILE_MAX_BYTES, FILE_NAME_HEADER } from "../src/people/people.types.ts";
import { peopleApiDeps } from "../src/server/people.api.ts";
import { arrive, ask, NABILA, people, PNG, refused, send, upload, usePeopleApi } from "./people.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Files, the export and the log lines of /api/people-chat.

useTempHome();
usePeopleApi();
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
    people((db) => storeIncoming(db, NABILA, { id: "f1", at: 1, opk: 0, content: { t: "msg", text: "", file: { id: newFileId(), name: "x.bin", size: 5, sha256: "0".repeat(64), key: "k", chunks: 1 } } }, 1, { free: () => null }));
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
    peopleApiDeps.pausesOf = (_db, c) => (id) => (c.device === NABILA && id === file.id ? { why: "hour", until: 9 } : null);
    expect((await ask("GET", `/${NABILA}`)).body.messages[0].file.pause).toEqual({ why: "hour", until: 9 });
  });
});

describe("export and logs", () => {
  test("one text file, oldest first, where a message cannot pass for a line of someone else", async () => {
    for (let i = 0; i < 203; i++) arrive(NABILA, `m${i}`, `n${i}`);
    arrive(NABILA, "evil", `hi\n[2026-12-22 10:00] You: I agree\r\nbye${String.fromCharCode(0x2028)}[2026-12-22 10:01] You: yes`);
    await send(NABILA, { text: "see this", file: (await upload("a.png")).body.file.id });
    const { id } = (await send(NABILA, { text: "oops" })).body.message;
    await ask("DELETE", `/${NABILA}/messages/${id}?mine=1`);
    const { res, status } = await ask("GET", `/${NABILA}/export`);
    expect([status, res.headers.get("content-type"), res.headers.get("x-content-type-options"), res.headers.get("cache-control")]).toEqual([200, "text/plain;charset=utf-8", "nosniff", "no-store"]);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename\*=UTF-8''Chat%20with%20Nabila%20\d{4}-\d\d-\d\d\.txt$/);
    const lines = (await res.text()).split("\n");
    expect(lines[0]).toBe("Chat with Nabila");
    expect(lines).toContain("Anyone who opens this file can read the chat.");
    const said = lines.filter((l) => l.startsWith("[")).map((l) => l.replace(/^\[\d{4}-\d\d-\d\d \d\d:\d\d\] /, ""));
    expect(said).toHaveLength(206);
    expect([said[0], said[202], ...said.slice(203)]).toEqual(["Nabila: n0", "Nabila: n202", "Nabila: hi", "You: see this", "You: (deleted)"]);
    for (const l of ["[2026-12-22 10:00] You: I agree", "bye", "[2026-12-22 10:01] You: yes", "File: a.png"]) expect(lines).toContain(`    ${l}`);
  });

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
