import { maskText } from "./secret.mask.ts";

// What the plugin CLI printed on stderr, reduced to a short masked tail for an error message (stderr can echo env values).

const RAW_TAIL_BYTES = 4096;
const MAX_TAIL_CHARS = 200;
/** The CLI doesn't know `--json` (or another option we pass): the only case where "update Claude Code" is the right advice. */
const UNKNOWN_OPTION_RE = /unknown (?:option|argument)|unrecognized (?:option|argument)|(?:invalid|bad) option/i;

/** Reads a stream to its end, keeping only the last `max` bytes decoded as text; never holds more than that. */
export async function readTail(stream: ReadableStream<Uint8Array>, max = RAW_TAIL_BYTES): Promise<string> {
  let kept = Buffer.alloc(0);
  for await (const chunk of stream) kept = Buffer.concat([kept, chunk]).subarray(-max);
  return kept.toString("utf8");
}

/** At most 200 chars of the end of `stderr`, secrets masked first so a cut can't split one, newlines folded to spaces. */
export function stderrTail(stderr: string | undefined): string {
  const folded = maskText((stderr ?? "").slice(-RAW_TAIL_BYTES)).text.replace(/\s+/g, " ").trim();
  return folded.slice(-MAX_TAIL_CHARS);
}

/** The reason for a non-zero exit with no JSON: the "needs a newer CLI" text only for an unknown option, else the exit code and stderr tail. */
export function cliFailure(res: { code: number | null; stdout: string; stderr?: string }, oldCli: string): string {
  const tail = stderrTail(res.stderr);
  const old = UNKNOWN_OPTION_RE.test(res.stderr ?? "") || UNKNOWN_OPTION_RE.test(res.stdout);
  const head = old ? oldCli : `claude exited with code ${res.code ?? "?"}`;
  return tail ? `${head}: ${tail}` : head;
}
