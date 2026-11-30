import { homedir } from "node:os";

// HOME shown as `~` in anything bound for the browser, so a screenshot of the page never carries the account name.

const home = () => process.env.HOME || homedir();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `path` with a leading HOME replaced by `~`; `/Users/bobby` is not under `/Users/bob`. */
export function displayPath(path: string): string {
  const h = home();
  return h && h !== "/" && (path === h || path.startsWith(`${h}/`)) ? `~${path.slice(h.length)}` : path;
}

/** Every HOME in `text` that sits at a path boundary (not followed by a path character other than `/`) becomes `~`. */
export function tildify(text: string): string {
  const h = home();
  if (!h || h === "/" || !text.includes(h)) return text;
  return text.replace(new RegExp(`(?<![\\w.~-])${escape(h)}(?![\\w.-])`, "g"), "~");
}

/** `value` with tildify applied to every string inside it (objects and arrays are copied, never mutated). */
export function tildifyDeep(value: unknown): unknown {
  if (typeof value === "string") return tildify(value);
  if (Array.isArray(value)) return value.map(tildifyDeep);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, tildifyDeep(v)]));
  return value;
}
