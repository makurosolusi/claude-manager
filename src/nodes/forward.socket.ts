import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { nodesDir } from "./nodes.paths.ts";

// The private unix socket each forward's ssh listens on: the engine's proxy owns the laptop port and connects to this file.

/** Longest socket path ssh and the OS accept: macOS keeps 104 bytes for sun_path, one of them the NUL. */
export const SOCKET_PATH_MAX = 103;

/** Directory of the forward sockets; owner-only (0700), so no other local user can reach a forward behind the proxy. */
export const forwardDir = (): string => join(nodesDir(), "fwd");

/** The socket file of the forward on laptop port `localPort`. */
export const forwardSocket = (localPort: number): string => join(forwardDir(), `${localPort}.sock`);

/** Deletes the socket file of a forward that was removed or moved to another laptop port (nothing listens there any more). */
export const removeForwardSocket = (localPort: number): void => rmSync(forwardSocket(localPort), { force: true });

/**
 * Makes the socket directory (0700 even if it existed with other bits), removes a stale socket file left by a killed ssh and returns the
 * path ssh should listen on. Throws a plain-words Error when the path is too long for a unix socket or holds a `:` (ssh -L's separator).
 */
export function prepareForwardSocket(localPort: number): string {
  const path = forwardSocket(localPort);
  const bytes = Buffer.byteLength(path);
  if (bytes > SOCKET_PATH_MAX) throw new Error(`forward socket path is ${bytes} bytes, over the ${SOCKET_PATH_MAX} a unix socket allows: ${path}; use a shorter CLAUDE_MANAGER_HOME`);
  if (path.includes(":")) throw new Error(`forward socket path may not contain ":": ${path}; use another CLAUDE_MANAGER_HOME`);
  const dir = forwardDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  rmSync(path, { force: true });
  return path;
}
