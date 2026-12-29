import { LISTEN_SETS } from "./local/local.pins.ts";

// The language this computer is set to, for an owner who has not said his. The listening models need it beforehand.

const FALLBACK_LANG = "en";
const DEFAULTS_BIN = "/usr/bin/defaults";
const DEFAULTS_TIMEOUT_MS = 2_000;

/** The language to listen in for locale tags such as "en-ID": Indonesian for anybody set to it or to Indonesia. */
export function heardFrom(tags: readonly string[]): string {
  const parts = tags.map((t) => t.split("-"));
  if (parts.some(([lang, ...rest]) => lang?.toLowerCase() === "id" || rest.some((p) => p.toUpperCase() === "ID"))) return "id";
  return parts.map(([lang]) => lang!.toLowerCase()).find((lang) => Object.hasOwn(LISTEN_SETS, lang)) ?? FALLBACK_LANG;
}

/** The Mac's language list; its `Intl` locale says en-US whatever the Mac is set to. */
function appleTags(): string[] {
  const r = Bun.spawnSync([DEFAULTS_BIN, "read", "-g", "AppleLanguages"], { stderr: "ignore", timeout: DEFAULTS_TIMEOUT_MS });
  return r.success ? (r.stdout.toString().match(/[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*/g) ?? []) : [];
}

/** The locale tags of this machine: macOS from its settings, else the locale environment, else `Intl`. */
export function machineTags(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env, apple: () => string[] = appleTags): string[] {
  if (platform === "darwin") return apple();
  for (const name of ["LC_ALL", "LC_MESSAGES", "LANG"]) {
    const locale = env[name]?.split(/[.@]/)[0];
    if (locale && locale !== "C" && locale !== "POSIX") return [locale.replaceAll("_", "-")];
  }
  return [Intl.DateTimeFormat().resolvedOptions().locale];
}

const read = new WeakMap<() => readonly string[], string>();

/** The language of this machine, asked once per process (per reader); never throws. */
export function machineLang(tags: () => readonly string[] = machineTags): string {
  let lang = read.get(tags);
  if (lang === undefined) {
    try {
      lang = heardFrom(tags());
    } catch {
      lang = FALLBACK_LANG; // an unreadable setting is no fault of the owner's: listen in English
    }
    read.set(tags, lang);
  }
  return lang;
}
