import { expect, spyOn, test } from "bun:test";
import { buildBinary } from "../scripts/build.ts";

/** Files the fast paths in src/cli.ts load: the entry plus what it imports on demand for a hook or the status line. */
const FAST_PATHS = [
  "src/cli.ts", "src/policy/policy.hook.env.ts", "src/commands/hook.command.ts", "src/commands/hook.sleep.ts", "src/commands/hook.prompt.ts",
  "src/commands/hook.subagent.ts", "src/statusline/statusline.run.ts", "src/roles/spawn.brief.ts", "src/roles/spawn.context.ts", "src/pack/pack.inject.ts", "src/commands/hook.rethink.ts",
];
/** The only such files a fast path may share: small, without heavy imports; what they import is still checked. */
/** workspace.atomic.ts: one function on node:fs, which the toolbox history needs. */
const SHARED = ["src/server/workspace.atomic.ts", "src/web/lib/context.level.ts", "src/server/context.window.ts", "src/server/claude.types.ts"]; // claude.types.ts: types and the MASKED constant, no imports (secret.mask.ts needs it)
const isHeavy = (f: string) => !SHARED.includes(f) && HEAVY.test(f);
const HEAVY = /^src\/(guide|control|server|db|web)\/|^src\/commands\/(commands\.registry|dashboard\.command)\.ts$|node_modules\/|^bun:sqlite$/;

/** The options scripts/build.ts passes to Bun.build, captured without building. */
async function buildOptions(): Promise<Bun.BuildConfig> {
  const spy = spyOn(Bun, "build").mockResolvedValue({ success: true, outputs: [], logs: [] } as unknown as Bun.BuildOutput);
  try {
    await buildBinary("unused");
    // buildBinary first bundles Monaco (also a Bun.build call); the binary's own build is the one for the CLI entry.
    return spy.mock.calls.map((c) => c[0]).find((o) => o.entrypoints.includes("src/cli.ts"))!;
  } finally {
    spy.mockRestore();
  }
}

test("a hook and the status line load none of the guide, control, server, sqlite or web modules", async () => {
  const { compile, ...options } = (await buildOptions()) as Bun.BuildConfig & { compile: unknown };
  // Without splitting the compiled binary is one file, and every call parses all of it whatever it imports.
  expect((options as { splitting?: boolean }).splitting).toBe(true);
  const { metafile } = await Bun.build({ ...options, target: "bun", metafile: true } as Bun.BuildConfig);
  const inputs = metafile!.inputs;
  const outputs = metafile!.outputs;

  // Source modules: follow static imports only.
  for (const start of FAST_PATHS) {
    expect(Object.keys(inputs)).toContain(start);
    const seen = new Set([start]);
    for (const file of seen) for (const i of inputs[file]?.imports ?? []) if (i.kind !== "dynamic-import") seen.add(i.path);
    expect({ start, heavy: [...seen].filter(isHeavy) }).toEqual({ start, heavy: [] });
  }

  // Built chunks: the entry must not drag in a chunk that carries a heavy module (a shared chunk could).
  const entry = Object.keys(outputs).find((o) => outputs[o]!.entryPoint === "src/cli.ts")!;
  const chunks = new Set([entry]);
  for (const c of chunks) for (const i of outputs[c]?.imports ?? []) if (i.kind !== "dynamic-import") chunks.add(i.path);
  const heavy = [...chunks].flatMap((c) => Object.keys(outputs[c]?.inputs ?? {})).filter(isHeavy);
  expect(heavy).toEqual([]);
}, 60_000);
