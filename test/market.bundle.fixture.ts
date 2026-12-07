import { exportPublicKey, sha256Hex, signIndex, signManifest } from "../src/market/contract/contract.signature.ts";
import type { BundleFile, SignedManifest } from "../src/market/contract/contract.types.ts";
import type { MarketEntry } from "../src/market/market.types.ts";

// A fake market that signs with its own throwaway key (test-only), so a test can publish versions that carry a bundled skill,
// serve different bytes than the manifest declares, and revoke. No network, nothing outside the temp home.

export const BUNDLE_MARKET_URL = "https://bundle.example.com";
export const BUNDLE_ID = "acme/shot";
const KEY_ID = "bundle-test-key";
const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
const publicKey = await exportPublicKey(pair.publicKey);
const enc = (s: string) => new TextEncoder().encode(s);

export const AGENT = (extra = "") => `---\nname: shot\ndescription: Takes screenshots\ntools: Read, Write\nskills: shot\n${extra}---\nYou take screenshots.\n`;
export const SKILL_MD = (body = "# Run\nUse scripts/shot.mjs\n", name = "shot") => `---\nname: ${name}\ndescription: Screenshot steps\n---\n${body}`;
export const SCRIPT = (n = 1) => `console.log("shot ${n}");\n`;

export function bundleMarket() {
  const m = {
    calls: [] as string[],
    revoked: [] as { id: string; version: string | null; reason: string; at: string }[],
    versions: new Map<string, { manifest: SignedManifest; agent: string; served: Map<string, string> }>(),
    latest: "",
    /** Serve other text than the manifest declares for `path` of `version`. */
    serve(version: string, path: string, text: string) { m.versions.get(version)!.served.set(path, text); },
    async publish(version: string, files: Record<string, string>, agent = AGENT(), modes: Record<string, "0644" | "0755"> = {}) {
      const list: BundleFile[] = Object.entries(files).map(([path, text]) => ({
        path, size: enc(text).byteLength, sha256: sha256Hex(enc(text)), mode: modes[path] ?? (path.startsWith("scripts/") ? "0755" : "0644"),
      }));
      const manifest = await signManifest({
        id: BUNDLE_ID, version, sha256: sha256Hex(enc(agent)), size: enc(agent).byteLength, tools: ["Read", "Write"],
        createdAt: "2026-12-01T00:00:00Z", keyId: KEY_ID, ...(list.length ? { files: list } : {}),
      }, pair.privateKey);
      m.versions.set(version, { manifest, agent, served: new Map(Object.entries(files)) });
      m.latest = version;
    },
    fetchFn: (async (input: URL | string) => {
      const url = new URL(String(input));
      m.calls.push(url.pathname);
      const json = (b: unknown) => Response.json(b);
      if (url.pathname === "/.well-known/agent-market.json")
        return json({ apiVersion: 1, name: "Bundle Market", url: BUNDLE_MARKET_URL, signingKeys: [{ keyId: KEY_ID, alg: "Ed25519", publicKey, validFrom: "2026-01-01T00:00:00Z" }], minClientVersion: "3.0.0", revokedUrl: "/v1/index" });
      if (url.pathname === "/v1/index")
        return json(await signIndex({ etag: `"i${m.calls.length}"`, changed: m.latest ? [{ id: BUNDLE_ID, latestVersion: m.latest, updatedAt: "2026-12-01T00:00:00Z" }] : [], revoked: m.revoked }, pair.privateKey, KEY_ID));
      const hit = /^\/v1\/agents\/acme\/shot\/versions\/([^/]+)(?:\/(file|files\/(.+)))?$/.exec(url.pathname);
      const v = hit && m.versions.get(hit[1]!);
      if (!v) return new Response("{}", { status: 404 });
      if (!hit![2]) return json(v.manifest);
      if (hit![2] === "file") return new Response(v.agent, { headers: { "content-type": "text/markdown" } });
      const body = v.served.get(decodeURIComponent(hit![3]!));
      return body === undefined ? new Response("{}", { status: 404 }) : new Response(body, { headers: { "content-type": "text/plain" } });
    }) as typeof fetch,
    entry: (): MarketEntry => ({ url: BUNDLE_MARKET_URL, name: "Bundle Market", keyId: KEY_ID, publicKey, addedAt: "2026-07-01T00:00:00Z" }),
  };
  return m;
}
