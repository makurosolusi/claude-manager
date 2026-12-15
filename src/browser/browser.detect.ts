import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildLaunchArgs, ensureLaunchConfig } from "./browser.launch.ts";
import { runAb } from "./browser.persist.ts";
import { detectionFile, shotsDir } from "./browser.paths.ts";
import type { ChromeInfo } from "./browser.types.ts";

/** The three public bot-detection pages `browser check` visits (the owner reads the screenshots; nothing is scored). */
export const DETECT_PAGES: DetectPage[] = [
  { name: "sannysoft", url: "https://bot.sannysoft.com/" },
  { name: "creepjs", url: "https://abrahamjuliot.github.io/creepjs/" },
  { name: "browserscan", url: "https://www.browserscan.net/bot-detection" },
];
/** Wait after load so pages that fingerprint in scripts finish before the screenshot. */
export const SETTLE_MS = 8_000;
const PAGE_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 5_000;

export interface DetectPage { name: string; url: string }

/** What detection.json holds. */
export interface Detection {
  chromeVersion: string | null;
  os: string;
  headless: boolean;
  /** ISO time of the run. */
  at: string;
  shots: string[];
}

/** One page of a run: a screenshot path, or the reason it failed. */
export interface PageOutcome { name: string; url: string; shot: string | null; error?: string }

export interface DetectOpts {
  bin: string;
  chrome: ChromeInfo | null;
  pages?: DetectPage[];
  settleMs?: number;
  pageTimeoutMs?: number;
  now?: () => Date;
}

/** Reads detection.json; null when it is missing or not valid JSON of our shape. */
export function readDetection(): Detection | null {
  try {
    const d = JSON.parse(readFileSync(detectionFile(), "utf8")) as Partial<Detection>;
    return typeof d.at === "string" && Number.isFinite(Date.parse(d.at)) ? (d as Detection) : null;
  } catch {
    return null; // no file yet, or a half-written one: either way there is no usable earlier check
  }
}

async function visit(o: DetectOpts, argv: string[], page: DetectPage, shot: string): Promise<string | null> {
  const timeout = o.pageTimeoutMs ?? PAGE_TIMEOUT_MS;
  const open = await runAb(o.bin, [...argv, "open", page.url], timeout);
  if (open.code !== 0) return `open failed: ${(open.err || open.out).trim().slice(0, 200)}`;
  await Bun.sleep(o.settleMs ?? SETTLE_MS);
  const snap = await runAb(o.bin, [...argv, "screenshot", shot], timeout);
  return snap.code === 0 ? null : `screenshot failed: ${(snap.err || snap.out).trim().slice(0, 200)}`;
}

/**
 * Visits each page with our launch recipe (throwaway session and profile), saving shots/check-<ts>-<page>.png, then
 * writes detection.json. Best effort: a failing page is reported in its outcome, never thrown.
 */
export async function runDetection(o: DetectOpts): Promise<{ detection: Detection; pages: PageOutcome[] }> {
  ensureLaunchConfig();
  const at = (o.now ?? (() => new Date()))();
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  const root = mkdtempSync(join(tmpdir(), "cm-detect-"));
  const session = `b-check-${Math.random().toString(36).slice(2, 8)}`;
  const argv = buildLaunchArgs({ session, profileDir: join(root, "profile"), chrome: o.chrome });
  const pages: PageOutcome[] = [];
  try {
    mkdirSync(shotsDir(), { recursive: true });
    for (const page of o.pages ?? DETECT_PAGES) {
      const shot = join(shotsDir(), `check-${stamp}-${page.name}.png`);
      try {
        const error = await visit(o, argv, page, shot);
        pages.push(error ? { ...page, shot: null, error } : { ...page, shot });
      } catch (err) {
        pages.push({ ...page, shot: null, error: `${page.name}: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
  } finally {
    await runAb(o.bin, [...argv, "close"], CLOSE_TIMEOUT_MS);
    rmSync(root, { recursive: true, force: true });
  }
  const detection: Detection = {
    chromeVersion: o.chrome?.version ?? null,
    os: `${process.platform}-${arch()}`,
    headless: true,
    at: at.toISOString(),
    shots: pages.flatMap((p) => (p.shot ? [p.shot] : [])),
  };
  mkdirSync(dirname(detectionFile()), { recursive: true });
  writeFileSync(detectionFile(), `${JSON.stringify(detection, null, 2)}\n`);
  return { detection, pages };
}
