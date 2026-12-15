import { existsSync } from "node:fs";

/**
 * The pinned agent-browser build. Digests are the `digest` field GitHub publishes per asset of
 * https://github.com/vercel-labs/agent-browser/releases/tag/v0.45.1 (darwin-arm64 also re-hashed by hand).
 */
export const AGENT_BROWSER_PIN = {
  version: "0.45.1",
  repo: "vercel-labs/agent-browser",
  assets: {
    "darwin-arm64": { name: "agent-browser-darwin-arm64", sha256: "2d066f18d715ef7e89eb5bd4026cd2a266e9532c9e1dcd07fe018bdf87183fc7" },
    "darwin-x64": { name: "agent-browser-darwin-x64", sha256: "8bedfd15ffc822f171ea835272d2afb0524489ecbf1204ea4d52d8c8dcf17e7b" },
    "linux-x64": { name: "agent-browser-linux-x64", sha256: "02a8212b11c45807eea77cee4dd3cd394f5b7574106d3b7f9d289fc23b934603" },
    "linux-arm64": { name: "agent-browser-linux-arm64", sha256: "dfb777dc8730ed24ddbb9f832265307d3027c302660a04bd6c83f60fc7dc78c3" },
    "linux-musl-x64": { name: "agent-browser-linux-musl-x64", sha256: "34c35e3092926ac095dc36a1772980463a1d10012d2a93699bc253869b013a55" },
    "linux-musl-arm64": { name: "agent-browser-linux-musl-arm64", sha256: "e3557e14509dcdb6cbdc18d8c740a1dd95470e185d54ee555aea28c2164d8c5d" },
  } as Record<string, { name: string; sha256: string }>,
};

const MUSL_LOADERS = ["/lib/ld-musl-x86_64.so.1", "/lib/ld-musl-aarch64.so.1"];

/** True on a musl libc (Alpine): its dynamic loader exists in /lib. */
export const isMusl = (): boolean => MUSL_LOADERS.some((p) => existsSync(p));

/** Pin key such as "darwin-arm64" or "linux-musl-x64"; undefined where no build is pinned (Windows, other CPUs). */
export function platformKey(platform: string = process.platform, arch: string = process.arch, musl: boolean = platform === "linux" && isMusl()): string | undefined {
  if (arch !== "x64" && arch !== "arm64") return undefined;
  const key = platform === "linux" && musl ? `linux-musl-${arch}` : `${platform}-${arch}`;
  return key in AGENT_BROWSER_PIN.assets ? key : undefined;
}

/** Pinned asset (name and sha256) for a platform key. */
export const pinnedAsset = (key: string) => AGENT_BROWSER_PIN.assets[key];

/** Release download URL of the pinned asset. */
export const pinnedUrl = (assetName: string): string => `https://github.com/${AGENT_BROWSER_PIN.repo}/releases/download/v${AGENT_BROWSER_PIN.version}/${assetName}`;
