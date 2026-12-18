import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runTelegram } from "../src/commands/telegram.command.ts";
import type { HostCall, ManagerRecord } from "../src/host/host.types.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { VIDEO_TOOL } from "../src/policy/policy.telegram.photo.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { CallbackAction, PhotoDeps, TelegramPhotos } from "../src/telegram/telegram.contracts.ts";
import { telegramTools, VIDEO_TOOL_NAME } from "../src/telegram/telegram.mcp.ts";
import { createPhotos } from "../src/telegram/telegram.photo.ts";
import { createRedactor } from "../src/telegram/telegram.redact.ts";
import type { OutItem, TelegramSettings } from "../src/telegram/telegram.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { removeTempDir } from "./test.home.ts";

// `telegram.video` against the fake Bot API (no real Telegram): payload, size cap, folders, secrets, ask mode, who may call it.

const CHAT = 4242; // test-only
const SECRET = "hunter2-very-secret"; // test-only
const MANAGER = { id: "m-1", sessionId: "s-1", name: "Main" } as ManagerRecord; // test-only
const MB = 1024 * 1024;
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]); // test-only
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]); // "....ftypisom", test-only
const GIF = new TextEncoder().encode("GIF89a-test");
const WEBP = new TextEncoder().encode("RIFF1234WEBPVP8 ");

let fake: FakeTelegram, root: string, shots: string, settings: TelegramSettings, pushed: OutItem[], issued: { action: CallbackAction; target: string }[];
let photos: TelegramPhotos;

beforeEach(() => {
  fake = startFakeTelegram();
  root = realpathSync(mkdtempSync(join(tmpdir(), "cm-video-")));
  shots = join(root, "shots");
  mkdirSync(shots);
  mkdirSync(join(root, "app"));
  settings = { ...TELEGRAM_DEFAULTS, screenshots: "send", screenshotDirs: [shots] };
  pushed = [];
  issued = [];
  const api = createTgApi(fake.token, fake.url);
  const deps: PhotoDeps = {
    settings: () => settings, owner: () => ({ userId: 7, chatId: CHAT, name: "Owner", username: null, pairedAt: 0 }), api: () => api,
    redact: createRedactor(() => [SECRET]), push: (i) => (pushed.push(i), true),
    issue: (action, target) => (issued.push({ action, target }), `n${issued.length}`),
    managers: () => [MANAGER], nameOf: () => "Main", quiet: () => false, now: () => Date.parse("2026-12-18T10:00:00Z"), log: () => undefined,
    appDir: join(root, "app"), home: root,
  };
  photos = createPhotos(deps);
});
afterEach(async () => {
  await fake.stop();
  removeTempDir(root);
});

const clip = (name: string, bytes: Uint8Array = WEBM) => (writeFileSync(join(shots, name), bytes), join(shots, name));
const video = (args: Record<string, unknown>) => (photos.handlers["telegram.video"] as (a: unknown, c: unknown) => Promise<any>)({ managerId: "m-1", ...args }, {});
async function refusal(p: Promise<unknown>): Promise<CliError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  return err as CliError;
}

describe("telegram.video, send mode", () => {
  test("a webm and an mp4 go out through sendVideo under their names, with a masked caption", async () => {
    expect(await video({ path: clip("a.webm"), caption: `build ${SECRET} green` })).toMatchObject({ status: "sent", as: "video" });
    expect(await video({ path: clip("b.mp4", MP4) })).toMatchObject({ status: "sent", as: "video" });
    const [first, second] = fake.callsTo("sendVideo");
    expect([(first!.params.video as File).name, (first!.params.video as File).size, first!.params.chat_id]).toEqual(["a.webm", WEBM.length, String(CHAT)]);
    expect((second!.params.video as File).name).toBe("b.mp4");
    expect(first!.params.caption as string).not.toContain(SECRET);
    expect(first!.params.caption as string).toContain("green");
    expect([fake.callsTo("sendPhoto").length, pushed.length]).toEqual([0, 0]);
  });

  test("a gif and a webp go out through sendAnimation", async () => {
    expect(await video({ path: clip("a.gif", GIF) })).toMatchObject({ status: "sent", as: "animation" });
    expect(await video({ path: clip("b.webp", WEBP) })).toMatchObject({ status: "sent", as: "animation" });
    expect(fake.callsTo("sendAnimation").map((c) => (c.params.animation as File).name)).toEqual(["a.gif", "b.webp"]);
    expect(fake.callsTo("sendVideo")).toHaveLength(0);
  });

  test("a video Telegram refuses (400) is retried once as a file", async () => {
    fake.script("sendVideo", { code: 400, description: "Bad Request: wrong video codec" });
    expect(await video({ path: clip("a.webm") })).toMatchObject({ status: "sent", as: "document" });
    expect([fake.callsTo("sendVideo").length, fake.callsTo("sendDocument").length]).toEqual([1, 1]);
  });

  test("over the 50 MB bot limit is refused before anything is sent; a 12 MB clip still goes as a video", async () => {
    const big = clip("big.webm");
    truncateSync(big, 51 * MB);
    expect((await refusal(video({ path: big }))).message).toMatch(/over 50 MB/);
    const mid = clip("mid.webm");
    truncateSync(mid, 12 * MB);
    writeFileSync(mid, WEBM, { flag: "r+" });
    expect(await video({ path: mid })).toMatchObject({ status: "sent", as: "video" });
    expect(fake.calls.map((c) => c.method)).toEqual(["sendVideo"]);
  });
});

