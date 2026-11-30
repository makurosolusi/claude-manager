// Plain-language text for server tokens on the Claude page: flags, hashes and commands never show raw.

const FLAGS: Record<string, { label: string; tip?: string }> = {
  "outside-project": { label: "Linked from outside ~/.claude", tip: "Not read here; open it in your editor" },
  "too-large": { label: "Too large to show" },
  secret: { label: "May hold secrets" },
  changed: { label: "Changed while reading", tip: "Reload to try again" },
  unreadable: { label: "Can't be read", tip: "Check its file permissions" },
  unchecked: { label: "Can't be checked", tip: "Not read here; open it in your editor" },
  missing: { label: "File missing" },
  "manual-only": { label: "Run by hand only" },
};

/** "some-token_name" -> "Some token name"; empty -> "Unknown". */
export function humanize(token: string): string {
  const words = token.replace(/[-_.]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Unknown";
}

/** User-facing label of a flag token; unknown tokens are humanized, never shown raw. */
export const flagLabel = (flag: string): string => FLAGS[flag]?.label ?? humanize(flag);

/** Tooltip for a flag, when it has one. */
export const flagTip = (flag: string): string | undefined => FLAGS[flag]?.tip;

const HASH_CHARS = 7;
const HEX_HASH_RE = /^[0-9a-f]{8,}$/i;
/** First 7 chars of a hex hash; a version such as 10.10.10 stays whole; missing or "unknown" becomes "—". */
export const shortHash = (v: string | null | undefined): string => (!v || v === "unknown" ? "—" : HEX_HASH_RE.test(v) ? v.slice(0, HASH_CHARS) : v);

/** A command with every absolute or home path token cut to its basename: "/usr/bin/node ~/x/run.js -v" -> "node run.js -v". */
export const basenameArgs = (cmd: string): string =>
  cmd.replace(/(^|\s)(["']?)(?:~|\.{0,2})?\/(?:[^\s"'/]+\/)*([^\s"'/]+)\2(?=\s|$)/g, "$1$2$3$2");
