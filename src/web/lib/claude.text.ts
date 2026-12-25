// Plain-language text for server tokens on the Claude page: flags, hashes and commands never show raw.
import { words } from "../../lang/lang.ts";

const FLAG_SAY = words(
  {
    unknown: "Unknown",
    flags: {
      "outside-project": { label: "Linked from outside ~/.claude", tip: "Not read here; open it in your editor" },
      "too-large": { label: "Too large to show", tip: "" },
      secret: { label: "May hold secrets", tip: "" },
      changed: { label: "Changed while reading", tip: "Reload to try again" },
      unreadable: { label: "Can't be read", tip: "Check its file permissions" },
      unchecked: { label: "Can't be checked", tip: "Not read here; open it in your editor" },
      missing: { label: "File missing", tip: "" },
      "manual-only": { label: "Run by hand only", tip: "" },
    },
  },
  {
    unknown: "Tidak diketahui",
    flags: {
      "outside-project": { label: "Link ke luar ~/.claude", tip: "Tidak dibaca di sini; buka di editor Anda" },
      "too-large": { label: "Terlalu besar untuk ditampilkan", tip: "" },
      secret: { label: "Mungkin berisi rahasia", tip: "" },
      changed: { label: "Berubah saat dibaca", tip: "Muat ulang untuk mencoba lagi" },
      unreadable: { label: "Tidak bisa dibaca", tip: "Cek izin file-nya" },
      unchecked: { label: "Tidak bisa dicek", tip: "Tidak dibaca di sini; buka di editor Anda" },
      missing: { label: "File tidak ada", tip: "" },
      "manual-only": { label: "Hanya dijalankan manual", tip: "" },
    },
  },
);
const flag = (token: string): { label: string; tip: string } | undefined => (FLAG_SAY().flags as Record<string, { label: string; tip: string }>)[token];

/** "some-token_name" -> "Some token name"; empty -> "Unknown". */
export function humanize(token: string): string {
  const spaced = token.replace(/[-_.]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return spaced ? spaced[0]!.toUpperCase() + spaced.slice(1) : FLAG_SAY().unknown;
}

/** User-facing label of a flag token; unknown tokens are humanized, never shown raw. */
export const flagLabel = (token: string): string => flag(token)?.label ?? humanize(token);

/** Tooltip for a flag, when it has one. */
export const flagTip = (token: string): string | undefined => flag(token)?.tip || undefined;

const HASH_CHARS = 7;
const HEX_HASH_RE = /^[0-9a-f]{8,}$/i;
/** First 7 chars of a hex hash; a version such as 10.10.10 stays whole; missing or "unknown" becomes "—". */
export const shortHash = (v: string | null | undefined): string => (!v || v === "unknown" ? "—" : HEX_HASH_RE.test(v) ? v.slice(0, HASH_CHARS) : v);

/** A command with every absolute or home path token cut to its basename: "/usr/bin/node ~/x/run.js -v" -> "node run.js -v". */
export const basenameArgs = (cmd: string): string =>
  cmd.replace(/(^|\s)(["']?)(?:~|\.{0,2})?\/(?:[^\s"'/]+\/)*([^\s"'/]+)\2(?=\s|$)/g, "$1$2$3$2");
