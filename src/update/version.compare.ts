import { CliError } from "../cli.error.ts";

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

function parseVersion(v: string): [number, number, number] {
  const m = VERSION_RE.exec(v.trim());
  if (!m) throw new CliError(`invalid version "${v}": expected major.minor.patch`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Numeric semver compare (major.minor.patch, optional "v"): -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

/** How a node's version stands against this laptop's: "behind" (older), "ahead" (newer), null when equal or either is not major.minor.patch. */
export function versionDrift(node: string | null, local: string): "behind" | "ahead" | null {
  if (node === null || !VERSION_RE.test(node.trim()) || !VERSION_RE.test(local.trim())) return null;
  const c = compareVersions(node, local);
  return c < 0 ? "behind" : c > 0 ? "ahead" : null;
}
