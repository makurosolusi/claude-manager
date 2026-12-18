import { afterEach, describe, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { fetchPeers, joinWithLink } from "../src/web/lib/peers.client.ts";

// T-395 visual QC: the Contacts page prints `couldnt(what, error.message)` in red, so an error message must be sentence-like,
// never "GET /api/session failed (401): Unauthorized". These tests FAIL on purpose until that is fixed.

const RAW = /\b(GET|POST|PUT|PATCH|DELETE) \/api\/\S+ failed \(\d{3}\)/;
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Contacts page error text (QC)", () => {
  test("an unpaired browser on a LAN address (every call 401) gets no raw 'GET /api/session failed (401)'", async () => {
    // Repro: `claude-manager dashboard --host 0.0.0.0`, then open http://<lan-ip>:<port>/#/contacts in a browser that never paired.
    // Observed (screenshot b-731dc1fb-16-...-22-59-454Z): red "Couldn't load contacts. GET /api/session failed (401): Unauthorized. Try again."
    globalThis.fetch = (async () => json(401, { error: "Unauthorized" })) as unknown as typeof fetch;
    const err = await fetchPeers().then(() => null, (e: unknown) => e as Error);
    expect(err).not.toBeNull();
    expect(err!.message).not.toMatch(RAW);
  });

  test("Join with a used or wrong code shows the server's sentence, not 'POST /api/peers/join failed (404)'", async () => {
    // Observed on loopback: "Couldn't join with this code. POST /api/peers/join failed (404): this invite is not valid: ... Try again."
    globalThis.fetch = (async (url: string | URL | Request) => String(url).includes("/api/session")
      ? json(200, { token: "t", etag: "e" })
      : json(404, { error: "this invite is not valid: it was used, it expired, or the link is wrong", code: "not_found" })) as unknown as typeof fetch;
    const err = await joinWithLink("cm-link:AAAAAAAAAAAAAAAA-BBBBBBBBBBBBBBBB").then(() => null, (e: unknown) => e as Error);
    expect(err).not.toBeNull();
    expect(err!.message).not.toMatch(RAW);
  });
});
