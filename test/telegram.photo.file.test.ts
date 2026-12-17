import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { checkScreenshotDir, readScreenshot, SCREENSHOT_MAX_BYTES, type ScreenshotOptions } from "../src/telegram/telegram.photo.file.ts";
import { isSecretPath } from "../src/telegram/telegram.photo.roots.ts";
import { removeTempDir } from "./test.home.ts";

// The screenshot file checks: only a real image inside an owner-chosen folder is read; links, swaps and look-alikes are refused.

// test-only image heads
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]);
const WEBP = new TextEncoder().encode("RIFF\x10\x00\x00\x00WEBPVP8 ");

let root: string, shots: string, outside: string, app: string, home: string;
let opts: ScreenshotOptions;
let logged: string[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "cm-shots-")));
  [shots, outside, app, home] = ["shots", "outside", "app", "home"].map((n) => join(root, n)) as [string, string, string, string];
  for (const d of [shots, outside, app, home]) mkdirSync(d);
  logged = [];
  opts = { appDir: app, home, log: (l) => void logged.push(l) };
});
afterEach(() => removeTempDir(root));

const put = (path: string, bytes: Uint8Array | string = PNG) => (writeFileSync(path, bytes), path);
/** The reason `fn` was refused with (a 400 CliError). */
function refused(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("invalid");
    return (err as Error).message;
  }
  throw new Error("expected a refusal");
}

describe("readScreenshot", () => {
  test("reads a png, jpg and webp inside an allowed folder, with name, type, size and identity", () => {
    const png = readScreenshot(put(join(shots, "a.png")), [shots], opts);
    expect([png.name, png.mime, png.size, png.bytes.length]).toEqual(["a.png", "image/png", PNG.length, PNG.length]);
    expect(png.ino).toBeGreaterThan(0);
    expect(readScreenshot(put(join(shots, "b.JPG"), JPEG), [shots], opts).mime).toBe("image/jpeg");
    expect(readScreenshot(put(join(shots, "c.webp"), WEBP), [shots], opts).mime).toBe("image/webp");
  });

  test("a file outside the folders, via .. or a symlinked subfolder, is refused", () => {
    put(join(outside, "x.png"));
    expect(refused(() => readScreenshot(join(outside, "x.png"), [shots], opts))).toMatch(/not inside an allowed folder/);
    expect(refused(() => readScreenshot(join(shots, "..", "outside", "x.png"), [shots], opts))).toMatch(/not inside/);
    symlinkSync(outside, join(shots, "sub"));
    expect(refused(() => readScreenshot(join(shots, "sub", "x.png"), [shots], opts))).toMatch(/not inside/);
  });

  test("a symlink is refused even when it points inside the folder", () => {
    put(join(shots, "real.png"));
    symlinkSync(join(shots, "real.png"), join(shots, "in.png"));
    symlinkSync(put(join(outside, "x.png")), join(shots, "out.png"));
    expect(refused(() => readScreenshot(join(shots, "in.png"), [shots], opts))).toMatch(/is a link/);
    expect(refused(() => readScreenshot(join(shots, "out.png"), [shots], opts))).toMatch(/is a link/);
  });

  test("a hard link, a FIFO, an empty or oversized file and a fake png are refused", () => {
    linkSync(put(join(outside, "secret.png")), join(shots, "hard.png"));
    expect(refused(() => readScreenshot(join(shots, "hard.png"), [shots], opts))).toMatch(/hard link/);
    expect(Bun.spawnSync(["mkfifo", join(shots, "pipe.png")]).exitCode).toBe(0);
    expect(refused(() => readScreenshot(join(shots, "pipe.png"), [shots], opts))).toMatch(/not a regular file/);
    expect(refused(() => readScreenshot(put(join(shots, "empty.png"), ""), [shots], opts))).toMatch(/empty or over/);
    truncateSync(put(join(shots, "huge.png")), SCREENSHOT_MAX_BYTES + 1);
    expect(refused(() => readScreenshot(join(shots, "huge.png"), [shots], opts))).toMatch(/empty or over/);
    expect(refused(() => readScreenshot(put(join(shots, "text.png"), "API_KEY=abc\n"), [shots], opts))).toMatch(/not a png image/);
    expect(refused(() => readScreenshot(put(join(shots, "jpeg.png"), JPEG), [shots], opts))).toMatch(/not a png image/);
  });

  test("a relative path, another extension and a missing file are refused", () => {
    expect(refused(() => readScreenshot("shots/a.png", [shots], opts))).toMatch(/absolute path/);
    expect(refused(() => readScreenshot(put(join(shots, "notes.txt"), "hi"), [shots], opts))).toMatch(/only \.png/);
    expect(refused(() => readScreenshot(join(shots, "nope.png"), [shots], opts))).toMatch(/cannot be read/);
  });

  test("a file swapped for another between the read and the second check is refused", () => {
    const path = put(join(shots, "a.png"));
    const swap = () => renameSync(put(join(shots, "other.png")), path);
    expect(refused(() => readScreenshot(path, [shots], { ...opts, afterRead: swap }))).toMatch(/changed while it was read/);
  });

  test("an unusable folder is skipped and logged; none left means nothing can be sent", () => {
    const path = put(join(shots, "a.png"));
    expect(readScreenshot(path, [join(root, "gone"), shots], opts).name).toBe("a.png");
    expect(logged.join("\n")).toMatch(/folder skipped/);
    expect(refused(() => readScreenshot(path, [], { ...opts, defaults: false }))).toMatch(/no folder is allowed/);
    expect(refused(() => readScreenshot(put(join(app, "x.png")), [app], { ...opts, defaults: false }))).toMatch(/no folder is allowed/);
  });
});

