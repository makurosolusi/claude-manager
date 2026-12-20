import { randomBytes, timingSafeEqual } from "node:crypto";
import { readList } from "../claude/connection.store.ts";
import type { ConnEntry, ConnList } from "../claude/connections.types.ts";
import type { AnthropicErrorType } from "./gateway.types.ts";
import { countTokens, listModels } from "./gateway.local.ts";
import { passthrough } from "./gateway.passthrough.ts";
import { forward, newMemory } from "./gateway.upstream.ts";

// The local provider gateway (plan §4 and §5): one lazy `Bun.serve` per process that spawns `claude`, bound to
// 127.0.0.1 only. A child routed here gets `/c/<entryId>` as its base URL and a per-process secret as its token; the
// real key stays in the list file and this process. The list is read on every request, so a replaced token or an
// edited model map applies at the next request.

const LOOPBACK = "127.0.0.1";
const SECRET_BYTES = 32;
const ROUTE = /^\/c\/([^/]+)\/v1\/(messages|messages\/count_tokens|models)$/;

export interface GatewayDeps { list?: () => ConnList; fetch?: typeof fetch }
export interface Gateway {
  /** The base URL a child routed through `entryId` gets. */
  url(entryId: string): string;
  secret: string;
  hostname: string;
  port: number;
  stop(): void;
}

/** An Anthropic-type token entry with a saved model map: its requests go through the passthrough, which maps `model`. */
export const mapsModels = (e: ConnEntry): boolean => e.kind === "token" && e.api !== "openai" && !!e.models && Object.keys(e.models).length > 0;

/** Token entries with `api: "openai"` (translated) or with a model map (passed through) go through the gateway; the rest connect directly. */
export const routed = (e: ConnEntry): boolean => (e.kind === "token" && e.api === "openai") || mapsModels(e);

function err(status: number, type: AnthropicErrorType, message: string): Response {
  return Response.json({ type: "error", error: { type, message } }, { status });
}

function sameSecret(given: string, secret: Buffer): boolean {
  const b = Buffer.from(given);
  return b.length === secret.length && timingSafeEqual(b, secret);
}

function presented(req: Request): string {
  const auth = req.headers.get("authorization") ?? "";
  return auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : req.headers.get("x-api-key") ?? "";
}

function start(deps: GatewayDeps): Gateway {
  const list = deps.list ?? readList;
  const f = deps.fetch ?? fetch;
  const secret = randomBytes(SECRET_BYTES).toString("hex");
  const secretBuf = Buffer.from(secret);
  const mem = newMemory();
  let hosts: Set<string> = new Set();
  const server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,
    idleTimeout: 0, // a non-streamed answer may take minutes; the child's own timeout governs
    async fetch(req) {
      // Browser CSRF and DNS rebinding: no Origin, and only the loopback names this port answers on.
      if (req.headers.has("origin") || !hosts.has(req.headers.get("host") ?? "")) return err(403, "permission_error", "Request refused by the local gateway");
      const path = new URL(req.url).pathname;
      if (req.method === "HEAD" && path === "/api/hello") return new Response(null, { status: 200 });
      if (!sameSecret(presented(req), secretBuf)) return err(401, "authentication_error", "Missing or wrong local gateway token");
      const m = ROUTE.exec(path);
      const isModels = m?.[2] === "models";
      if (!m || req.method !== (isModels ? "GET" : "POST")) return err(404, "not_found_error", "Not found");
      const entry = list().entries.find((e) => e.id === decodeURIComponent(m[1]!));
      if (!entry || !routed(entry) || !entry.baseUrl || !entry.token) return err(404, "not_found_error", "No routed connection with this id");
      if (isModels) return Response.json(await listModels(entry, { fetch: f, signal: req.signal, mem }));
      if (mapsModels(entry)) return passthrough(entry, req, `/v1/${m[2]}`, f);
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return err(400, "invalid_request_error", "Request body is not JSON");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return err(400, "invalid_request_error", "Request body is not an object");
      if (m[2] === "messages/count_tokens") return Response.json(countTokens(body as Parameters<typeof countTokens>[0]));
      return forward(entry, body as Parameters<typeof forward>[1], { fetch: f, signal: req.signal, mem });
    },
  });
  server.unref();
  const port = server.port!;
  hosts = new Set([`${LOOPBACK}:${port}`, `localhost:${port}`]);
  return {
    url: (entryId) => `http://${LOOPBACK}:${port}/c/${encodeURIComponent(entryId)}`,
    secret,
    hostname: server.hostname ?? LOOPBACK,
    port,
    stop: () => void server.stop(true),
  };
}

let current: Gateway | null = null;

/** This process's gateway, started on first use; `deps` apply only to that first start (tests). */
export function gateway(deps: GatewayDeps = {}): Gateway {
  current ??= start(deps);
  return current;
}

/** Test hook: stops the gateway so the next `gateway()` starts a fresh one. */
export function resetGateway(): void {
  current?.stop();
  current = null;
}
