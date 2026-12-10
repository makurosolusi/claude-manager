import { CliError } from "../cli.error.ts";
import { Redactor } from "./secrets.redact.ts";

export interface ExecOpts {
  /** Env var that carries the value, or null to pipe it to the child's stdin. */
  env: string | null;
  out?: (bytes: Buffer) => void;
  err?: (bytes: Buffer) => void;
}

/** Copies a child's stream through a redactor, chunk by chunk, as bytes. */
async function pump(stream: ReadableStream<Uint8Array>, value: string, write: (b: Buffer) => void): Promise<void> {
  const red = new Redactor(value);
  for await (const chunk of stream) {
    const bytes = red.push(chunk);
    if (bytes.length) write(bytes);
  }
  const tail = red.flush();
  if (tail.length) write(tail);
}

/** Runs `cmd` with the value in an env var or on stdin; its stdout and stderr have the value replaced by `***`. Returns its exit code. */
export async function execWithSecret(value: string, cmd: string[], o: ExecOpts): Promise<number> {
  const out = o.out ?? ((b: Buffer) => void process.stdout.write(b));
  const err = o.err ?? ((b: Buffer) => void process.stderr.write(b));
  let child;
  try {
    child = Bun.spawn(cmd, {
      stdin: o.env === null ? Buffer.from(value) : "inherit", stdout: "pipe", stderr: "pipe",
      env: o.env === null ? process.env : { ...process.env, [o.env]: value },
    });
  } catch (e) {
    throw new CliError(`secret exec: cannot run ${cmd[0]}: ${(e as Error).message}`, 127);
  }
  const [, , code] = await Promise.all([pump(child.stdout, value, out), pump(child.stderr, value, err), child.exited]);
  return code;
}
