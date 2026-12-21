import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vadHandler, vadSources, VAD_PREFIX } from "../src/server/vad.assets.ts";
import { VAD_FILES } from "../src/web/lib/vad.silero.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { BASE, PORT, RW } from "./claude.fixture.ts";

const get = (name: string, headers: Record<string, string> = {}) =>
  handleRequest(new Request(`${BASE}${VAD_PREFIX}${name}`, { headers }), undefined as never, PORT, undefined, RW) as Promise<Response>;

describe("voice detector assets (T-886)", () => {
  test("the dashboard serves the runtime, its WebAssembly and the model from node_modules, with their types", async () => {
    const want = { [VAD_FILES.ort]: "text/javascript", [VAD_FILES.wasm]: "application/wasm", [VAD_FILES.model]: "application/octet-stream" };
    for (const [name, type] of Object.entries(want)) {
      const res = await get(name);
      expect([name, res.status, res.headers.get("content-type")?.split(";")[0], res.headers.get("cache-control")]).toEqual([name, 200, type, "no-cache"]);
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(bytes.length).toBe(Bun.file(vadSources().get(name)!).size);
    }
  });

  test("the WebAssembly is a real wasm module", async () => {
    const head = new Uint8Array(await (await get(VAD_FILES.wasm)).arrayBuffer()).slice(0, 4);
    expect([...head]).toEqual([0x00, 0x61, 0x73, 0x6d]);
  });

  test("an unchanged file is a 304; other names are 404, never a path lookup", async () => {
    const first = await get(VAD_FILES.model);
    const again = await get(VAD_FILES.model, { "if-modified-since": first.headers.get("last-modified")! });
    expect(again.status).toBe(304);
    const direct = (name: string) => vadHandler(null)(new Request(`${BASE}${VAD_PREFIX}${name}`));
    for (const name of ["..%2Fpackage.json", "%2e%2e/x", "silero_vad_legacy.onnx", "ort.min.mjs", "sub/ort.wasm.bundle.min.mjs", ""]) {
      expect([name, (await direct(name)).status]).toEqual([name, 404]);
    }
  });

  test("a foreign Host is refused", async () => {
    expect((await get(VAD_FILES.model, { host: "evil.example:5761" })).status).toBe(403);
  });

  test("the compiled binary's embedded copy is served from its folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-vad-")); // test-only: a stand-in for the embedded folder
    try {
      writeFileSync(join(dir, VAD_FILES.model), "model");
      const serve = (name: string) => vadHandler(dir)(new Request(`${BASE}${VAD_PREFIX}${name}`));
      expect(await (await serve(VAD_FILES.model)).text()).toBe("model");
      expect((await serve(VAD_FILES.wasm)).status).toBe(404); // missing from the folder
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
