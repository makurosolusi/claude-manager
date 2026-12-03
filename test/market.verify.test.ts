import { describe, expect, test } from "bun:test";
import { fetchVerifiedVersion, inspectMarket, refreshCatalogue } from "../src/market/market.client.ts";
import { readBlob, readManifest } from "../src/market/market.cache.ts";
import { fingerprint, frontmatterTools } from "../src/market/market.verify.ts";
import { fetchVerifiedPack } from "../src/market/market.pack.ts";
import { MarketError } from "../src/market/market.types.ts";
import { fakeMarket, json, MARKET_URL, pinned, read, readJsonFixture } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

interface Case { kind?: "pack"; id: string; version: string; keyId: string; expect: string }
const allCases: Case[] = readJsonFixture("cases.json");
const cases = allCases.filter((c) => c.kind !== "pack");
const packCases = allCases.filter((c) => c.kind === "pack");
/** Fixture verdict -> the MarketError code the client must refuse with. */
const REFUSED: Record<string, string> = { "sha256-mismatch": "sha256", "bad-signature": "bad-signature", revoked: "revoked", "bad-index-signature": "bad-index-signature" };
const code = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as { code: string } | null)?.code;

describe("contract fixtures: every cases.json verdict", () => {
  for (const c of cases) {
    test(`${c.id}@${c.version || "-"} is ${c.expect}`, async () => {
      const fake = fakeMarket();
      const deps = { fetchFn: fake.fetchFn };
      if (c.id === "index") {
        fake.override["GET /v1/index"] = json(readJsonFixture("api/v1/index.tampered.json"));
        expect(await code(refreshCatalogue(pinned(), deps))).toBe(REFUSED[c.expect]!);
      } else if (c.expect === "ok") {
        const v = await fetchVerifiedVersion(pinned(), c.id, c.version, deps);
        expect(v.manifest.id).toBe(c.id);
        expect(v.manifest.keyId).toBe(c.keyId);
        expect(v.stale).toBe(false);
        expect(v.text).toStartWith("---");
      } else {
        expect(await code(fetchVerifiedVersion(pinned(), c.id, c.version, deps))).toBe(REFUSED[c.expect]!);
      }
    });
  }
});

describe("contract fixtures: pack verdicts", () => {
  for (const c of packCases) {
    test(`pack ${c.id}@${c.version} is ${c.expect}`, async () => {
      const deps = { fetchFn: fakeMarket().fetchFn };
      const pack = fetchVerifiedPack(pinned(), c.id, c.version, deps);
      if (c.expect === "ok") expect((await pack).keyId).toBe(c.keyId);
      else expect(await pack.then(() => null, (e) => e.message)).toContain("signature is not valid");
    });
  }
});

describe("verify order and failure modes", () => {
  const agent = "acme/code-reviewer";
  const file = `/v1/agents/${agent}/versions/1.0.0/file`;

  test("one flipped byte in the file is refused by sha256", async () => {
    const fake = fakeMarket();
    const bytes = new Uint8Array(read("api/v1/agents/acme/code-reviewer/versions/1.0.0/file"));
    bytes[bytes.length - 3]! ^= 1;
    fake.override[`GET ${file}`] = new Response(bytes);
    expect(await code(fetchVerifiedVersion(pinned(), agent, "1.0.0", { fetchFn: fake.fetchFn }))).toBe("sha256");
  });

  test("a file of the wrong size is refused by size before the hash", async () => {
    const fake = fakeMarket();
    fake.override[`GET ${file}`] = new Response("short");
    expect(await code(fetchVerifiedVersion(pinned(), agent, "1.0.0", { fetchFn: fake.fetchFn }))).toBe("size");
  });

  test("a manifest signed by a key that is neither pinned nor chained is refused", async () => {
    const other = pinned({ keyId: "someone-else", publicKey: pinned().publicKey });
    const err = (await fetchVerifiedVersion(other, agent, "1.0.0", { fetchFn: fakeMarket().fetchFn }).catch((e) => e)) as MarketError;
    expect(err.code).toBe("key-unknown");
    expect(err.message).toContain("re-add the market");
  });

  test("a rotated key with a forged rotationSig is refused", async () => {
    const fake = fakeMarket();
    const wk = readJsonFixture("api/.well-known/agent-market.json");
    const sig = Buffer.from(wk.signingKeys[1].rotationSig, "base64");
    sig[0]! ^= 1;
    wk.signingKeys[1].rotationSig = sig.toString("base64");
    fake.override["GET /.well-known/agent-market.json"] = json(wk);
    expect(await code(fetchVerifiedVersion(pinned(), "nova/docs-helper", "0.3.1", { fetchFn: fake.fetchFn }))).toBe("key-unknown");
  });

  test("a manifest for another id or version than asked is refused", async () => {
    const fake = fakeMarket();
    fake.override[`GET /v1/agents/${agent}/versions/1.0.0`] = new Response(read("api/v1/agents/acme/test-writer/versions/1.2.0.json"));
    expect(await code(fetchVerifiedVersion(pinned(), agent, "1.0.0", { fetchFn: fake.fetchFn }))).toBe("id-mismatch");
  });

  test("a market that stops signing its index is refused (a mirror could hide revocations)", async () => {
    const fake = fakeMarket();
    const { signature, keyId, ...unsigned } = readJsonFixture("api/v1/index.json");
    fake.override["GET /v1/index"] = json(unsigned);
    expect(await code(refreshCatalogue(pinned(), { fetchFn: fake.fetchFn }))).toBe("index-unsigned");
  });

  test("a refused file is not cached", async () => {
    const fake = fakeMarket();
    await code(fetchVerifiedVersion(pinned(), "evil/tampered-agent", "1.0.0", { fetchFn: fake.fetchFn }));
    const m = readJsonFixture("api/v1/agents/evil/tampered-agent/versions/1.0.0.json");
    expect(await readBlob(m.sha256)).toBeUndefined();
    expect(await readManifest(MARKET_URL, m.id, m.version)).toBeUndefined();
  });
});

describe("add and pin", () => {
  test("pins the root key, shows a fingerprint, normalises the url", async () => {
    const c = await inspectMarket(`${MARKET_URL}/`, { fetchFn: fakeMarket().fetchFn, clientVersion: "3.2.1" });
    expect(c.entry).toMatchObject({ url: MARKET_URL, name: "Agent Market (fixture)", keyId: "test-2026-a", publicKey: pinned().publicKey });
    expect(c.fingerprint).toBe(fingerprint(pinned().publicKey));
    expect(c.fingerprint).toMatch(/^([0-9a-f]{4} ){7}[0-9a-f]{4}$/);
  });

  test("a client older than minClientVersion is refused; an apiVersion other than 1 is refused", async () => {
    expect(await code(inspectMarket(MARKET_URL, { fetchFn: fakeMarket().fetchFn, clientVersion: "2.9.0" }))).toBe("unsupported");
    const fake = fakeMarket();
    fake.override["GET /.well-known/agent-market.json"] = json({ ...readJsonFixture("api/.well-known/agent-market.json"), apiVersion: 2 });
    expect(await code(inspectMarket(MARKET_URL, { fetchFn: fake.fetchFn, clientVersion: "3.2.1" }))).toBe("unsupported");
  });
});

describe("frontmatterTools", () => {
  test("keeps commas inside parentheses and reports a missing field", () => {
    expect(frontmatterTools("---\ntools: Read, Bash(git log, git diff), Grep\n---\nx")).toEqual(["Read", "Bash(git log, git diff)", "Grep"]);
    expect(frontmatterTools("---\nname: a\n---\nx")).toBeUndefined();
  });
});
