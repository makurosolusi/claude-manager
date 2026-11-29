import { rename, rm } from "node:fs/promises";
import { CliError } from "../cli.error.ts";

/** Reads a JSON file; undefined when missing, CliError when malformed. */
export async function readJson<T>(path: string): Promise<T | undefined> {
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  const text = await file.text();
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    // CliError takes no options; cause is set the standard way so the parse error stays inspectable.
    throw Object.assign(new CliError(`invalid JSON in ${path}: ${(err as Error).message}`), { cause: err });
  }
}

/**
 * Atomic write: tmp file in the same dir, then rename, so readers never see a half-written file. The tmp name is
 * unique per call: two writes of one path in flight in the same process must not share (and delete) one tmp file.
 */
export async function writeJson(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await Bun.write(tmp, `${JSON.stringify(data, null, 2)}\n`);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}

export function sha256(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}
