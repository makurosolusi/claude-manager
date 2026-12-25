/** Names both confinements and the store judge the same way. */

/**
 * Never readable or writable; a folder hides everything under it. `*` is any run of characters, and `a/b` is `b` directly
 * inside `a`. Databases (`*.sqlite`) stay readable: a tool never reads more than its caller may, and its card says
 * "reads the project".
 */
export const SECRET_NAMES = [
  ".env*", "*.pem", "*.key", "*.p12", "*.p8", "*.pfx", "*.ppk", "*.jks", "*.keystore",
  "credentials.json", "service-account*.json", "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", "id_xmss*", ".npmrc", ".netrc",
  ".ssh", ".aws", ".gnupg", ".git-credentials", ".pypirc", ".docker/config.json", ".claude/settings.local.json",
];

/** Never writable: other programs later run or obey what is in them. */
export const LOCKED_NAMES = [".git", ".claude", ".claude-manager", ".husky", "CLAUDE.md", "CLAUDE.local.md", ".mcp.json"];

/** Characters APFS folds onto plain letters (probed; test/toolbox.confine holds the list against the file system). */
const FOLDS: [string, string[]][] = [
  ["s", ["ſ"]], ["k", ["K"]],["ss", ["ß", "ẞ"]], ["st", ["ﬅ", "ﬆ"]],
  ["ff", ["ﬀ"]], ["fi", ["ﬁ"]], ["fl", ["ﬂ"]], ["ffi", ["ﬃ"]], ["ffl", ["ﬄ"]],
];

/** Alternations, not character classes: the macOS profile matches bytes, and these letters are several. */
function fold(name: string): string {
  if (!name) return "";
  const c = name[0]!;
  const one = c === "." ? String.raw`\.` : c === "*" ? "[^/]*" : /[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c;
  const single = FOLDS.find(([plain]) => plain === c.toLowerCase())?.[1];
  const ways = [(single ? `(${[one, ...single].join("|")})` : one) + fold(name.slice(1))];
  for (const [plain, others] of FOLDS) {
    if (plain.length > 1 && name.toLowerCase().startsWith(plain)) ways.push(`(${others.join("|")})${fold(name.slice(plain.length))}`);
  }
  return ways.length === 1 ? ways[0]! : `(${ways.join("|")})`;
}

/** A regex source matching any of `names` however the file system would, valid for JavaScript and the macOS profile. */
export const namesPattern = (names: string[]): string => `(${names.map(fold).join("|")})`;

const HOST = /^([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z]([a-z0-9_-]{0,61}[a-z0-9_])?$/;

/** A host name with an optional port; null for anything else (wildcards, IP literals, odd letters). */
export function parseHost(text: string): { host: string; port?: number } | null {
  const m = /^([A-Za-z0-9._-]{1,254})(?::(\d{1,5}))?$/.exec(text);
  if (!m) return null;
  const host = m[1]!.toLowerCase().replace(/\.$/, "");
  const port = m[2] === undefined ? undefined : Number(m[2]);
  if (!HOST.test(host) || (port !== undefined && (port < 1 || port > 65535))) return null;
  return { host, port };
}
