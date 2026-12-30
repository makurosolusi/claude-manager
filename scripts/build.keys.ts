import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `bun run build:keys` (macOS only): compiles the key listener (native/keys/*.swift) into native/keys/bin, which is committed
// because Linux cannot compile Swift. Plan: docs/plans/voice-shortcuts-outside-t2496.md.

export const KEYS_SRC = join(import.meta.dir, "..", "native", "keys");
export const KEYS_BIN = join(KEYS_SRC, "bin");

const ARCHES = ["arm64", "x86_64"] as const;
const MIN_MACOS = "13.0";
const IDENTIFIER = "com.makuro.claude-manager.keys";
const EXECUTABLE = "keys";
const SWIFT_FLAGS = ["-Osize", "-wmo", "-swift-version", "5", "-module-name", "keys"];

const sources = (): string[] => readdirSync(KEYS_SRC).filter((name) => name.endsWith(".swift")).sort();

/** What the committed files were built from: the first 12 hex digits of a SHA-256 over the sources and flags. */
export function keysVersion(): string {
  const hash = createHash("sha256");
  for (const name of sources()) hash.update(`${name}\0`).update(readFileSync(join(KEYS_SRC, name))).update("\0");
  return hash.update(JSON.stringify([ARCHES, MIN_MACOS, SWIFT_FLAGS, IDENTIFIER])).digest("hex").slice(0, 12);
}

function run(argv: string[]): void {
  const p = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${argv.slice(0, 2).join(" ")} failed (exit ${p.exitCode}): ${`${p.stdout}\n${p.stderr}`.trim()}`);
}

/** Builds every committed file into a new folder first, so a failed build leaves the old ones alone. */
export async function buildKeys(bin: string = KEYS_BIN): Promise<string> {
  if (process.platform !== "darwin") throw new Error("build:keys compiles Swift and needs macOS (xcrun swiftc, lipo, codesign)");
  const work = mkdtempSync(join(tmpdir(), "cm-build-keys-"));
  try {
    const next = join(work, "bin"), version = keysVersion(), program = join(next, EXECUTABLE);
    mkdirSync(next);
    for (const arch of ARCHES) {
      run(["xcrun", "swiftc", ...SWIFT_FLAGS, "-suppress-warnings", "-target", `${arch}-apple-macos${MIN_MACOS}`, "-o", join(work, arch), ...sources().map((name) => join(KEYS_SRC, name))]);
      run(["xcrun", "strip", join(work, arch)]);
    }
    run(["xcrun", "lipo", "-create", ...ARCHES.map((arch) => join(work, arch)), "-output", program]);
    run(["codesign", "--force", "--sign", "-", "--identifier", IDENTIFIER, program]); // ad hoc: each Mac signs its own copy
    await Bun.write(join(next, "version"), `${version}\n`);
    await Bun.write(join(next, "binary.sha256"), `${createHash("sha256").update(readFileSync(program)).digest("hex")}\n`);
    mkdirSync(bin, { recursive: true });
    for (const name of readdirSync(next)) {
      rmSync(join(bin, name), { force: true }); // macOS kills a signed program that was overwritten in place
      copyFileSync(join(next, name), join(bin, name));
    }
    return version;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) console.log(`built the key listener ${await buildKeys()} in ${KEYS_BIN}`);
