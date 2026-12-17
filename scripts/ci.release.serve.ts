// Serves one built binary and install.sh in GitHub's release layout, so CI can run the real install.sh against it:
//   bun scripts/ci.release.serve.ts <binary> <asset-name> [install.sh]
// Then point CLAUDE_MANAGER_RELEASE_DOWNLOAD at the printed base. Env: CI_RELEASE_HOST (bind, default 127.0.0.1),
// CI_RELEASE_PORT (default: a free port), CLAUDE_MANAGER_REPO (default: install.sh's own repo).
import { basename } from "node:path";

const DEFAULT_REPO = "makurosolusi/claude-manager";
const [binaryPath, assetName, installPath = "install.sh"] = Bun.argv.slice(2);
if (!binaryPath || !assetName) {
  console.error("usage: bun scripts/ci.release.serve.ts <binary> <asset-name> [install.sh]");
  process.exit(2);
}

const repo = process.env.CLAUDE_MANAGER_REPO || DEFAULT_REPO;
const version = (await Bun.file("package.json").json()).version as string;
const tag = `v${version}`;
const binary = Bun.file(binaryPath);
if (!(await binary.exists())) throw new Error(`ci.release.serve: ${binaryPath} does not exist`);
const digest = new Bun.CryptoHasher("sha256").update(await binary.bytes()).digest("hex");
const sums = `${digest}  ${assetName}\n`;
const release = `/${repo}/releases/download/${tag}`;

const files: Record<string, Blob> = {
  [`${release}/${assetName}`]: binary,
  [`${release}/SHA256SUMS`]: new Blob([sums]),
  [`/${repo}/releases/latest/download/${basename(installPath)}`]: Bun.file(installPath),
};

const server = Bun.serve({
  hostname: process.env.CI_RELEASE_HOST || "127.0.0.1",
  port: Number(process.env.CI_RELEASE_PORT || 0),
  fetch(req) {
    const path = new URL(req.url).pathname;
    // install.sh resolves `latest` from this redirect, like github.com does.
    if (path === `/${repo}/releases/latest`) return new Response(null, { status: 302, headers: { location: `/${repo}/releases/tag/${tag}` } });
    if (path === `/${repo}/releases/tag/${tag}`) return new Response("release");
    const file = files[path];
    return file ? new Response(file) : new Response("not found", { status: 404 });
  },
});

console.log(`serving ${assetName} ${tag} at http://${server.hostname}:${server.port}`);
console.log(`PORT=${server.port}`);
