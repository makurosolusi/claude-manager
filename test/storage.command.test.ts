import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { deleteImages } from "../src/attachments/attachments.delete.ts";
import { blobPath, rowsFor } from "../src/attachments/attachments.store.ts";
import { CliError } from "../src/cli.error.ts";
import { storageCommand } from "../src/commands/storage.command.ts";
import { blob, DAY, image, sid, transcript } from "./attachments.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
afterEach(() => { delete process.env.CLAUDECODE; });

/** Runs the command and returns its exit code and printed text. */
async function run(...args: string[]): Promise<{ code: number; out: string }> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const code = await storageCommand.run(args);
    return { code, out: log.mock.calls.map((c) => String(c[0])).join("\n") };
  } finally {
    log.mockRestore();
  }
}

/** Chat 1 (present) shows two images; one was deleted 40 days ago. */
function setup() {
  transcript(ctx.claude, sid(1));
  const kept = blob(1);
  const gone = blob(2);
  image(sid(1), "m1", kept, 0);
  image(sid(1), "m1", gone, 1);
  deleteImages([{ uuid: "m1", idx: 1 }], { now: Date.now() - 40 * DAY });
  return { kept, gone };
}

describe("storage command", () => {
  test("list prints the totals and groups; --json gives both", async () => {
    const { kept } = setup();
    const text = await run("list", "--by", "chat");
    expect(text.code).toBe(0);
    expect(text.out).toContain("Chat images: 1 file,");
    const json = JSON.parse((await run("list", "--json")).out) as { summary: { live: { files: number } }; groups: { items: { key: string; bytes: number }[] } };
    expect(json.summary.live.files).toBe(1);
    expect(json.groups.items).toEqual([expect.objectContaining({ key: "unknown", bytes: kept.bytes.byteLength })]);
  });

  test("--dry-run changes nothing, and an agent may run it", async () => {
    const { gone } = setup();
    process.env.CLAUDECODE = "1";
    const { code, out } = await run("clean", "--older-than", "30", "--dry-run", "--json");
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ count: 1, items: [{ sha: gone.sha, reason: "deleted" }] });
    expect(existsSync(blobPath(gone.sha))).toBe(true);
  });

  test("a real clean by an agent (CLAUDECODE=1) is refused and removes nothing", async () => {
    const { gone } = setup();
    process.env.CLAUDECODE = "1";
    const err = await run("clean", "--older-than", "0").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as Error).message).toContain("Only the owner can do this: delete stored chat images");
    expect(existsSync(blobPath(gone.sha))).toBe(true);
  });

  test("the owner's clean removes the deleted file and keeps the one a chat shows", async () => {
    const { kept, gone } = setup();
    const { code, out } = await run("clean", "--older-than", "30");
    expect(code).toBe(0);
    expect(out).toContain("Removed 1 file,");
    expect([existsSync(blobPath(kept.sha)), existsSync(blobPath(gone.sha))]).toEqual([true, false]);
    expect(rowsFor(["m1"]).get("m1")).toHaveLength(1);
  });

  test("--dry-run previews exactly what the same clean removes, with the same defaults", async () => {
    const { gone } = setup();
    for (const args of [["clean"], ["clean", "--trash-only"], ["clean", "--older-than", "0"]]) {
      const preview = JSON.parse((await run(...args, "--dry-run", "--json")).out) as { count: number; bytes: number };
      const result = JSON.parse((await run(...args, "--json")).out) as { removed: { files: number; bytes: number } };
      expect([args.join(" "), result.removed]).toEqual([args.join(" "), { files: preview.count, bytes: preview.bytes }]);
    }
    expect(existsSync(blobPath(gone.sha))).toBe(false);
  });

  test("bad input is a usage error", async () => {
    await expect(run("clean", "--older-than", "soon")).rejects.toThrow("--older-than takes a whole number");
    await expect(run("list", "--by", "size")).rejects.toThrow("--by takes project or chat");
    await expect(run("zap")).rejects.toThrow("unknown subcommand");
  });
});
