// SPIKE: do not merge
// Shared helpers for the split-channel spike: the app bundle build, plus the light stub helpers.
import { rmSync } from "node:fs";
import { join } from "node:path";
import tailwind from "../../scripts/tailwind.plugin.ts";
import { writeMonaco } from "../../scripts/build.ts";

export * from "./split.stub.ts";

/** Same Bun.build call as scripts/build.ts, with outdir instead of compile; Monaco goes to <outdir>/monaco. */
export async function buildApp(outdir: string): Promise<{ bytes: number; files: number }> {
  rmSync(outdir, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "../../src/cli.ts")],
    outdir,
    target: "bun",
    plugins: [tailwind],
    minify: true,
    splitting: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!result.success) throw new AggregateError(result.logs, "app build failed");
  await writeMonaco(join(outdir, "monaco"));
  const bytes = result.outputs.reduce((n, o) => n + o.size, 0);
  return { bytes, files: result.outputs.length };
}

