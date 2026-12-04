export const DEFAULT_RELEASE_REPO = "makurosolusi/claude-manager";

/** Test flag: only with CLAUDE_MANAGER_UPDATE_TEST=1 do the overrides below apply and may loopback http be used. */
export const UPDATE_TEST_ENV = "CLAUDE_MANAGER_UPDATE_TEST";
export const updateTesting = () => process.env[UPDATE_TEST_ENV] === "1";
const testOverride = (name: string) => (updateTesting() ? process.env[name] : undefined);

/** GitHub "owner/repo" that publishes releases; CLAUDE_MANAGER_REPO overrides (tests only). */
export const RELEASE_REPO = testOverride("CLAUDE_MANAGER_REPO") || DEFAULT_RELEASE_REPO;
/** GitHub REST API base; CLAUDE_MANAGER_RELEASE_API overrides (tests only). */
export const GITHUB_API = testOverride("CLAUDE_MANAGER_RELEASE_API") || "https://api.github.com";
/** Base for release asset downloads; CLAUDE_MANAGER_RELEASE_DOWNLOAD overrides (tests only). */
export const GITHUB_DOWNLOAD = testOverride("CLAUDE_MANAGER_RELEASE_DOWNLOAD") || "https://github.com";
/** Checksum file published next to the binaries by .github/workflows/release.yml. */
export const SUMS_ASSET = "SHA256SUMS";
/**
 * Hosts an update may be fetched from, redirects included: the API, github.com, and the asset CDNs it redirects release
 * downloads to (release-assets.githubusercontent.com, checked 2026-12-04; objects.githubusercontent.com before that).
 */
export const RELEASE_HOSTS = new Set(["api.github.com", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Why `url` may not be used for an update, or undefined when it may: https on RELEASE_HOSTS, or loopback under the test flag. */
export function releaseUrlProblem(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return `${url} is not a URL`;
  }
  if (updateTesting() && LOOPBACK.has(u.hostname) && (u.protocol === "http:" || u.protocol === "https:")) return undefined;
  if (u.protocol !== "https:") return `${u.protocol}//${u.host} is not https`;
  if (!RELEASE_HOSTS.has(u.hostname)) return `${u.hostname} is not a GitHub release host`;
  return undefined;
}
