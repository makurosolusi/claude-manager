import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { CallbackAction, CallbackGrant, PhotoDeps, TelegramPhotos } from "../src/telegram/telegram.contracts.ts";
import { createPhotos, PHOTO_ASK_TTL_MS, PHOTOS_PER_HOUR } from "../src/telegram/telegram.photo.ts";
import { createRedactor } from "../src/telegram/telegram.redact.ts";
import type { OutItem, TelegramSettings } from "../src/telegram/telegram.types.ts";
import { fakeError, startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { removeTempDir } from "./test.home.ts";

// Screenshots to the owner against the fake Bot API: send and ask modes, the owner's buttons, limits and refusals.

const CHAT = 4242; // test-only
const SECRET = "hunter2-very-secret"; // test-only
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]); // test-only
const MANAGER = { id: "m-1", sessionId: "s-1", name: "Main" } as ManagerRecord; // test-only

let fake: FakeTelegram, root: string, shots: string, now: number, settings: TelegramSettings;
let pushed: OutItem[], issued: { action: CallbackAction; target: string }[], pushOk: boolean;
let photos: TelegramPhotos;

beforeEach(() => {
  fake = startFakeTelegram();
  root = realpathSync(mkdtempSync(join(tmpdir(), "cm-photo-")));
  shots = join(root, "shots");
  mkdirSync(shots);
  mkdirSync(join(root, "app"));
  now = Date.parse("2026-12-14T10:00:00Z");
  settings = { ...TELEGRAM_DEFAULTS, screenshots: "send", screenshotDirs: [shots] };
  pushed = [];
  issued = [];
  pushOk = true;
  photos = createPhotos(deps());
});
afterEach(async () => {
  await fake.stop();
  removeTempDir(root);
});

function deps(over: Partial<PhotoDeps> = {}): PhotoDeps {
  const api = createTgApi(fake.token, fake.url);
  return {
    settings: () => settings, owner: () => ({ userId: 7, chatId: CHAT, name: "Owner", username: null, pairedAt: 0 }), api: () => api,
    redact: createRedactor(() => [SECRET]), push: (i) => (pushed.push(i), pushOk),
    issue: (action, target) => (issued.push({ action, target }), `n${issued.length}`),
    managers: () => [MANAGER], nameOf: () => "Main", quiet: () => false, now: () => now, log: () => undefined,
    appDir: join(root, "app"), home: root, ...over,
  };
}

const shot = (name = "a.png", bytes: Uint8Array = PNG) => (writeFileSync(join(shots, name), bytes), join(shots, name));
const photo = (args: Record<string, unknown>) => (photos.handlers["telegram.photo"] as (a: unknown, c: unknown) => Promise<any>)({ managerId: "m-1", ...args }, {});
const grant = (action: CallbackAction): CallbackGrant => ({ nonce: "n", action, target: issued[0]!.target, chatId: CHAT, messageId: 1 });
async function refusal(p: Promise<unknown>): Promise<CliError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  return err as CliError;
}

describe("telegram.photo, send mode", () => {
  test("sends the file as a photo under its name, with the caption masked", async () => {
    const r = await photo({ path: shot(), caption: `build ${SECRET} green` });
    expect(r).toMatchObject({ status: "sent", as: "photo" });
    const call = fake.callsTo("sendPhoto")[0]!;
    expect([(call.params.photo as File).name, (call.params.photo as File).size, call.params.chat_id]).toEqual(["a.png", PNG.length, String(CHAT)]);
    expect(call.params.caption as string).not.toContain(SECRET);
    expect(pushed).toHaveLength(0);
  });

  test("over 10 MB goes as a document; a 400 on sendPhoto is retried once as a document", async () => {
    const big = shot("big.png");
    truncateSync(big, 11 * 1024 * 1024);
    expect(await photo({ path: big })).toMatchObject({ status: "sent", as: "document" });
    expect(fake.callsTo("sendPhoto")).toHaveLength(0);
    fake.script("sendPhoto", { code: 400, description: "Bad Request: PHOTO_INVALID_DIMENSIONS" });
    expect(await photo({ path: shot() })).toMatchObject({ status: "sent", as: "document" });
    expect([fake.callsTo("sendPhoto").length, fake.callsTo("sendDocument").length]).toEqual([1, 2]);
  });

  test("a Telegram failure is an error naming the file, not a silent success", async () => {
    fake.script("sendPhoto", fakeError.server());
    expect((await refusal(photo({ path: shot() }))).message).toMatch(/a\.png failed/);
  });

  test(`at most ${PHOTOS_PER_HOUR} an hour (429), counted again after the hour`, async () => {
    const path = shot();
    for (let i = 0; i < PHOTOS_PER_HOUR; i++) await photo({ path });
    expect((await refusal(photo({ path }))).exitCode).toBe(429);
    now += 3_600_000;
    expect(await photo({ path })).toMatchObject({ status: "sent" });
  });
});

