/** File and folder names both confinements guard, at any depth below the project and the work folder. `*` is any run of characters. */

/** Never readable or writable. */
export const SECRET_NAMES = [
  ".env*", "*.pem", "*.key", "*.p12", "*.pfx", "*.keystore",
  "credentials.json", "service-account*.json", "id_rsa*", "id_ed25519*", ".npmrc", ".netrc",
];

/** Never writable: other programs later run or obey what is in them. */
export const LOCKED_NAMES = [".git", ".claude", ".claude-manager", ".husky", "CLAUDE.md", ".mcp.json"];

/** A regex source matching any of `names` whatever its case, valid for JavaScript and for the macOS profile. */
export function namesPattern(names: string[]): string {
  const one = (name: string) =>
    name.replace(/[a-z]|\.|\*/gi, (c) => (c === "." ? String.raw`\.` : c === "*" ? "[^/]*" : `[${c.toLowerCase()}${c.toUpperCase()}]`));
  return `(${names.map(one).join("|")})`;
}
