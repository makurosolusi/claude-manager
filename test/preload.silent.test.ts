import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { playDetached } from "../src/sounds/sounds.play.ts";
import { createPlayer } from "../src/voice/voice.play.ts";
import { SILENT_PLAYERS } from "./test.preload.ts";

/** How long a detached stand-in gets to write its line. */
const LOG_WAIT_MS = 5_000;
const KILL_MS = 5_000;

// The files played here never exist, so even a real player would have nothing to sound.
describe.skipIf(process.platform === "win32")("test preload: no test makes a sound", () => {
  let log: string;
  let before: string | undefined;
  beforeEach(() => {
    before = process.env.CM_SILENT_LOG;
    log = join(mkdtempSync(join(tmpdir(), "cm-silent-log-")), "players.log");
    process.env.CM_SILENT_LOG = log;
  });
  afterEach(() => {
    if (before === undefined) delete process.env.CM_SILENT_LOG;
    else process.env.CM_SILENT_LOG = before;
  });

  const logged = async (): Promise<string> => {
    const until = performance.now() + LOG_WAIT_MS;
    while (!(existsSync(log) && readFileSync(log, "utf8").endsWith("\n")) && performance.now() < until) await Bun.sleep(10);
    return existsSync(log) ? readFileSync(log, "utf8") : "";
  };

  test("every player resolves to a stand-in in one folder under the run's temp folder", () => {
    const found = SILENT_PLAYERS.map((p) => Bun.which(p)!);
    expect(found.map((p) => dirname(p))).toEqual(SILENT_PLAYERS.map(() => dirname(found[0]!)));
    expect(found[0]!.startsWith(join(tmpdir(), "cm-silent-"))).toBe(true);
  });

  test("a child process with the inherited environment gets the stand-in", async () => {
    const r = Bun.spawnSync(["/bin/sh", "-c", "command -v afplay && afplay x.wav"], { env: { ...process.env } });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString().trim()).toBe(Bun.which("afplay")!);
    expect(await logged()).toBe("afplay x.wav\n");
  });

  test("a child process started without an environment gets the stand-in too", async () => {
    const r = Bun.spawnSync(["/bin/sh", "-c", "afplay z.wav"]);
    expect(r.exitCode).toBe(0);
    expect(await logged()).toBe("afplay z.wav\n");
  });

  test("playDetached without options starts the stand-in", async () => {
    expect(playDetached("/nonexistent/x.wav", 0.5)).toBe(true);
    const line = await logged();
    expect(SILENT_PLAYERS).toContain(line.split(" ")[0]!);
    expect(line).toContain("/nonexistent/x.wav");
  });

  test("the voice player, which passes no environment, starts the stand-in", async () => {
    await createPlayer(KILL_MS).play("/nonexistent/y.wav", 0.5);
    expect(await logged()).toContain("/nonexistent/y.wav");
  });
});
