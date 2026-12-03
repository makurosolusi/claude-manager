import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { monacoHandler, MONACO_ENTRY, MONACO_PREFIX } from "../src/server/monaco.assets.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { BASE, PORT, RW } from "./claude.fixture.ts";

// test-only: a tiny stand-in for the prebuilt bundle folder the compiled binary embeds.
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-monaco-"));
  writeFileSync(join(dir, "workspace.monaco.js"), "export const x = 1;");
  writeFileSync(join(dir, "chunk-1a2b3c4d.js"), "export const y = 2;");
  writeFileSync(join(dir, "LICENSE.txt"), "MIT License");
  writeFileSync(join(dir, "ThirdPartyNotices.txt"), "notices");
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "inner.js"), "x");
  writeFileSync(join(dir, ".hidden"), "x");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const serve = (name: string) => monacoHandler(dir)(new Request(`${BASE}${MONACO_PREFIX}${name}`));

describe("monacoHandler", () => {
  test("serves entries with no-cache and hashed chunks for a year", async () => {
    const entry = await serve("workspace.monaco.js");
    expect([entry.status, entry.headers.get("cache-control"), await entry.text()]).toEqual([200, "no-cache", "export const x = 1;"]);
    expect(entry.headers.get("content-type")).toContain("javascript");
    const chunk = await serve("chunk-1a2b3c4d.js");
    expect(chunk.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  test("serves the licence and the third-party notices", async () => {
    expect(await (await serve("LICENSE.txt")).text()).toBe("MIT License");
    expect(await (await serve("ThirdPartyNotices.txt")).text()).toBe("notices");
  });

  test("unsafe or unknown names are 404, never a path lookup", async () => {
    for (const name of ["..%2F..%2Fetc%2Fpasswd", "../x", "sub/inner.js", ".hidden", "%2e%2e/x", "a b.js", "", "missing.js", "x.js%00"]) {
      expect([name, (await serve(name)).status]).toEqual([name, 404]);
    }
  });
});

// The web track's entry lands in a parallel branch; until it is merged the in-process build has nothing to bundle.
const entryPresent = existsSync(fileURLToPath(import.meta.resolve(MONACO_ENTRY)));

describe("dashboard route", () => {
  test.skipIf(!entryPresent)("a foreign Host is 403; a local one gets the real bundle built from node_modules, including LICENSE.txt", async () => {
    const evil = handleRequest(new Request(`${BASE}/assets/monaco/LICENSE.txt`, { headers: { host: "evil.example:5761" } }), undefined as never, PORT, undefined, RW);
    expect(((await evil) as Response).status).toBe(403);
    const lic = (await handleRequest(new Request(`${BASE}/assets/monaco/LICENSE.txt`), undefined as never, PORT, undefined, RW)) as Response;
    expect(lic.status).toBe(200);
    expect(await lic.text()).toContain("MIT License");
    const worker = (await handleRequest(new Request(`${BASE}/assets/monaco/editor.worker.js`), undefined as never, PORT, undefined, RW)) as Response;
    expect(worker.status).toBe(200);
    expect(worker.headers.get("content-type")).toContain("javascript");
  }, 60_000);
});
