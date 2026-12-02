import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkInstalled, fetchVerifiedVersion, refreshCatalogue } from "../src/market/market.client.ts";
import { installId, marketDir, readBlob, readCatalogue, writeBlob } from "../src/market/market.cache.ts";
import { addMarketEntry, findMarket, listMarkets, removeMarketEntry } from "../src/market/market.config.ts";
import { MarketError } from "../src/market/market.types.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { fakeMarket, json, MARKET_URL, pinned, readJsonFixture } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const fixedNow = () => new Date("2026-08-01T12:00:00Z");

describe("catalogue cache", () => {
  test("a refresh stores the verified index and sends the install id", async () => {
    const fake = fakeMarket();
    const r = await refreshCatalogue(pinned(), { fetchFn: fake.fetchFn, now: fixedNow });
    expect(r.stale).toBe(false);
    expect(r.catalogue.agents["acme/code-reviewer"]?.latestVersion).toBe("1.0.0");
    expect(r.catalogue.fetchedAt).toBe("2026-08-01T12:00:00.000Z");
    expect(await readCatalogue(MARKET_URL)).toEqual(r.catalogue);
    const id = await installId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(await installId()).toBe(id);
    expect(fake.calls.every((c) => c.headers.get("x-install-id") === id)).toBe(true);
  });

  test("a second refresh asks with the stored etag; a 304 keeps the cache and moves fetchedAt", async () => {
    const fake = fakeMarket();
    const first = await refreshCatalogue(pinned(), { fetchFn: fake.fetchFn, now: fixedNow });
    fake.override["GET /v1/index"] = new Response(null, { status: 304 });
    const later = () => new Date("2026-08-01T18:00:00Z");
    const second = await refreshCatalogue(pinned(), { fetchFn: fake.fetchFn, now: later });
    const call = fake.calls.filter((c) => c.key.startsWith("GET /v1/index")).at(-1)!;
    expect(call.key).toBe(`GET /v1/index?since=${encodeURIComponent(first.catalogue.etag)}`);
    expect(call.headers.get("if-none-match")).toBe(first.catalogue.etag);
    expect(second.stale).toBe(false);
    expect(second.catalogue).toEqual({ ...first.catalogue, fetchedAt: "2026-08-01T18:00:00.000Z" });
  });

  test("a delta merges into the cache and replaces the revoked list", async () => {
    const fake = fakeMarket();
    await refreshCatalogue(pinned(), { fetchFn: fake.fetchFn });
    const full = (await readCatalogue(MARKET_URL))!;
    expect(full.revoked.length).toBeGreaterThan(0);
    // A real delta is signed by the market; the test key is public, so rebuild one with the contract signer.
    const { signIndex } = await import("../src/market/contract/contract.signature.ts");
    const keys = readJsonFixture("keys.test-only.json");
    const seedKey = await importTestKey(keys, "test-2026-a");
    const delta = await signIndex({ etag: "\"d2\"", changed: [{ id: "acme/code-reviewer", latestVersion: "1.1.0", updatedAt: "2026-08-01T00:00:00Z" }], revoked: [] }, seedKey, "test-2026-a");
    fake.override["GET /v1/index"] = json(delta);
    const r = await refreshCatalogue(pinned(), { fetchFn: fake.fetchFn });
    expect(r.catalogue.agents["acme/code-reviewer"]?.latestVersion).toBe("1.1.0");
    expect(r.catalogue.agents["acme/test-writer"]).toBeDefined(); // untouched entries survive a delta
    expect(r.catalogue.revoked).toEqual([]);
    expect(r.catalogue.etag).toBe("\"d2\"");
  });

  test("offline: the cache is returned with stale true and the reason", async () => {
    const fake = fakeMarket();
    await refreshCatalogue(pinned(), { fetchFn: fake.fetchFn });
    const down = (() => { throw new Error("connection refused"); }) as unknown as typeof fetch;
    const r = await refreshCatalogue(pinned(), { fetchFn: down });
    expect(r.stale).toBe(true);
    expect(r.error).toContain("connection refused");
    expect(r.catalogue.agents["acme/code-reviewer"]).toBeDefined();
  });

  test("offline with no cache is an error, and a tampered index is never served as stale", async () => {
    const down = (() => { throw new Error("connection refused"); }) as unknown as typeof fetch;
    await expect(refreshCatalogue(pinned(), { fetchFn: down })).rejects.toBeInstanceOf(MarketError);
    const fake = fakeMarket();
    await refreshCatalogue(pinned(), { fetchFn: fake.fetchFn });
    fake.override["GET /v1/index"] = json(readJsonFixture("api/v1/index.tampered.json"));
    await expect(refreshCatalogue(pinned(), { fetchFn: fake.fetchFn })).rejects.toMatchObject({ code: "bad-index-signature" });
    expect((await readCatalogue(MARKET_URL))!.revoked.length).toBeGreaterThan(0); // the cache still holds the good revocations
  });

  test("a corrupt catalogue file is treated as missing", async () => {
    await refreshCatalogue(pinned(), { fetchFn: fakeMarket().fetchFn });
    await Bun.write(join(marketDir(MARKET_URL), "catalogue.json"), "{ not json");
    expect(await readCatalogue(MARKET_URL)).toBeUndefined();
  });
});

