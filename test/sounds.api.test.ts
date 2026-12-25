import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { resetFsSafe } from "../src/host/fs.safe.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { makeSoundsModule } from "../src/server/sounds.api.ts";
import { runSounds } from "../src/commands/sounds.command.ts";
import { BASE, get, RO, TOKEN, write } from "./claude.fixture.ts";
import { soundsFixture } from "./sounds.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const db = new Database(":memory:");
const setup = () => {
  const f = soundsFixture(ctx);
  return { f, mod: makeSoundsModule({ systemDir: f.systemDir, play: f.play }) };
};
const config = () => JSON.parse(readFileSync(join(ctx.app, "config.json"), "utf8")) as Record<string, unknown>;

function multipart(name: string, bytes: Uint8Array | string, field = "file") {
  const form = new FormData();
  form.set(field, new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], name));
  return form;
}
const uploadReq = (form: FormData) => {
  const req = new Request(`${BASE}/api/sounds/upload`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN }, body: form });
  return req;
};

test("it is registered, and GET shows events, volume, available sounds and legacy hooks", async () => {
  expect(API_MODULES.some((m) => m.matches("/api/sounds") && m.isWrite("PUT", "/api/sounds"))).toBe(true);
  const { mod } = setup();
  const body = await (await get(mod, db, "/api/sounds")).json();
  expect(body).toEqual({
    events: { confirm: MANAGERS_DEFAULTS.soundConfirm, request: MANAGERS_DEFAULTS.soundRequest, message: MANAGERS_DEFAULTS.soundMessage, chat: MANAGERS_DEFAULTS.soundChat, report: MANAGERS_DEFAULTS.soundReport, turn_end: null, all_done: null, browser_open: MANAGERS_DEFAULTS.soundBrowserOpen }, volume: 0.7,
    available: [...["chat", "message", "needs-you"].map((n) => ({ id: `app:${n}`, label: expect.any(String), kind: "app" })), { id: "system:Basso", label: "Basso", kind: "system" }, { id: "system:Glass", label: "Glass", kind: "system" }], legacy: [],
  });
});

test("PUT sets an event and the volume, and answers with the new view", async () => {
  const { mod } = setup();
  const set = await write(mod, db, "PUT", "/api/sounds", { event: "confirm", sound: "system:Basso" });
  expect(set.status).toBe(200);
  expect((await set.json()).events.confirm).toBe("system:Basso");
  expect(config().soundConfirm).toBe("system:Basso");
  const vol = await write(mod, db, "PUT", "/api/sounds", { volume: 0.25 });
  expect((await vol.json()).volume).toBe(0.25);
  const off = await write(mod, db, "PUT", "/api/sounds", { event: "confirm", sound: null });
  expect((await off.json()).events.confirm).toBeNull();
  // Off is written as null when the default is a sound (so it wins over the default); the key goes when off is the default.
  expect(config().soundConfirm).toBe(MANAGERS_DEFAULTS.soundConfirm === null ? undefined : null);
});

test("PUT refuses a bad event, a bad or unknown sound id, a bad volume and a non-object body", async () => {
  const { mod } = setup();
  const status = async (body: unknown) => (await write(mod, db, "PUT", "/api/sounds", body)).status;
  expect(await status({ event: "nope", sound: null })).toBe(400);
  expect(await status({ event: "confirm", sound: 5 })).toBe(400);
  expect(await status({ event: "confirm", sound: "../../etc/passwd" })).toBe(404); // not an available sound
  expect(await status({ event: "confirm", sound: "system:Missing" })).toBe(404);
  expect(await status({ volume: 1.5 })).toBe(400);
  expect(await status({ volume: "loud" })).toBe(400);
  expect(await status([1])).toBe(400);
  expect(existsSync(join(ctx.app, "config.json"))).toBe(false); // nothing was written
});

test("a sound whose file cannot be read right now answers 503, not missing", async () => {
  const { mod } = setup();
  resetFsSafe({ source: `process.on("message", (m) => process.send({ id: m.id, ok: false, code: "ETIMEDOUT" }))` });
  try {
    expect((await get(mod, db, "/api/sounds/file?id=system:Glass")).status).toBe(503);
  } finally {
    resetFsSafe();
  }
  expect((await get(mod, db, "/api/sounds/file?id=system:Glass")).status).toBe(200);
});

test("test plays through the player seam: an event's sound, or any sound id; off is refused", async () => {
  const { f, mod } = setup();
  expect((await write(mod, db, "POST", "/api/sounds/test", { event: "all_done" })).status).toBe(409);
  await write(mod, db, "PUT", "/api/sounds", { event: "all_done", sound: "system:Basso" });
  const res = await write(mod, db, "POST", "/api/sounds/test", { event: "all_done" });
  expect(await res.json()).toEqual({ id: "system:Basso" });
  await write(mod, db, "POST", "/api/sounds/test", { sound: "system:Glass" });
  expect(f.played.map((p) => p.file.split("/").pop())).toEqual(["Basso.aiff", "Glass.aiff"]);
  expect((await write(mod, db, "POST", "/api/sounds/test", { sound: "system:Missing" })).status).toBe(404);
  expect((await write(mod, db, "POST", "/api/sounds/test", { event: "bogus" })).status).toBe(400);
  expect((await write(mod, db, "POST", "/api/sounds/test", {})).status).toBe(400);
});

