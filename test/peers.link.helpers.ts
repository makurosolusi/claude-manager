import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeServer } from "../feedback-server/test/helpers.ts";
import { openPeersDb } from "../src/peers/peers.db.ts";
import { renameDevice } from "../src/peers/peers.identity.ts";
import type { PeersCtx } from "../src/peers/peers.relay.ts";

// Two (or more) devices in one process, each with its own temp app dir, talking to a real feedback-server app on a free local port.

export interface Relay { url: string; server: ReturnType<typeof makeServer>; close(): void }

/** The feedback server's own app (as its tests build it) served on a free high port of this machine. */
export function startRelay(): Relay {
  const server = makeServer();
  const http = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => server.app.handle(req) });
  return { url: `http://127.0.0.1:${http.port}`, server, close: () => { void http.stop(true); server.close(); } };
}

/** A server that has no /v1/peers, as feedback servers older than 0.6.0: every route is a bare 404. */
export function startOldServer(): { url: string; close(): void } {
  const http = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("NOT_FOUND", { status: 404 }) });
  return { url: `http://127.0.0.1:${http.port}`, close: () => void http.stop(true) };
}

export interface Device { ctx: PeersCtx; dir: string; db: ReturnType<typeof openPeersDb>; name: string }

/** A device with its own app dir and peers database, pointed at `url`. */
export async function makeDevice(name: string, url: string, dirs: string[], log?: (l: string) => void): Promise<Device> {
  const dir = mkdtempSync(join(tmpdir(), `peers-${name}-`));
  dirs.push(dir);
  await renameDevice(name, dir);
  return { ctx: { dir, url, ...(log ? { log } : {}) }, dir, db: openPeersDb(dir), name };
}

export const cleanDirs = (dirs: string[]): void => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); };
