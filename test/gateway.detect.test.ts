import { test, expect, afterAll } from "bun:test";
import { detectApi } from "../src/gateway/gateway.detect";
import { listModels } from "../src/gateway/gateway.models";

const list = (ids: string[]) => Response.json({ object: "list", data: ids.map((id) => ({ id })) });
const servers: ReturnType<typeof Bun.serve>[] = [];
const serve = (fetch: (r: Request) => Response | Promise<Response>) => {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch });
  servers.push(s);
  return `http://127.0.0.1:${s.port}`;
};
afterAll(() => servers.forEach((s) => s.stop(true)));

test("anthropic-shaped: 400 with an error body", async () => {
  const url = serve((r) =>
    new URL(r.url).pathname === "/v1/messages"
      ? Response.json({ type: "error", error: { type: "invalid_request_error", message: "x" } }, { status: 400 })
      : new Response("no", { status: 404 }),
  );
  const r = await detectApi(url + "/", "k");
  expect(r.api).toBe("anthropic");
  expect(r.baseUrl).toBe(url);
  expect([r.models, r.suggested]).toEqual([[], {}]);
});

test("anthropic-shaped with an Anthropic-style /v1/models: ids offered, nothing suggested (an empty map stays direct)", async () => {
  const url = serve((r) => {
    const path = new URL(r.url).pathname;
    if (path === "/api/anthropic/v1/messages") return Response.json({ type: "error", error: { type: "authentication_error", message: "x" } }, { status: 401 });
    if (path === "/api/anthropic/v1/models") return Response.json({ data: [{ type: "model", id: "glm-5" }, { type: "model", id: "glm-4.5-air" }], has_more: false });
    return new Response("no", { status: 404 });
  });
  const r = await detectApi(`${url}/api/anthropic`, "k");
  expect(r).toMatchObject({ api: "anthropic", baseUrl: `${url}/api/anthropic`, models: ["glm-5", "glm-4.5-air"], suggested: {} });
  expect(r.message).toContain("2 models");
});

test("openai-shaped: 404 on messages, list on /v1/models, base normalised", async () => {
  const url = serve((r) =>
    new URL(r.url).pathname === "/v1/models" ? list(["gpt-5.5", "gpt-5.4-mini"]) : new Response("no", { status: 404 }),
  );
  const r = await detectApi(url, "k");
  expect(r.api).toBe("openai");
  expect(r.baseUrl).toBe(`${url}/v1`);
  expect(r.models).toEqual(["gpt-5.5", "gpt-5.4-mini"]);
  expect(r.suggested.haiku).toBe("gpt-5.4-mini");
  expect((await listModels(url, "k")).length).toBe(2);
});

test("openai-shaped with /models at the given base", async () => {
  const url = serve((r) => (new URL(r.url).pathname === "/models" ? list(["m-1"]) : new Response("no", { status: 404 })));
  const r = await detectApi(url, "k");
  expect(r.api).toBe("openai");
  expect(r.baseUrl).toBe(url);
});

test("unknown server gives null", async () => {
  const url = serve(() => new Response("<html>hi</html>", { status: 200 }));
  const r = await detectApi(url, "k", { timeoutMs: 1000 });
  expect(r.api).toBeNull();
  expect(r.message).toContain("Could not tell");
  await expect(listModels(url, "k")).rejects.toThrow();
});

test("unreachable server gives null", async () => {
  const r = await detectApi("http://127.0.0.1:1", "k", { timeoutMs: 500 });
  expect(r.api).toBeNull();
});
