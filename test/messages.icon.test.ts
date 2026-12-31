import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeIcons } from "../src/server/messages.icon.ts";

const ID = "net.whatsapp.WhatsApp";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

let root: string;
let app: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "icon-test-"));
  app = join(root, "Chat App.app");
  await mkdir(join(app, "Contents", "Resources"), { recursive: true });
  for (const name of ["app.icns", "Finder.icns", "secret.icns"]) await Bun.write(join(app, "Contents", "Resources", name), "icns");
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** Stands in for lsappinfo, plutil and sips: no program starts. */
function rig(key: string | null = "app.icns") {
  const r = { ran: [] as string[][], sips: "ok" as "ok" | "throw" | "fail" | "silent", bundle: true };
  const icons = makeIcons(async (argv) => {
    r.ran.push(argv);
    if (argv[0] === "/usr/bin/lsappinfo") return { code: 0, stdout: r.bundle ? `"LSBundlePath"="${app}"\n` : "" };
    if (argv[0] === "/usr/bin/plutil") return key === null ? { code: 1, stdout: "" } : { code: 0, stdout: `${key}\n` };
    if (r.sips === "throw") throw new Error("boom");
    if (r.sips === "ok") await Bun.write(argv.at(-1)!, PNG);
    return { code: r.sips === "fail" ? 1 : 0, stdout: "" };
  });
  const sipsRan = () => r.ran.filter((a) => a[0] === "/usr/bin/sips");
  return Object.assign(r, { icons, sipsRan });
}

describe("makeIcons", () => {
  test("the PNG of the app's icns, and no temp folder stays", async () => {
    const r = rig();
    expect(await r.icons(ID)).toEqual(PNG);
    expect(r.ran[0]).toEqual(["/usr/bin/lsappinfo", "info", "-only", "bundlepath", ID]);
    expect(r.ran[1]!.at(-1)).toBe(join(app, "Contents", "Info.plist"));
    const argv = r.sipsRan()[0]!;
    expect(argv.slice(1, -3)).toEqual(["-s", "format", "png", "--resampleHeightWidth", "64", "64"]);
    expect(argv.at(-3)).toBe(join(app, "Contents", "Resources", "app.icns"));
    expect(existsSync(dirname(argv.at(-1)!))).toBe(false);
  });

  test("made once, also when asked twice at once", async () => {
    const r = rig();
    await Promise.all([r.icons(ID), r.icons(ID)]);
    await r.icons(ID);
    expect(r.ran.length).toBe(3);
  });

  test("a name without an ending gets .icns; a path keeps only its base name", async () => {
    for (const [key, file] of [["Finder", "Finder.icns"], ["../../../secret.icns", "secret.icns"]]) {
      const r = rig(key);
      await r.icons(ID);
      expect(r.sipsRan()[0]!.at(-3)).toBe(join(app, "Contents", "Resources", file!));
    }
  });

  test("no key or no file is none, and kept", async () => {
    for (const key of [null, "gone.icns", "", ".."]) {
      const r = rig(key);
      expect(await r.icons(ID)).toBeNull();
      expect(await r.icons(ID)).toBeNull();
      expect(r.ran.length).toBe(2);
    }
  });

  test("a failure of the tools is not kept, and no temp folder stays", async () => {
    for (const how of ["throw", "fail", "silent"] as const) {
      const r = rig();
      r.sips = how;
      await expect(r.icons(ID)).rejects.toThrow();
      expect(existsSync(dirname(r.sipsRan()[0]!.at(-1)!))).toBe(false);
      r.sips = "ok";
      expect(await r.icons(ID)).toEqual(PNG);
    }
  });

  test("an app lsappinfo does not know is asked again", async () => {
    const r = rig();
    r.bundle = false;
    await expect(r.icons(ID)).rejects.toThrow("no bundle path");
    r.bundle = true;
    expect(await r.icons(ID)).toEqual(PNG);
  });
});
