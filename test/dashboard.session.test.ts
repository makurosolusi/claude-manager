import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { allowlists, checkAccess } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";

const PORT = 5757; // test-only
const TUNNEL_PORT = 6123; // test-only: the laptop end of an ssh tunnel
const NO_DB = null as unknown as Database; // test-only: /api/session never reads the db
const session = { readOnly: false, token: "t".repeat(64) }; // test-only

const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT);

async function ask(host: string, headers: Record<string, string> = {}) {
  const req = new Request(`http://${host}/api/session`, { headers: { host, ...headers } });
  checkAccess(req, "127.0.0.1", access, () => false); // records the TCP peer, as the server's gate does
  const res = await handleRequest(req, NO_DB, PORT, undefined, session);
  return { status: res!.status, body: (await (res as Response).json()) as Record<string, unknown> };
}

describe("GET /api/session place flags", () => {
  test("the owner's own browser is local and not a tunnel", async () => {
    const r = await ask(`127.0.0.1:${PORT}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ write: true, local: true, tunnel: false });
  });

  test("a browser through an ssh tunnel (loopback host on another port) is a tunnel and not local", async () => {
    const r = await ask(`127.0.0.1:${TUNNEL_PORT}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ local: false, tunnel: true });
  });

  test("a proxy header makes it neither local nor a tunnel", async () => {
    const r = await ask(`127.0.0.1:${PORT}`, { "x-forwarded-for": "203.0.113.9" });
    expect(r.body).toMatchObject({ local: false, tunnel: false });
  });

  test("an old client still reads write and token", async () => {
    expect(await ask(`127.0.0.1:${PORT}`)).toMatchObject({ body: { write: true, token: session.token } });
  });
});