describe("default folders (no setup)", () => {
  const defaultDir = () => join(app, "screenshots");
  const browserShots = () => join(app, "browser", "shots");

  test("with no owner folder, a shot in ~/.claude-manager/screenshots is read; the folder is made on demand with mode 700", () => {
    expect(existsSync(defaultDir())).toBe(false);
    expect(refused(() => readScreenshot(join(defaultDir(), "a.png"), [], opts))).toMatch(/the file cannot be read/);
    expect(statSync(defaultDir()).mode & 0o777).toBe(0o700);
    expect(readScreenshot(put(join(defaultDir(), "a.png")), [], opts).name).toBe("a.png");
  });

  test("the browser's shots folder and a registered project folder are allowed", () => {
    mkdirSync(browserShots(), { recursive: true });
    const proj = join(root, "proj");
    mkdirSync(proj);
    expect(readScreenshot(put(join(browserShots(), "b.png")), [], opts).name).toBe("b.png");
    expect(readScreenshot(put(join(proj, "p.png")), [], { ...opts, projects: [proj] }).name).toBe("p.png");
    expect(refused(() => readScreenshot(join(proj, "p.png"), [], opts))).toMatch(/not inside an allowed folder; allowed: .*screenshots/);
  });

  test("the error for an outside path names the allowed folders and where to save", () => {
    put(join(outside, "x.png"));
    const why = refused(() => readScreenshot(join(outside, "x.png"), [shots], opts));
    expect(why).toContain(defaultDir());
    expect(why).toContain(shots);
  });

  test("opt-out: only the owner's folders; the default folder allows nothing", () => {
    mkdirSync(defaultDir(), { recursive: true });
    put(join(defaultDir(), "a.png"));
    expect(refused(() => readScreenshot(join(defaultDir(), "a.png"), [shots], { ...opts, defaults: false }))).toMatch(/not inside an allowed folder/);
    expect(readScreenshot(put(join(shots, "s.png")), [shots], { ...opts, defaults: false }).name).toBe("s.png");
  });

  test("a screenshots folder that is a link out of the app folder allows nothing; a link inside it cannot reach outside", () => {
    symlinkSync(outside, defaultDir());
    put(join(outside, "x.png"));
    expect(refused(() => readScreenshot(join(defaultDir(), "x.png"), [], opts))).toMatch(/no folder is allowed/);
    rmSync(defaultDir());
    mkdirSync(defaultDir());
    symlinkSync(outside, join(defaultDir(), "sub"));
    expect(refused(() => readScreenshot(join(defaultDir(), "sub", "x.png"), [], opts))).toMatch(/not inside an allowed folder/);
  });

  test("the rest of the app folder is still refused, also beside the default folder", () => {
    mkdirSync(join(app, "telegram"));
    expect(refused(() => readScreenshot(put(join(app, "telegram", "t.png")), [], opts))).toMatch(/not inside an allowed folder/);
  });

  test(".git, .env*, key files, ~/.ssh and the secrets store are refused even inside an allowed folder", () => {
    const proj = join(root, "proj");
    const o = { ...opts, projects: [proj] };
    for (const d of [join(proj, ".git"), join(home, ".ssh")]) mkdirSync(d, { recursive: true });
    expect(refused(() => readScreenshot(put(join(proj, ".git", "x.png")), [], o))).toMatch(/secrets/);
    expect(refused(() => readScreenshot(put(join(proj, ".env.png")), [], o))).toMatch(/secrets/);
    expect(refused(() => readScreenshot(put(join(home, ".ssh", "x.png")), [join(home, ".ssh")], o))).toMatch(/secrets/);
    expect(isSecretPath(join(app, "secrets", "x.png"), home, app)).toBe(true);
    expect(isSecretPath(join(app, "telegram", "telegram.db"), home, app)).toBe(true);
    expect(isSecretPath(join(proj, "a.pem"), home, app)).toBe(true);
    expect(isSecretPath(join(proj, ".env.example"), home, app)).toBe(false);
    expect(isSecretPath(join(proj, "ok.png"), home, app)).toBe(false);
  });

  test("a non-image in a default folder is refused", () => {
    mkdirSync(defaultDir(), { recursive: true });
    expect(refused(() => readScreenshot(put(join(defaultDir(), "n.txt"), "hi"), [], opts))).toMatch(/only .png/);
    expect(refused(() => readScreenshot(put(join(defaultDir(), "fake.png"), "not a png"), [], opts))).toMatch(/not a png image/);
  });
});

describe("checkScreenshotDir", () => {
  test("accepts a real folder (also as ~/…) and returns its real path", () => {
    mkdirSync(join(home, "Pictures"));
    expect(checkScreenshotDir(shots, opts)).toBe(shots);
    expect(checkScreenshotDir("~/Pictures", opts)).toBe(join(home, "Pictures"));
  });

  test("refuses /, the home folder, the app folder, inside it, a folder holding it, a file and a missing or relative path", () => {
    mkdirSync(join(app, "inner"));
    for (const d of ["/", home, "~", app, join(app, "inner"), root]) expect(refused(() => checkScreenshotDir(d, opts))).toMatch(/too wide|own files/);
    expect(refused(() => checkScreenshotDir(put(join(shots, "f.png")), opts))).toMatch(/not a folder/);
    expect(refused(() => checkScreenshotDir(join(root, "gone"), opts))).toMatch(/cannot be read/);
    expect(refused(() => checkScreenshotDir("rel/dir", opts))).toMatch(/absolute/);
  });
});
