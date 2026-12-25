const ABSOLUTE = /^(?:[\\/~]|[A-Za-z]:)/;

/**
 * A path as the Files panel takes it, relative to the project folder `root`; null when the root is unknown or the path leaves it.
 * A relative path comes back as it is; an absolute one is cut to what is inside, with "/" between its parts (Windows ones too).
 */
export function projectPath(path: string, root: string | undefined): string | null {
  if (!root || path.split(/[\\/]/).includes("..")) return null;
  if (!ABSOLUTE.test(path)) return path;
  const slashed = path.replaceAll("\\", "/");
  const base = `${root.replaceAll("\\", "/").replace(/\/+$/, "")}/`;
  return slashed.startsWith(base) && slashed.length > base.length ? slashed.slice(base.length) : null;
}