describe("telegram.video, who and what may be sent", () => {
  test("only folders the photo may use: outside, a secret folder and a still image as a video are refused", async () => {
    writeFileSync(join(root, "out.webm"), WEBM);
    mkdirSync(join(shots, ".git"));
    writeFileSync(join(shots, ".git", "x.webm"), WEBM);
    for (const path of [join(root, "out.webm"), join(shots, ".git", "x.webm"), clip("still.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]))]) {
      expect([path, (await refusal(video({ path }))).reason]).toEqual([path, "invalid"]);
    }
    expect(fake.calls).toHaveLength(0);
  });

  test("the bytes must match the extension; a photo still refuses a video file", async () => {
    expect((await refusal(video({ path: clip("fake.mp4", WEBM) }))).message).toMatch(/not a mp4 file/);
    const photo = photos.handlers["telegram.photo"] as (a: unknown, c: unknown) => Promise<unknown>;
    expect((await refusal(photo({ managerId: "m-1", path: clip("a.webm") }, {}))).message).toMatch(/only .png/);
    expect(fake.calls).toHaveLength(0);
  });

  test("an unknown manager is 403; screenshots off is 409", async () => {
    expect((await refusal(video({ managerId: "someone", path: clip("a.webm") }))).exitCode).toBe(403);
    settings.screenshots = "off";
    expect((await refusal(video({ path: clip("a.webm") }))).reason).toBe("conflict");
    expect(fake.calls).toHaveLength(0);
  });

  test("the main session's tool and command pass the hook; a worker's get worker:owner-channel", () => {
    expect(VIDEO_TOOL).toBe(`mcp__cm__${VIDEO_TOOL_NAME}`);
    const hook = (extra: object, input: object) => decide({ cwd: root, ...extra, ...input }, snapshotFor("ask"), nodePolicyFs, {}, new Date());
    for (const input of [{ tool_name: VIDEO_TOOL, tool_input: { path: "/tmp/a.webm" } }, { tool_name: "Bash", tool_input: { command: "claude-manager telegram video /tmp/a.webm" } }]) {
      expect(hook({}, input).decision).not.toBe("deny");
      expect([hook({ agent_id: "ag1", agent_type: "coder" }, input).decision, hook({ agent_id: "ag1", agent_type: "coder" }, input).rule]).toEqual(["deny", "worker:owner-channel"]);
    }
  });
});

describe("telegram.video, ask mode", () => {
  test("asks first with Send and Discard, names it a video; Send then sends it as a video", async () => {
    settings.screenshots = "ask";
    expect(await video({ path: clip("a.webm") })).toMatchObject({ status: "asked" });
    expect(fake.calls).toHaveLength(0);
    expect(pushed[0]!.text).toContain("a video: a.webm");
    const grant = { nonce: "n", action: "photo.send" as const, target: issued[0]!.target, chatId: CHAT, messageId: 1 };
    expect(await photos.answer(grant, "telegram:7")).toBe("Sent.");
    expect(fake.callsTo("sendVideo")).toHaveLength(1);
  });
});

describe("telegram video (CLI) and telegram_video (MCP)", () => {
  const CALLER = { agent: true, id: "s-1", by: "manager:s-1" }; // test-only
  const harness = () => {
    const calls: HostCall[] = [];
    const lines: string[] = [];
    return { calls, lines, call: async (req: HostCall) => (calls.push(req), { status: "sent", messageId: 9, as: "video" }), out: (l: string) => void lines.push(l) };
  };

  test("the CLI calls telegram.video with the path resolved against the cwd and the caption", async () => {
    const h = harness();
    expect(await runTelegram(["video", "rec/a.webm", "--caption", "flow"], { caller: CALLER, call: h.call, cwd: "/work", out: h.out })).toBe(0);
    expect(h.calls).toEqual([{ verb: "telegram.video", args: { managerId: "s-1", path: "/work/rec/a.webm", caption: "flow" } }] as HostCall[]);
    expect(h.lines).toEqual(["Sent to the owner as a video."]);
  });

  test("the CLI refuses a missing path and the MCP tool calls the same verb", async () => {
    const h = harness();
    expect((await refusal(runTelegram(["video"], { caller: CALLER, call: h.call, out: h.out }))).message).toMatch(/one video path/);
    const tool = telegramTools({ managerId: "m-1", call: h.call, loadConfig: () => ({}) as never, project: "/proj" }).find((t) => t.name === VIDEO_TOOL_NAME)!;
    expect(JSON.stringify(await tool.handler({ path: "out/a.mp4", caption: "c" }))).toContain("Sent to the owner as a video");
    expect(h.calls).toEqual([{ verb: "telegram.video", args: { managerId: "m-1", path: "/proj/out/a.mp4", caption: "c" } }] as HostCall[]);
    expect(JSON.stringify(await tool.handler({}))).toContain("path is required");
  });
});
