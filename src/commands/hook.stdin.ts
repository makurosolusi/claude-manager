/** Stdin larger than this is denied, never let through unchecked: 16 MB still fits a large legitimate Write. */
export const HOOK_STDIN_MAX_BYTES = 16 * 1024 * 1024;
/** PreToolUse reason for an input over the cap (it can't be checked, so it never runs). */
export const TOO_LARGE_REASON = "claude-manager: hook input too large to check; denied";

/** Stdin over HOOK_STDIN_MAX_BYTES: the callers deny instead of failing open. */
export class StdinTooLargeError extends Error {
  override name = "StdinTooLargeError";
}

/** Reads at most max+1 bytes of stdin (default HOOK_STDIN_MAX_BYTES) and throws StdinTooLargeError when the input is over it. */
export async function readStdin(max = HOOK_STDIN_MAX_BYTES): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = Bun.stdin.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new StdinTooLargeError(`stdin exceeds ${max} bytes`);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined); // already closed or discarded: nothing left to release
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Reads stdin and parses it as one JSON object; throws (TypeError) on anything else. */
export async function readStdinObject(): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await readStdin());
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
  return parsed as Record<string, unknown>;
}
