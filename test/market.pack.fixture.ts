import { signPackManifest, type PackManifest } from "../src/market/contract/contract.pack.ts";
import { type FakeMarket, json, readJsonFixture } from "./market.fixture.ts";

// Signs packs with the fixture's TEST-ONLY key (test-2026-b) so a test can serve a pack the shared fixtures do not contain.

const keys = readJsonFixture("keys.test-only.json").keys as { keyId: string; seedHex: string; publicKey: string }[];

async function testKey(keyId: string): Promise<CryptoKey> {
  const k = keys.find((x) => x.keyId === keyId)!;
  const jwk = { kty: "OKP", crv: "Ed25519", d: Buffer.from(k.seedHex, "hex").toString("base64url"), x: Buffer.from(k.publicKey, "base64").toString("base64url") };
  return crypto.subtle.importKey("jwk", jwk, "Ed25519", false, ["sign"]);
}

const reviewTeam = (): PackManifest => {
  const { signature: _s, ...m } = readJsonFixture("api/v1/packs/acme/review-team/versions/1.0.0.json");
  return m;
};

/** Serves `GET /v1/packs/acme/review-team/versions/1.0.0` as the fixture pack changed by `edit`, validly signed (unless `forge`). */
export async function servePack(fake: FakeMarket, edit: (m: PackManifest) => void, o: { forge?: boolean; signAs?: string; roster?: unknown } = {}): Promise<void> {
  const m = reviewTeam();
  edit(m);
  const signed = await signPackManifest(m, await testKey(o.signAs ?? m.keyId));
  fake.override["GET /v1/packs/acme/review-team/versions/1.0.0"] = json({ ...(o.forge ? { ...signed, division: { ...signed.division, name: "Tampered" } } : signed), ...(o.roster ? { roster: o.roster } : {}) });
}
