import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

// The icon of a running app on this Mac as a small PNG, made once per app with the system's own tools.

const LSAPPINFO = "/usr/bin/lsappinfo";
const PLUTIL = "/usr/bin/plutil";
const SIPS = "/usr/bin/sips";
const SIZE = "64";
/** A tool that hangs is stopped, and counts as failed. */
const TOOL_MS = 10_000;
const BUNDLE_PATH = /"LSBundlePath"="(.+)"/;

export type IconRun = (argv: string[]) => Promise<{ code: number; stdout: string }>;
/** The PNG, or null for an app without an icon; rejects when the tools failed. */
export type Icons = (id: string) => Promise<Uint8Array | null>;

const run: IconRun = async (argv) => {
  const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: TOOL_MS });
  const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (child.signalCode) throw new Error(`${argv[0]} was stopped by ${child.signalCode}`);
  return { code, stdout };
};

async function make(run: IconRun, id: string): Promise<Uint8Array | null> {
  const info = await run([LSAPPINFO, "info", "-only", "bundlepath", id]);
  const app = BUNDLE_PATH.exec(info.stdout)?.[1];
  // An app that quit since the reading is unknown here: not "has no icon", so it is asked again.
  if (info.code !== 0 || !app) throw new Error(`lsappinfo gave no bundle path (exit ${info.code})`);
  const key = await run([PLUTIL, "-extract", "CFBundleIconFile", "raw", "-o", "-", join(app, "Contents", "Info.plist")]);
  if (key.code !== 0) return null;
  // The base name only: the app's own file names it, and it must not lead out of Resources.
  const name = basename(key.stdout.trim());
  const icns = join(app, "Contents", "Resources", extname(name) ? name : `${name}.icns`);
  if (!(await Bun.file(icns).exists())) return null;
  const dir = await mkdtemp(join(tmpdir(), "cm-icon-"));
  try {
    const out = join(dir, "icon.png");
    const { code } = await run([SIPS, "-s", "format", "png", "--resampleHeightWidth", SIZE, SIZE, icns, "--out", out]);
    if (code !== 0) throw new Error(`sips exited with ${code}`);
    return await Bun.file(out).bytes();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Icons kept until the server ends, also "has none"; a failure of the tools is not kept. */
export function makeIcons(runner: IconRun = run): Icons {
  const made = new Map<string, Promise<Uint8Array | null>>();
  return (id) => {
    let icon = made.get(id);
    if (!icon) {
      icon = make(runner, id).catch((err) => {
        made.delete(id);
        throw err;
      });
      made.set(id, icon);
    }
    return icon;
  };
}
