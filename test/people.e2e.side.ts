import { appDir } from "../src/app.paths.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { kickPeople } from "../src/people/people.host.ts";
import { startPeers } from "../src/peers/peers.host.ts";
import { allowlists, markActor } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { peersApiDeps } from "../src/server/peers.api.ts";

// One computer of people.e2e.test.ts, in its own process and HOME: the host's peers and chat loops, the host socket with the one verb
// the page's routes call, and the dashboard's API on a free local port, which it prints. Without managers, sound or notices.

const url = process.env.E2E_RELAY!, token = process.env.E2E_TOKEN!;
const dir = appDir();
const log = (line: string) => console.error(line);

peersApiDeps.ctx = () => ({ dir, url });
startPeers({ dir, url, log });
await serveHost({ handlers: { "people.kick": () => ({ ran: kickPeople() }) }, log }).ready;

const server = Bun.serve({
  port: 0, hostname: "127.0.0.1",
  fetch(req, self) {
    const port = self.port!;
    const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", port);
    if (req.headers.has("x-test-agent")) markActor(req, "manager:abc"); // as a request an agent makes through the app or MCP
    return gatedFetch((r) => handleRequest(r, null as never, port, undefined, { readOnly: false, token, access }) ?? new Response("Not Found", { status: 404 }), access)(req, self);
  },
});
console.log(server.port);