describe("telegram.photo, refusals", () => {
  test("an unknown manager is 403; a manager named by its session id is accepted", async () => {
    expect((await refusal(photo({ managerId: "someone", path: shot() }))).exitCode).toBe(403);
    expect(await photo({ managerId: "s-1", path: shot() })).toMatchObject({ status: "sent" });
  });

  test("screenshots off, no token or nobody paired is 409; nothing is sent", async () => {
    settings.screenshots = "off";
    expect((await refusal(photo({ path: shot() }))).reason).toBe("conflict");
    settings.screenshots = "send";
    photos = createPhotos(deps({ api: () => null }));
    expect((await refusal(photo({ path: shot() }))).reason).toBe("conflict");
    photos = createPhotos(deps({ owner: () => null }));
    expect((await refusal(photo({ path: shot() }))).reason).toBe("conflict");
    expect(fake.calls).toHaveLength(0);
  });

  test("the default mode sends the picture itself with no buttons", async () => {
    settings = { ...TELEGRAM_DEFAULTS, screenshotDirs: [shots] };
    photos = createPhotos(deps());
    expect(await photo({ path: shot() })).toMatchObject({ status: "sent", as: "photo" });
    expect([fake.callsTo("sendPhoto").length, pushed.length, issued.length]).toEqual([1, 0, 0]);
  });

  test("a secret path is refused in send and in ask mode, nothing sent or asked", async () => {
    mkdirSync(join(shots, ".git"));
    writeFileSync(join(shots, ".git", "x.png"), PNG);
    for (const mode of ["send", "ask"] as const) {
      settings.screenshots = mode;
      expect((await refusal(photo({ path: join(shots, ".git", "x.png") }))).reason).toBe("invalid");
    }
    expect([fake.calls.length, pushed.length]).toEqual([0, 0]);
  });

  test("a file outside the folders is refused (400) before anything is sent", async () => {
    writeFileSync(join(root, "x.png"), PNG);
    expect((await refusal(photo({ path: join(root, "x.png") }))).reason).toBe("invalid");
    expect(fake.calls).toHaveLength(0);
  });

  test("with no owner folder a shot in the default folder is sent; opting out of the defaults refuses it", async () => {
    settings.screenshotDirs = [];
    mkdirSync(join(root, "app", "screenshots"));
    const path = join(root, "app", "screenshots", "d.png");
    writeFileSync(path, PNG);
    expect(await photo({ path })).toMatchObject({ status: "sent", as: "photo" });
    settings.screenshotDefaults = false;
    expect(await refusal(photo({ path }))).toHaveProperty("reason", "invalid");
    expect(fake.callsTo("sendPhoto")).toHaveLength(1);
  });

  test("a registered project folder is allowed with the defaults", async () => {
    settings.screenshotDirs = [];
    const proj = join(root, "proj");
    mkdirSync(proj);
    writeFileSync(join(proj, "p.png"), PNG);
    photos = createPhotos(deps({ projects: () => [proj] }));
    expect(await photo({ path: join(proj, "p.png") })).toMatchObject({ status: "sent" });
  });
});

describe("telegram.photo, ask mode", () => {
  beforeEach(() => void (settings.screenshots = "ask"));

  test("asks the owner with Send and Discard; Send reads the file again and sends it", async () => {
    const r = await photo({ path: shot(), caption: `see ${SECRET}` });
    expect(r).toEqual({ status: "asked", expiresAt: new Date(now + PHOTO_ASK_TTL_MS).toISOString() });
    expect(fake.calls).toHaveLength(0);
    expect(pushed[0]!.buttons!.flat().map((b) => b.text)).toEqual(["Send", "Discard"]);
    expect(issued.map((i) => i.action)).toEqual(["photo.send", "photo.discard"]);
    expect(pushed[0]!.text).toContain("a.png");
    expect(await photos.answer(grant("photo.send"), "telegram:7")).toBe("Sent.");
    const call = fake.callsTo("sendPhoto")[0]!;
    expect(call.params.caption as string).not.toContain(SECRET);
    expect(await photos.answer(grant("photo.send"), "telegram:7")).toMatch(/expired/); // single use
  });

  test("Discard sends nothing; an expired request sends nothing", async () => {
    await photo({ path: shot() });
    expect(await photos.answer(grant("photo.discard"), "telegram:7")).toMatch(/Discarded/);
    issued = [];
    await photo({ path: shot() });
    now += PHOTO_ASK_TTL_MS;
    expect(await photos.answer(grant("photo.send"), "telegram:7")).toMatch(/expired/);
    expect(fake.calls).toHaveLength(0);
  });

  test("a file replaced after the request is not sent", async () => {
    const path = shot();
    await photo({ path });
    renameSync(shot("other.png"), path);
    expect(await photos.answer(grant("photo.send"), "telegram:7")).toMatch(/changed/);
    expect(fake.calls).toHaveLength(0);
  });

  test("a file rewritten in place at the same size (same inode, new mtime) is not sent", async () => {
    const path = shot();
    await photo({ path });
    const other = PNG.slice();
    other[PNG.length - 1] = 9;
    writeFileSync(path, other);
    utimesSync(path, new Date(Date.now() + 5_000), new Date(Date.now() + 5_000)); // a distinct mtime even on a coarse clock
    expect(await photos.answer(grant("photo.send"), "telegram:7")).toMatch(/changed/);
    expect(fake.calls).toHaveLength(0);
  });

  test("screenshots turned off before Send: nothing is sent", async () => {
    await photo({ path: shot() });
    settings.screenshots = "off";
    expect(await photos.answer(grant("photo.send"), "telegram:7")).toMatch(/Not sent: screenshots are off/);
    expect(fake.calls).toHaveLength(0);
  });

  test("when the owner's kinds drop approval messages the request is refused (409)", async () => {
    pushOk = false;
    expect((await refusal(photo({ path: shot() }))).reason).toBe("conflict");
  });
});