test("upload takes a multipart file, returns its id, then it can be chosen; oversize and bad types are refused", async () => {
  const { mod } = setup();
  const url = new URL(`${BASE}/api/sounds/upload`);
  const send = (form: FormData) => mod.write(uploadReq(form), db, url.pathname, { readOnly: false, token: TOKEN }, 5761);
  const ok = await send(multipart("ding.mp3", "mp3-bytes"));
  expect(ok.status).toBe(201);
  expect(await ok.json()).toEqual({ id: "custom:ding.mp3" });
  expect(readFileSync(join(ctx.app, "sounds", "ding.mp3"), "utf8")).toBe("mp3-bytes");
  expect((await write(mod, db, "PUT", "/api/sounds", { event: "turn_end", sound: "custom:ding.mp3" })).status).toBe(200);
  expect((await send(multipart("big.mp3", new Uint8Array(5 * 1024 * 1024 + 1)))).status).toBe(400);
  expect((await send(multipart("huge.mp3", new Uint8Array(5 * 1024 * 1024 + 200 * 1024)))).status).toBe(413);
  expect((await send(multipart("notes.txt", "x"))).status).toBe(400);
  expect((await send(multipart("ding.mp3", "x", "other"))).status).toBe(400);
});

test("adopt moves the owner's hooks over the API, and a read-only dashboard refuses every write", async () => {
  const { mod } = setup();
  mkdirSync(ctx.claude, { recursive: true });
  const file = join(ctx.home, "end.mp3");
  writeFileSync(file, "end");
  writeFileSync(join(ctx.claude, "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `afplay ${file}` }] }] } }));
  expect((await (await get(mod, db, "/api/sounds")).json()).legacy).toEqual([{ event: "Stop", file, index: 0 }]);
  const ro = await write(mod, db, "POST", "/api/sounds/adopt", {}, { session: RO });
  expect(ro.status).toBe(403);
  const res = await write(mod, db, "POST", "/api/sounds/adopt", {});
  expect((await res.json()).adopted).toMatchObject([{ event: "Stop", id: "custom:end.mp3" }]);
  expect((await write(mod, db, "PUT", "/api/sounds", { volume: 0.1 }, { session: RO })).status).toBe(403);
  expect((await write(mod, db, "PUT", "/api/sounds", { volume: 0.1 }, { headers: { origin: "http://evil.test" } })).status).toBe(403);
});

test("CLI: set, list, volume, test and add, with a fake player", async () => {
  const f = soundsFixture(ctx);
  const lines: string[] = [];
  const run = (...args: string[]) => runSounds(args, { systemDir: f.systemDir, play: f.play, out: (t) => void lines.push(t) });
  expect(await run("set", "turn_end", "system:Glass")).toBe(0);
  expect(await run("volume", "0.3")).toBe(0);
  expect(await run()).toBe(0);
  expect(lines.at(-1)).toContain("turn_end  system:Glass");
  expect(lines.at(-1)).toContain(`confirm   ${MANAGERS_DEFAULTS.soundConfirm ?? "off"}`);
  expect(lines.at(-1)).toContain("volume    0.3");
  expect(await run("test", "turn_end")).toBe(0);
  expect(await run("test", "system:Basso")).toBe(0);
  expect(f.played).toEqual([{ file: join(f.systemDir, "Glass.aiff"), volume: 0.3 }, { file: join(f.systemDir, "Basso.aiff"), volume: 0.3 }]);
  const src = join(ctx.home, "bell.wav");
  writeFileSync(src, "wav");
  await run("add", src);
  expect(lines.at(-1)).toBe("custom:bell.wav");
  await run("list");
  expect(lines.at(-1)).toContain("custom:bell.wav");
  await run("set", "turn_end", "off");
  expect(config().soundTurnEnd).toBeUndefined();
  await expect(run("set", "bogus", "off")).rejects.toThrow(/expected <confirm\|request\|message\|chat\|report\|turn_end\|all_done\|browser_open>/);
  await run("set", "chat", "app:needs-you");
  await run("test", "chat");
  expect(lines.at(-1)).toBe("played app:needs-you");
  await expect(run("set", "confirm", "system:Missing")).rejects.toThrow(/unknown sound/);
  await expect(run("volume", "9")).rejects.toThrow(/0 to 1/);
  await run("set", "confirm", "off");
  await expect(run("test", "confirm")).rejects.toThrow(/no sound \(off\)/);
  await expect(run("frobnicate")).rejects.toThrow(/unknown sounds subcommand/);
});
