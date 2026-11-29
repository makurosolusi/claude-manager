// curl/wget forms that reach the local dashboard API (and its token) past the plain-text DASHBOARD_API_RE: a host
// remapped by option, a header or URL list read from a file, URL globbing, or a loopback IP spelt in decimal/octal/hex.
// Hook fast path: no imports. Bounded: proxies, `.curlrc`/`.wgetrc` and DNS names that resolve to loopback are not read.

/** Cheap prefilter on the lowercased text. */
export const FETCH_HINT_RE = /curl|wget/;
export const FETCH_WORDS: [FetchTool, RegExp][] = [["curl", /^(?:.*\/)?curl$/i], ["wget", /^(?:.*\/)?wget$/i]];
type FetchTool = "curl" | "wget";

/**
 * The argument text of a call that can't be read (policy.bash.launch.ts callArgs): run by `xargs` (stdin adds arguments,
 * `xargs curl` reads its URLs there), or a script fed to a shell with no `-c` (`echo claude-manager host stop | bash`).
 */
export const OPAQUE_CALL = "\0opaque";
/** Options that remap the host or read options/URLs from a file: never read literally. */
const LONG_TRICKS: Record<FetchTool, RegExp> = {
  curl: /^--(?:resolve|connect-to|config)(?:=|$)/,
  wget: /^--(?:config|input-file)(?:=|$)/,
};
/** Short options (in a cluster) that read options or URLs from a file: curl -K, wget -i. */
const SHORT_TRICK: Record<FetchTool, string> = { curl: "K", wget: "i" };
/** curl options whose value is data, not a URL (JSON braces there are not URL globs). */
const CURL_DATA = new Set(["-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--json", "-F", "--form", "--form-string", "-H", "--header", "-A", "--user-agent"]);
const GLOB_RE = /[[\]{}]/;
const LOOPBACK_RE = /^(?:127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\[::ffff:(?:7f|0:0\]))/;
/** Short numbers are ports, timeouts and counts (`--retry 0`), not hosts. */
const SMALL_NUMBER_RE = /^\d{1,5}$/;

/** The host part of a URL-ish word (`http://u@h:1/x` → `h`), as written. */
function hostOf(w: string): string {
  const rest = w.replace(/^[a-z][\w+.-]*:\/\//i, "");
  const auth = rest.split(/[/?#]/)[0]!;
  const host = auth.slice(auth.lastIndexOf("@") + 1);
  return host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
}

/** True when the written host is a loopback/wildcard address in a non-canonical spelling (`2130706433`, `0x7f.1`, `0177.0.0.1`). */
function obfuscatedLoopback(w: string): boolean {
  const host = hostOf(w).toLowerCase();
  if (!host || SMALL_NUMBER_RE.test(w) || !/^[\d.x[\]:a-f]+$/.test(host)) return false;
  let parsed: string;
  try {
    parsed = new URL(`http://${host}`).hostname;
  } catch {
    return false; // not a host curl can open either
  }
  return parsed !== host && LOOPBACK_RE.test(parsed);
}

/** A URL-ish word with curl glob/brace characters (`/a[p]i`, `{127.0.0.1,x}:5757/api`): curl expands it, the text check can't. */
const globbedUrl = (w: string) =>
  GLOB_RE.test(w) && (w.includes("://") || w.replace(/[[\]{}]/g, "").includes("/api") || /^[\w.-]+(?::\d+)?\//.test(w));

/** True when one curl/wget call's argument text (case kept) uses a form that can reach the dashboard unseen. */
export function isFetchTrick(argText: string, tool: FetchTool): boolean {
  const ws = argText.split(" ").filter(Boolean);
  if (ws.includes(OPAQUE_CALL)) return true;
  const globoff = tool === "wget" || ws.some((w) => w === "-g" || w === "--globoff");
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]!;
    const next = ws[i + 1] ?? "";
    if (LONG_TRICKS[tool].test(w)) return true;
    const long = (name: string) => (w === name ? next : w.startsWith(`${name}=`) ? w.slice(name.length + 1) : "");
    if (tool === "curl" && long("--header").startsWith("@")) return true; // --header @file
    if (tool === "wget" && /proxy/i.test(long("--execute"))) return true; // --execute http_proxy=...
    if (/^-[a-zA-Z]/.test(w) && !w.startsWith("--")) {
      const letters = /^-([a-zA-Z]*)/.exec(w)![1]!;
      const short = (c: string) => (letters.includes(c) ? w.slice(letters.indexOf(c) + 2) || next : "");
      if (letters.includes(SHORT_TRICK[tool])) return true;
      if (tool === "curl" && short("H").startsWith("@")) return true; // -H @file, -sH@file
      if (tool === "wget" && /proxy/i.test(short("e"))) return true; // -e http_proxy=...
      continue;
    }
    if (tool === "curl" && CURL_DATA.has(ws[i - 1] ?? "")) continue;
    if (w.startsWith("--") && !w.includes("=")) continue;
    const value = w.startsWith("--") ? w.slice(w.indexOf("=") + 1) : w;
    if ((!globoff && globbedUrl(value)) || obfuscatedLoopback(value)) return true;
  }
  return false;
}
