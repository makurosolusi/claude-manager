import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { labelAccepted } from "../src/nodes/remotes.label.sync.ts";
import { addHostLabel } from "../src/nodes/remotes.names.ts";
import { allowlists, checkAccess } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { useTempHome } from "./test.home.ts";

// The laptop's label check against a real dashboard Host guard: the remote end of a tunnel (needs a local socket).

useTempHome();

const NO_DB = null as unknown as Database; // test-only: the guard answers before any route touches the db

describe("labelAccepted over a tunnel", () => {
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(req, srv) {
        const port = srv.port!;
        checkAccess(req, srv.requestIP(req)?.address ?? "", allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", port), () => false);
        return handleRequest(req, NO_DB, port) ?? new Response("Not Found", { status: 404 });
      },
    });
  });
  afterAll(() => server.stop(true));

  test("a label the remote does not know is refused (403 forbidden host); once `nodes label` ran it is accepted", async () => {
    expect(await labelAccepted(server.port!, "office")).toBe(false);
    addHostLabel("office");
    expect(await labelAccepted(server.port!, "office")).toBe(true);
  });

  test("no answer is unknown, not refused", async () => {
    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = closed.port!;
    closed.stop(true);
    expect(await labelAccepted(port, "office")).toBeNull();
  });
});
