import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { projectKeyOf } from "../src/host/pins.ts";
import { projectHashOf } from "../src/proofs/proofs.shot.note.ts";
import { useCommandRig } from "./browser/command.rig";

const t = useCommandRig();
const shotsPath = () => join(process.env.CLAUDE_MANAGER_HOME!, "browser", "shots");

describe("browser shot", () => {
  test("prints the path, the image size and how to look at it", async () => {
    await t.run(["open", t.page()]);
    t.said.length = 0;
    expect(await t.run(["shot"])).toBe(0);
    const [path, line] = t.said[0]!.split("\n");
    expect(path).toMatch(/browser\/shots\/b-abcdef12-1-.*\.png$/);
    expect(existsSync(path!)).toBe(true);
    expect(line).toBe("8x8 px, 1 KB. Open it with your Read tool to see it.");
    expect(t.said).toHaveLength(1); // the first shot has nothing to be identical to
  });

  test("says so when the bytes match the previous shot of the session", async () => {
    await t.run(["open", t.page()]);
    await t.run(["shot"]);
    const first = t.said.at(-1)!.split("\n")[0]!;
    await Bun.sleep(5); // file names carry the millisecond
    t.said.length = 0;
    expect(await t.run(["shot"])).toBe(0);
    expect(t.said[1]).toContain(`identical to the previous shot (${first})`);
  });

  test("another session's shot is not the previous one", async () => {
    await t.run(["open", t.page()]);
    await t.run(["open", t.page()]);
    await t.run(["shot", "--session", "b-abcdef12-1"]);
    await Bun.sleep(5);
    t.said.length = 0;
    expect(await t.run(["shot", "--session", "b-abcdef12-2"])).toBe(0);
    expect(t.said).toHaveLength(1);
  });

  test("works on a fresh home with no shots folder", async () => {
    await t.run(["open", t.page()]);
    rmSync(shotsPath(), { recursive: true, force: true });
    t.said.length = 0;
    expect(await t.run(["shot"])).toBe(0);
    expect(existsSync(t.said[0]!.split("\n")[0]!)).toBe(true);
  });

  test("notes which page it photographed, owner-only, without host or port of a local address", async () => {
    await t.run(["open", t.page()]);
    t.said.length = 0;
    await t.run(["shot"]);
    const path = t.said[0]!.split("\n")[0]!;
    expect(JSON.parse(readFileSync(`${path}.json`, "utf8"))).toMatchObject({ v: 1, page: "local/account", size: "8x8", scheme: "light" });
    expect(statSync(`${path}.json`).mode & 0o777).toBe(0o600);
    // The project as a hash only, never its path.
    expect(JSON.parse(readFileSync(`${path}.json`, "utf8")).project).toBe(projectHashOf(projectKeyOf(process.cwd())));
    expect(readFileSync(`${path}.json`, "utf8")).not.toContain("claude-manager");
  });

  test("a note that cannot be written does not fail the shot", async () => {
    await t.run(["open", t.page()]);
    const run = t.rig.deps.run;
    t.rig.deps.run = async (argv, o) => {
      const r = await run(argv, o);
      if (!argv.includes("batch") || !o?.includes("screenshot")) return r;
      const [shot] = JSON.parse(r.out) as unknown[]; // the picture is taken, the page probe gives no answer
      return { ...r, code: 1, out: JSON.stringify([shot, { success: false, error: "no answer", result: null }]) };
    };
    t.said.length = 0;
    expect(await t.run(["shot"])).toBe(0);
    expect(existsSync(`${t.said[0]!.split("\n")[0]!}.json`)).toBe(false);
    expect(t.errs.join("\n")).toContain("was not noted");
  });

  test("a shot of a closed session fails with a Next: line", async () => {
    await t.run(["open", t.page()]);
    await t.run(["close"]);
    await expect(t.run(["shot", "--session", "b-abcdef12-1"])).resolves.toBe(1);
    expect(t.errs.join("\n").split("\n").at(-1)).toMatch(/^Next: /);
  });
});
