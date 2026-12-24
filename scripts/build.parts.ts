import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rebuildFromParts, type RangeGet } from "../src/update/parts.fetch.ts";
import { writeParts } from "../src/update/parts.format.ts";
import { mb } from "../src/update/update.progress.ts";

// `bun run build:parts [dir]`: one `<binary>.parts` next to every release binary in `dir` (default dist), each rebuilt
// from nothing with the updater's own reader and compared with its binary (docs/plans/small-updates.md).

const sha = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** Answers range requests from memory, as the release host does. */
const fromMemory = (file: ReturnType<typeof writeParts>): RangeGet => async (_url, { headers }) => {
  const [start, end] = headers.range!.replace("bytes=", "").split("-").map(Number) as [number, number];
  const last = Math.min(end, file.length - 1);
  return new Response(file.subarray(start, last + 1), { status: 206, headers: { "content-range": `bytes ${start}-${last}/${file.length}` } });
};

export async function buildParts(dir: string): Promise<void> {
  const names = readdirSync(dir).filter((n) => n.startsWith("claude-manager-") && !n.endsWith(".parts"));
  if (names.length === 0) throw new Error(`no release binaries in ${dir}; run "bun run build:all" first`);
  const work = mkdtempSync(join(tmpdir(), "cm-parts-"));
  try {
    for (const name of names) {
      const raw = Buffer.from(await Bun.file(join(dir, name)).arrayBuffer());
      const parts = writeParts(raw);
      const got = await rebuildFromParts(name, undefined, join(work, name), fromMemory(parts));
      if (got !== sha(raw)) throw new Error(`${name}.parts does not rebuild ${name}: sha256 ${got}`);
      await Bun.write(join(dir, `${name}.parts`), parts);
      console.log(`${name}.parts: ${mb(parts.length)} MB for ${mb(raw.length)} MB, rebuilt and compared`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await buildParts(Bun.argv[2] ?? "dist");
