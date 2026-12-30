// Serves built binaries and the install scripts in GitHub's release layout, so CI can run the real install command against them:
//   bun scripts/ci.release.serve.ts <binary> <asset-name> [install.sh]
// Then point CLAUDE_MANAGER_RELEASE_DOWNLOAD at the printed base. Env: CI_RELEASE_HOST (bind, default 127.0.0.1),
// CI_RELEASE_PORT (default: a free port), CLAUDE_MANAGER_REPO (default: install.sh's own repo).
// install.ci.ts starts the same server in its own process: several releases, "latest" can be switched, requests are counted.
import { basename, dirname, join } from "node:path";

export const DEFAULT_REPO = "makurosolusi/claude-manager";
export const SUMS = "SHA256SUMS";

export interface ReleaseServer {
  /** What CLAUDE_MANAGER_RELEASE_DOWNLOAD must hold. */
  base: string;
  port: number;
  /** One release: the file `asset` with its SHA256SUMS, and more files by name. The first one added is the latest until `latest` says otherwise. */
  add(tag: string, asset: string, binary: Blob, more?: Record<string, Blob>): Promise<void>;
  /** From now on `releases/latest` leads to this release. */
  latest(tag: string): void;
  /** How often a path was asked for, also one that is not there; of every method unless one is named. */
  count(path: string, method?: string): number;
  stop(): Promise<void>;
}

/** The path of a release's file, the same as on github.com. */
export const filePath = (tag: string, name: string, repo = DEFAULT_REPO) => `/${repo}/releases/download/${tag}/${name}`;

/** What an update asks GitHub's API for the newest release. The same server answers it: CLAUDE_MANAGER_RELEASE_API holds `base` too. */
export const apiPath = (repo = DEFAULT_REPO) => `/repos/${repo}/releases/latest`;
/** Release text as ours is written: with titles, which the dashboard shows. */
const textOf = (tag: string) => `### Added\n\n- **Trial release ${tag}:** made on this machine to try an update\n`;

export function serveReleases(o: { repo?: string; hostname?: string; port?: number } = {}): ReleaseServer {
  const repo = o.repo || DEFAULT_REPO, latestPath = `/${repo}/releases/latest`;
  const releases = new Map<string, Record<string, Blob>>();
  const asked = new Map<string, number>();
  const published = new Date().toISOString();
  let current: string | undefined;

  const answer = (path: string): Response => {
    if (path === apiPath(repo) && current) {
      const assets = Object.entries(releases.get(current)!).map(([name, file]) => ({ name, size: file.size }));
      return Response.json({ tag_name: current, body: textOf(current), assets, published_at: published });
    }
    // The install scripts resolve `latest` from this redirect, like github.com does.
    if (path === latestPath && current) return new Response(null, { status: 302, headers: { location: `/${repo}/releases/tag/${current}` } });
    for (const [tag, files] of releases) {
      if (path === `/${repo}/releases/tag/${tag}`) return new Response("release");
      const name = path.slice(path.lastIndexOf("/") + 1);
      if (!Object.hasOwn(files, name)) continue;
      const here = path === filePath(tag, name, repo) || (tag === current && path === `${latestPath}/download/${name}`);
      if (here) return new Response(files[name], { headers: { "content-type": "application/octet-stream" } }); // what GitHub sends for every asset
    }
    return new Response("not found", { status: 404 });
  };

  const server = Bun.serve({
    hostname: o.hostname || "127.0.0.1",
    port: o.port ?? 0,
    fetch(req) {
      const path = new URL(req.url).pathname, key = `${req.method} ${path}`;
      asked.set(key, (asked.get(key) ?? 0) + 1);
      return answer(path);
    },
  });

  return {
    base: `http://${server.hostname}:${server.port}`,
    port: server.port!,
    async add(tag, asset, binary, more = {}) {
      const digest = new Bun.CryptoHasher("sha256").update(await binary.arrayBuffer()).digest("hex");
      releases.set(tag, { ...more, [asset]: binary, [SUMS]: new Blob([`${digest}  ${asset}\n`]) });
      current ??= tag;
    },
    latest(tag) {
      if (!releases.has(tag)) throw new Error(`ci.release.serve: there is no release ${tag}; there are ${[...releases.keys()].join(", ") || "none"}`);
      current = tag;
    },
    count: (path, method) => [...asked].reduce((n, [key, times]) => (method ? key === `${method} ${path}` : key.slice(key.indexOf(" ") + 1) === path) ? n + times : n, 0),
    stop: () => server.stop(true),
  };
}

if (import.meta.main) {
  const [binaryPath, assetName, installPath = "install.sh"] = Bun.argv.slice(2);
  if (!binaryPath || !assetName) {
    console.error("usage: bun scripts/ci.release.serve.ts <binary> <asset-name> [install.sh]");
    process.exit(2);
  }
  const tag = `v${((await Bun.file("package.json").json()) as { version: string }).version}`;
  const binary = Bun.file(binaryPath), ps1 = Bun.file(join(dirname(installPath), "install.ps1"));
  if (!(await binary.exists())) throw new Error(`ci.release.serve: ${binaryPath} does not exist`);
  const server = serveReleases({ repo: process.env.CLAUDE_MANAGER_REPO, hostname: process.env.CI_RELEASE_HOST, port: Number(process.env.CI_RELEASE_PORT || 0) });
  await server.add(tag, assetName, binary, { [basename(installPath)]: Bun.file(installPath), ...((await ps1.exists()) && { "install.ps1": ps1 }) });
  console.log(`serving ${assetName} ${tag} at ${server.base}`);
  console.log(`PORT=${server.port}`);
}
