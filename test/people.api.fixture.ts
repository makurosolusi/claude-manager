import type { Database } from "bun:sqlite";
import { afterEach, beforeEach } from "bun:test";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { openPeersDb } from "../src/peers/peers.db.ts";
import { openPeopleDb } from "../src/people/people.db.ts";
import { storeIncoming } from "../src/people/people.store.ts";
import { FILE_NAME_HEADER } from "../src/people/people.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { permissionTarget } from "../src/server/browser.permissions.api.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { DEVICE_COOKIE } from "../src/server/devices.store.ts";
import { peopleApiDeps } from "../src/server/people.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { LAN, LAN_SESSION, LOOP, PORT, server, WRITE_HEADERS } from "./managers.api.fixture.ts";

// Shared by the tests of /api/people-chat: requests through the same gate and guards as the dashboard. No relay, no network.

export const BASE = "/api/people-chat";
const HOST = `127.0.0.1:${PORT}`; // only in headers: nothing listens
export const PHONE_IP = "192.168.1.30";
export const [NABILA, BUDI, STRANGER] = ["N".repeat(16), "B".repeat(16), "S".repeat(16)] as const;
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
/** `kicks`: how often the sender was woken. */
export const seen = { kicks: 0 };

function withDb<T>(open: () => Database, fn: (db: Database) => T): T {
  const db = open();
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
export const people = <T>(fn: (db: Database) => T): T => withDb(() => openPeopleDb(), fn);
export const peers = <T>(fn: (db: Database) => T): T => withDb(() => openPeersDb(), fn);
export const link = (deviceId: string, name: string, over: object = {}) => peers((db) => saveContact(db, { deviceId, name, signPub: "s", boxPub: "b", trust: "contact", ...over }));
export const arrive = (device: string, id: string, text: string, at = Date.now()) => people((db) => storeIncoming(db, device, { id, opk: 0, content: { t: "msg", at, n: 0, text } }, Date.now()));

/** Call once per test file, after `useTempHome`: Nabila is linked and online. */
export function usePeopleApi(): void {
  const real = { ...peopleApiDeps };
  beforeEach(() => {
    seen.kicks = 0;
    Object.assign(peopleApiDeps, { free: () => 100 * 1024 ** 3, kick: async () => void seen.kicks++ });
    link(NABILA, "Nabila", { lastSeen: Date.now() });
  });
  afterEach(() => {
    setPrivacy(false);
    permissionTarget.watch = null;
    Object.assign(peopleApiDeps, real);
  });
}

/** `lan`: the cookie of a paired device, on the home network. */
export interface Opts { json?: unknown; raw?: Uint8Array | ReadableStream; headers?: Record<string, string>; agent?: boolean; lan?: string; session?: typeof LOOP }
export async function ask(method: string, path: string, o: Opts = {}): Promise<{ status: number; body: any; res: Response }> {
  const host = o.lan ? `${LAN}:${PORT}` : HOST;
  const body = o.raw ?? (o.json === undefined ? undefined : JSON.stringify(o.json));
  const req = new Request(`http://${host}${BASE}${path}`, {
    method, body: body as BodyInit,
    headers: { ...WRITE_HEADERS, host, origin: `http://${host}`, ...(o.lan ? { cookie: `${DEVICE_COOKIE}=${o.lan}` } : {}), ...o.headers },
  });
  if (o.agent) markActor(req, "manager:abc");
  const session = o.session ?? (o.lan ? LAN_SESSION : LOOP);
  const res = await gatedFetch((r) => handleRequest(r, null as never, PORT, undefined, session) ?? new Response("Not Found", { status: 404 }), session.access!)(req, server(o.lan ? PHONE_IP : "127.0.0.1"));
  return { status: res.status, res, body: res.headers.get("content-type")?.startsWith("application/json") ? await res.clone().json() : null };
}
export const send = (device: string, json: object) => ask("POST", `/${device}/send`, { json });
export const upload = (name: string, raw: Uint8Array = PNG, headers: Record<string, string> = {}) => ask("POST", "/files", { raw, headers: { "content-type": "application/octet-stream", [FILE_NAME_HEADER]: encodeURIComponent(name), ...headers } });
export const refused = (r: { status: number; body: any }) => [r.status, r.body?.code];
