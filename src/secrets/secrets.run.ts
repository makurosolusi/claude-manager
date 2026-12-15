import { CliError } from "../cli.error.ts";

/** Hex of a value, as `security -X` takes it; also a form the value must never appear in. */
export const toHex = (value: string): string => Buffer.from(value, "utf8").toString("hex");

/** Removes the value and its hex form from text that may be shown (a tool's error output). */
export const scrub = (text: string, value: string): string => text.split(value).join("***").split(toHex(value)).join("***");

/** `killed`: it was stopped by a signal (past `timeoutMs`), so `code` means nothing. */
export interface Ran { code: number; out: string; err: string; killed?: boolean }

/**
 * Runs a program with `stdin` as its only input; the value travels there, never in `cmd`. A missing program is a CliError.
 * With `timeoutMs` the program is killed once it runs longer.
 */
export async function runTool(cmd: string[], stdin = "", timeoutMs?: number): Promise<Ran> {
  try {
    const p = Bun.spawn(cmd, { stdin: Buffer.from(stdin), stdout: "pipe", stderr: "pipe", env: process.env, ...(timeoutMs ? { timeout: timeoutMs } : {}) }); // env is explicit: Bun looks the program up on the PATH given here
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out, err, ...(p.signalCode ? { killed: true } : {}) };
  } catch (err) {
    throw new CliError(`secret: cannot run ${cmd[0]}: ${(err as Error).message}`, 1, "server");
  }
}
