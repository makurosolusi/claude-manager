import { shouldSign, signBuild } from "./sign.ts";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { HELPER_EMBED_DIR, HELPER_FILES } from "../src/desktop/desktop.install.ts";
import { APP_EMBED_DIR, APP_PAGE, buildApp, compress, SUFFIX, type Encoding } from "../src/server/app.assets.ts";
import { buildMonaco, MONACO_EMBED_DIR } from "../src/server/monaco.assets.ts";
import { KEYS_EMBED_DIR, KEYS_FILES } from "../src/server/keys.child.ts";
import { buildNotesEditor, NOTES_EMBED_DIR } from "../src/server/notes.editor.assets.ts";
import { VAD_EMBED_DIR, vadSources } from "../src/server/vad.assets.ts";
import { writeWhatsnew } from "../src/whatsnew/whatsnew.embed.ts";
import { WHATSNEW_EMBED_DIR } from "../src/whatsnew/whatsnew.source.ts";

const TARGETS = [
  "bun-darwin-arm64",
  "bun-darwin-x64",
  "bun-linux-x64",
  "bun-linux-arm64",
  "bun-windows-x64",
  "bun-windows-arm64",
] as const;
type Target = (typeof TARGETS)[number];

// The dashboard's page, script and style, compressed (src/server/app.assets.ts).
export const APP_OUT = join("dist", ".build", APP_EMBED_DIR);
// The prebuilt Monaco bundle; its folder name is the path the binary finds it under (compile.assets keeps the basename).
export const MONACO_OUT = join("dist", ".build", MONACO_EMBED_DIR);
// The lazy notes editor bundle (TipTap); embedded the same way.
export const NOTES_EDITOR_OUT = join("dist", ".build", NOTES_EMBED_DIR);
// The release notes (CHANGELOG.md plus changes/) and their images, read by the What's new page and `whatsnew`.
export const WHATSNEW_OUT = join("dist", ".build", WHATSNEW_EMBED_DIR);
// The voice detector's runtime (.mjs, .wasm) and model, copied as they are (src/server/vad.assets.ts).
export const VAD_OUT = join("dist", ".build", VAD_EMBED_DIR);

// The files of the helper app that is signed on the owner's Mac (src/desktop/desktop.install.ts); macOS binaries only.
export const HELPER_OUT = join("dist", ".build", HELPER_EMBED_DIR);
export const HELPER_SRC = join("native", "desktop", "bin");
// The key listener for voice shortcuts (src/server/keys.child.ts); macOS binaries only, as the helper.
export const KEYS_OUT = join("dist", ".build", KEYS_EMBED_DIR);
export const KEYS_SRC = join("native", "keys", "bin");

export const embedsHelper = (target?: Target, platform: string = process.platform) => (target ? target.includes("darwin") : platform === "darwin");

/** Copies the committed Desktop helper to `dir`; a build without it would ship a feature that cannot be turned on. */
export async function writeDesktopHelper(dir: string, src: string = HELPER_SRC): Promise<void> {
  const missing = HELPER_FILES.filter((name) => !existsSync(join(src, name)));
  if (missing.length) throw new Error(`the Desktop helper is missing ${missing.join(", ")} in ${src}; build it on a Mac with "bun run build:desktop"`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const name of HELPER_FILES) await Bun.write(join(dir, name), Bun.file(join(src, name)));
}

/** Copies the committed key listener to `dir`; a build without it would ship voice shortcuts that never work outside the page. */
export async function writeKeysProgram(dir: string, src: string = KEYS_SRC): Promise<void> {
  const missing = KEYS_FILES.filter((name) => !existsSync(join(src, name)));
  if (missing.length) throw new Error(`the key listener is missing ${missing.join(", ")} in ${src}; build it on a Mac with "bun run build:keys"`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const name of KEYS_FILES) await Bun.write(join(dir, name), Bun.file(join(src, name)));
}

/** Writes a bundle to `dir`, each file as .br and .gz only; the one named `plain` is written as it is. */
async function writePacked(dir: string, build: () => Promise<Map<string, Blob>>, plain?: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const [name, blob] of await build()) {
    if (name === plain) await Bun.write(join(dir, name), blob);
    else {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      for (const encoding of Object.keys(SUFFIX) as Encoding[]) await Bun.write(join(dir, name + SUFFIX[encoding]), compress(bytes, encoding));
    }
  }
}

