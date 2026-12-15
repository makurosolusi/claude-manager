import { existsSync } from "node:fs";
import { join } from "node:path";
import { home } from "../app.paths.ts";
import type { ChromeInfo } from "./browser.types.ts";

const MAC_CHROME = join("Google Chrome.app", "Contents", "MacOS", "Google Chrome");
const LINUX_NAMES = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"];
const VERSION_TIMEOUT_MS = 5_000;
const VERSION_RE = /(\d+)\.\d+\.\d+\.\d+/;

/** Seams for discovery; defaults hit the real machine. */
export interface ChromeEnv {
  platform?: string;
  exists?: (path: string) => boolean;
  which?: (name: string) => string | null;
  /** Prints the version string of the binary at `path` (`<chrome> --version`). */
  version?: (path: string) => Promise<string>;
  home?: string;
}

/** Candidate Chrome paths in preference order: macOS app bundles, or Linux names on PATH. */
export function chromeCandidates(env: ChromeEnv = {}): string[] {
  const platform = env.platform ?? process.platform;
  if (platform === "darwin") return [join("/Applications", MAC_CHROME), join(env.home ?? home(), "Applications", MAC_CHROME)];
  if (platform === "linux") {
    const which = env.which ?? ((n: string) => Bun.which(n));
    return LINUX_NAMES.map((n) => which(n)).filter((p): p is string => !!p);
  }
  return [];
}

async function runVersion(path: string): Promise<string> {
  const proc = Bun.spawn([path, "--version"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: VERSION_TIMEOUT_MS });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out;
}

/** "Google Chrome 131.0.6778.86" gives {version "131.0.6778.86", major 131}; undefined when no version is in the text. */
export function parseChromeVersion(text: string): { version: string; major: number } | undefined {
  const m = VERSION_RE.exec(text);
  return m ? { version: m[0], major: Number(m[1]) } : undefined;
}

/** First real Chrome on this machine with its version, or null (the caller then runs with stealth off). */
export async function findChrome(env: ChromeEnv = {}): Promise<ChromeInfo | null> {
  const exists = env.exists ?? existsSync;
  const read = env.version ?? runVersion;
  for (const path of chromeCandidates(env)) {
    if (!exists(path)) continue;
    let parsed: ReturnType<typeof parseChromeVersion>;
    try {
      parsed = parseChromeVersion(await read(path));
    } catch {
      continue; // a candidate that cannot run is skipped; the next one may work
    }
    if (parsed) return { path, ...parsed };
  }
  return null;
}
