import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { findChrome } from "../browser/browser.chrome.ts";
import { readDetection } from "../browser/browser.detect.ts";
import { installedAgentBrowser } from "../browser/browser.install.ts";
import { agentBrowserPath, profilesDir } from "../browser/browser.paths.ts";
import { persistProbe, type PersistResult } from "../browser/browser.persist.ts";
import { AGENT_BROWSER_PIN } from "../browser/browser.pin.ts";
import type { ChromeInfo } from "../browser/browser.types.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

const INSTALL_FIX = fixRun("claude-manager browser install");
const DAY_MS = 24 * 60 * 60 * 1000;
const PROBE_BUDGET_MS = 45_000;

/** Seams for tests; defaults hit this machine. */
export interface BrowserDeps {
  /** Path of the pinned binary when installed and at the pinned version. */
  binary?: () => Promise<string | undefined>;
  chrome?: () => Promise<ChromeInfo | null>;
  probe?: (bin: string, chrome: ChromeInfo) => Promise<PersistResult>;
  now?: () => number;
  platform?: NodeJS.Platform;
}

function checkProfileDir(): DoctorCheck {
  const dir = profilesDir();
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return { ok: true, label: `browser profiles: ${dir} is writable` };
  } catch (err) {
    return { ok: false, label: `browser profiles: ${dir} is not writable (${err instanceof Error ? err.message : String(err)}). Fix: make that directory writable for this user` };
  }
}

function checkLastDetection(now: number): DoctorCheck {
  const d = readDetection();
  if (!d) return { ok: true, label: 'browser check: not run yet (run "claude-manager browser check" to save detection screenshots)' };
  const days = Math.max(0, Math.floor((now - Date.parse(d.at)) / DAY_MS));
  return { ok: true, label: `browser check: last run ${days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"} ago`}, ${d.shots.length} screenshots` };
}

async function checkPersist(bin: string, chrome: ChromeInfo, probe: NonNullable<BrowserDeps["probe"]>): Promise<DoctorCheck> {
  try {
    const r = await probe(bin, chrome);
    return r.ok
      ? { ok: true, label: "browser logins persist across restarts" }
      : { ok: "warn", label: `${r.message}: ${r.cause}. Fix: ${r.fix}` };
  } catch (err) {
    return { ok: "warn", label: `browser login persistence could not be probed: ${err instanceof Error ? err.message : String(err)}. ${INSTALL_FIX}` };
  }
}

/** The Browser section: pinned binary, Chrome and stealth, profile dir, login persistence (only when both exist), last check. */
export async function checkBrowser(deps: BrowserDeps = {}): Promise<DoctorCheck[]> {
  const bin = await (deps.binary ?? (() => installedAgentBrowser()))();
  const chrome = await (deps.chrome ?? (() => findChrome()))();
  const checks: DoctorCheck[] = [];
  if (bin) checks.push({ ok: true, label: `agent-browser ${AGENT_BROWSER_PIN.version} installed` });
  else if (existsSync(agentBrowserPath(AGENT_BROWSER_PIN.version))) checks.push({ ok: "warn", label: `agent-browser at ${agentBrowserPath(AGENT_BROWSER_PIN.version)} does not report the pinned ${AGENT_BROWSER_PIN.version}. ${INSTALL_FIX}` });
  else checks.push({ ok: "warn", label: `agent-browser ${AGENT_BROWSER_PIN.version} not installed yet; the first "browser open" installs it. ${INSTALL_FIX}` });
  const chromeFix = (deps.platform ?? process.platform) === "linux" ? 'install Google Chrome, or run "claude-manager browser install --with-deps" (needs root or sudo)' : "install Google Chrome";
  checks.push(chrome
    ? { ok: true, label: `Chrome ${chrome.version} found at ${chrome.path}` }
    : { ok: "warn", label: `no Chrome found: stealth off (sites may treat the browser as a bot). Fix: ${chromeFix}` });
  checks.push(checkProfileDir());
  if (bin && chrome) {
    const probe = deps.probe ?? ((b, c) => persistProbe({ bin: b, chrome: c, timeoutMs: PROBE_BUDGET_MS }));
    checks.push(await checkPersist(bin, chrome, probe));
  }
  checks.push(checkLastDetection((deps.now ?? Date.now)()));
  return checks;
}