/** Writes the Monaco bundle to `dir` so the binary can embed it (the binary has no node_modules to build it from). */
export async function writeMonaco(dir: string, build: () => Promise<Map<string, Blob>> = buildMonaco): Promise<void> {
  await writePacked(dir, build);
}

/** Writes the dashboard bundle to `dir`: the page as it is, every other file as .br and .gz only. */
export async function writeApp(dir: string, build: () => Promise<Map<string, Blob>> = buildApp): Promise<void> {
  await writePacked(dir, build, APP_PAGE);
}

/** Writes the notes editor bundle to `dir` so the binary can embed it (same reason as Monaco). */
export async function writeNotesEditor(dir: string, build: () => Promise<Map<string, Blob>> = buildNotesEditor): Promise<void> {
  await writePacked(dir, build);
}

/** Copies the voice detector's runtime and model to `dir` so the binary can embed them (src/server/vad.assets.ts). */
export async function writeVad(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const [name, path] of vadSources()) await Bun.write(join(dir, name), Bun.file(path));
}

/** Compiles the CLI, the prebuilt dashboard and Monaco bundles and the release notes into one executable. */
export async function buildBinary(outfile: string, target?: Target): Promise<void> {
  const helper = embedsHelper(target);
  if (helper) {
    await writeDesktopHelper(HELPER_OUT);
    await writeKeysProgram(KEYS_OUT);
  }
  await writeApp(APP_OUT);
  await writeMonaco(MONACO_OUT);
  await writeNotesEditor(NOTES_EDITOR_OUT);
  await writeVad(VAD_OUT);
  writeWhatsnew(WHATSNEW_OUT, process.cwd());
  const result = await Bun.build({
    entrypoints: ["src/cli.ts"],
    minify: true,
    // Keeps every `await import()` in its own chunk. In one file a hook parses the whole CLI on every tool call.
    splitting: true,
    // Bundles React's production build (the CLI renders a few pieces of it) instead of the dev build.
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    compile: {
      outfile,
      ...(target ? { target } : {}),
      assets: [APP_OUT, MONACO_OUT,NOTES_EDITOR_OUT, WHATSNEW_OUT, VAD_OUT, ...(helper ? [HELPER_OUT, KEYS_OUT] : [])],
      // Without these the binary would load .env/bunfig.toml from the user's cwd (RND/03 §1). The other two are off by
      // default in 1.4.2; stated so a Bun upgrade can't turn them on. BUN_BE_BUN and BUN_OPTIONS have no switch (hook.command.form.ts).
      autoloadDotenv: false,
      autoloadBunfig: false,
      autoloadTsconfig: false,
      autoloadPackageJson: false,
    },
  });
  if (!result.success) {
    throw new AggregateError(result.logs, `build failed for ${outfile} (${target ?? "host"})`);
  }
  // A real build always writes outfile; a test that stubs Bun.build to read its options does not, and has nothing to sign.
  if (shouldSign(target) && existsSync(outfile)) await signBuild(outfile);
}

/**
 * `bun run build [target|all] [--out <file>]`. A build never becomes the owner's live hook binary (only `install` and
 * `update` promote one, src/install/live.binary.ts); still, QA builds should use `--out dist/qa/claude-manager` so the
 * checkout's dist/claude-manager stays untouched. `--out` builds one binary (host or the given target).
 */
if (import.meta.main) {
  const argv = Bun.argv.slice(2);
  const outAt = argv.indexOf("--out");
  const out = outAt === -1 ? undefined : argv.splice(outAt, 2)[1];
  if (outAt !== -1 && !out) throw new Error("--out needs a file path");
  const arg = argv[0];
  if (arg && arg !== "all" && !TARGETS.includes(arg as Target)) {
    throw new Error(`unknown target "${arg}"; expected one of: all, ${TARGETS.join(", ")}`);
  }
  if (out && arg === "all") throw new Error("--out builds one binary; it cannot be combined with all");
  const targets: (Target | undefined)[] = arg === "all" ? [...TARGETS] : [arg as Target | undefined];
  for (const target of targets) {
    const suffix = target ? `-${target.replace(/^bun-/, "")}` : "";
    const outfile = out ?? `dist/claude-manager${suffix}${target?.includes("windows") ? ".exe" : ""}`;
    await buildBinary(outfile, target);
    console.log(`built ${outfile}`);
  }
}