describe("blobs and offline hire", () => {
  test("blobs are content addressed: a wrong hash is refused on write and a tampered blob is not served", async () => {
    await expect(writeBlob("0".repeat(64), new Uint8Array([1]))).rejects.toThrow("does not hash");
    const bytes = new TextEncoder().encode("hello");
    const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    await writeBlob(sha, bytes);
    expect(await readBlob(sha)).toEqual(bytes);
    await Bun.write(join(home.app, "market", "blobs", sha), "tampered");
    expect(await readBlob(sha)).toBeUndefined();
    expect(await readBlob("../../etc/passwd")).toBeUndefined();
  });

  test("a verified hire is cached; with the market down the same version still verifies from the cache", async () => {
    const fake = fakeMarket();
    const online = await fetchVerifiedVersion(pinned(), "acme/code-reviewer", "1.0.0", { fetchFn: fake.fetchFn });
    const down = (() => { throw new Error("connection refused"); }) as unknown as typeof fetch;
    const offline = await fetchVerifiedVersion(pinned(), "acme/code-reviewer", "1.0.0", { fetchFn: down });
    expect(offline.text).toBe(online.text);
    expect(offline.stale).toBe(true);
  });

  test("a version revoked after it was cached is refused offline too", async () => {
    const fake = fakeMarket();
    await fetchVerifiedVersion(pinned(), "acme/old-linter", "2.0.0", { fetchFn: fakeMarket().fetchFn }).catch(() => undefined);
    await refreshCatalogue(pinned(), { fetchFn: fake.fetchFn });
    const down = (() => { throw new Error("connection refused"); }) as unknown as typeof fetch;
    await expect(fetchVerifiedVersion(pinned(), "acme/old-linter", "2.0.0", { fetchFn: down })).rejects.toBeInstanceOf(MarketError);
  });
});

describe("update and revocation checks", () => {
  test("reports newer versions and revocations of the installed agents, applies nothing", async () => {
    const fake = fakeMarket();
    const s = await checkInstalled(pinned(), [
      { id: "acme/code-reviewer", version: "0.9.0" },
      { id: "acme/test-writer", version: "1.2.0" },
      { id: "acme/old-linter", version: "2.0.0" },
    ], { fetchFn: fake.fetchFn });
    expect(s.updates).toEqual([{ id: "acme/code-reviewer", installed: "0.9.0", latest: "1.0.0" }]);
    expect(s.revoked).toHaveLength(1);
    expect(s.revoked[0]).toMatchObject({ id: "acme/old-linter", version: "2.0.0" });
    expect(s.stale).toBe(false);
  });
});

describe("markets in config", () => {
  test("add, find, duplicate, remove; the key stays pinned in config.json", async () => {
    expect(await listMarkets()).toEqual([]);
    await addMarketEntry(pinned({ url: `${MARKET_URL}/` }));
    const [m] = await listMarkets();
    expect(m).toMatchObject({ url: MARKET_URL, keyId: "test-2026-a", publicKey: pinned().publicKey });
    expect(findMarket(await listMarkets(), "agent market (fixture)")?.url).toBe(MARKET_URL);
    expect(findMarket(await listMarkets(), `${MARKET_URL}/`)).toBeDefined();
    await expect(addMarketEntry(pinned())).rejects.toMatchObject({ reason: "conflict" });
    await expect(addMarketEntry(pinned({ url: "http://market.example.com", name: "Other" }))).rejects.toBeInstanceOf(MarketError);
    expect((await removeMarketEntry(MARKET_URL)).name).toBe("Agent Market (fixture)");
    expect((await loadConfig()).markets).toBeUndefined();
    await expect(removeMarketEntry("nope")).rejects.toMatchObject({ reason: "not_found" });
  });

  test("other config keys survive a market write", async () => {
    await Bun.write(join(home.app, "config.json"), JSON.stringify({ disabledRoles: ["x"] }));
    await addMarketEntry(pinned());
    expect((await loadConfig()).disabledRoles).toEqual(["x"]);
    expect(existsSync(join(home.app, "config.json"))).toBe(true);
  });
});

/** Rebuilds a private key from the fixtures' public test-only seed (never a real key). */
async function importTestKey(keys: { keys: { keyId: string; seedHex: string; publicKey: string }[] }, keyId: string): Promise<CryptoKey> {
  const k = keys.keys.find((x) => x.keyId === keyId)!;
  const jwk = { kty: "OKP", crv: "Ed25519", d: Buffer.from(k.seedHex, "hex").toString("base64url"), x: Buffer.from(k.publicKey, "base64").toString("base64url") };
  return crypto.subtle.importKey("jwk", jwk, "Ed25519", false, ["sign"]);
}
