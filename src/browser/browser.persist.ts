import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hidden } from "../machine/process.group.ts";
import { buildLaunchArgs, ensureLaunchConfig, launchEnv } from "./browser.launch.ts";
import type { ChromeInfo } from "./browser.types.ts";

/** Whole-probe budget; every agent-browser call gets what is left of it. */
export const PROBE_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 5_000;
const TIMEOUT_EXIT = 124;
const COOKIE = "probe";
const COOKIE_VALUE = "kept";
const COOKIE_MAX_AGE_S = 3600; // a cookie with no Max-Age is never written to the profile, so it would prove nothing

/** Outcome of one agent-browser call. */
export interface AbResult { code: number; out: string; err: string }

/** Runs `bin argv` with our env (no AGENT_BROWSER_*), killing it after timeoutMs; exit code 124 means the timeout hit. */
export async function runAb(bin: string, argv: string[], timeoutMs: number): Promise<AbResult> {
  const proc = Bun.spawn([bin, ...argv], { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: launchEnv(), timeout: Math.max(1, timeoutMs), ...hidden() });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code: proc.signalCode === "SIGTERM" ? TIMEOUT_EXIT : code, out, err };
}

/** Result of the login persistence probe. */
export type PersistResult = { ok: true } | { ok: false; message: string; cause: string; fix: string };

export interface PersistOpts {
  bin: string;
  chrome: ChromeInfo | null;
  timeoutMs?: number;
  /** Test seams: the platform and DISPLAY the cause hint sees. */
  platform?: string;
  display?: string;
}

/** The likeliest reason cookies do not survive a restart on this machine, and what to do about it. */
export function persistCause(chrome: ChromeInfo | null, platform: string, display: string | undefined): { cause: string; fix: string } {
  if (platform !== "linux") return { cause: "the profile directory may not be writable, or Chrome failed to start", fix: "make the profile directory writable, then run doctor again" };
  if (chrome?.path.includes("/snap/")) return { cause: "snap Chromium cannot write profiles outside its sandbox", fix: "install Google Chrome from the .deb package" };
  if (!display) return { cause: "no DISPLAY, so headed login cannot open here; a missing keyring can also block cookie decryption", fix: "log in from a desktop or X forwarding session, or install gnome-keyring" };
  return { cause: "the keyring cannot decrypt cookies (no running keyring service)", fix: "install and start gnome-keyring" };
}

/** First visit sets the cookie; a visit that sends it back reads "cookie:present". */
function cookieServer(): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const has = (req.headers.get("cookie") ?? "").includes(`${COOKIE}=${COOKIE_VALUE}`);
      return new Response(`<!doctype html><body>${has ? "cookie:present" : "cookie:set"}</body>`, {
        headers: { "content-type": "text/html", ...(has ? {} : { "set-cookie": `${COOKIE}=${COOKIE_VALUE}; Path=/; Max-Age=${COOKIE_MAX_AGE_S}` }) },
      });
    },
  });
}

/**
 * Opens a local page that sets a cookie, closes, reopens the same temp profile and reads the cookie back. The temp
 * profile is always deleted and the session it opened is always closed by its exact id.
 */
export async function persistProbe(o: PersistOpts): Promise<PersistResult> {
  ensureLaunchConfig();
  const deadline = Date.now() + (o.timeoutMs ?? PROBE_TIMEOUT_MS);
  const root = mkdtempSync(join(tmpdir(), "cm-persist-"));
  const profile = join(root, "profile");
  mkdirSync(profile, { recursive: true });
  const session = `b-probe-${Math.random().toString(36).slice(2, 8)}`;
  const argv = buildLaunchArgs({ session, profileDir: profile, chrome: o.chrome, platform: o.platform });
  const server = cookieServer();
  const call = (verb: string[]) => runAb(o.bin, [...argv, ...verb], deadline - Date.now());
  const fail = (why: string): PersistResult => {
    const { cause, fix } = persistCause(o.chrome, o.platform ?? process.platform, o.display ?? process.env.DISPLAY);
    return { ok: false, message: "logins will not persist on this machine", cause: `${cause} (${why})`, fix };
  };
  const reason = (r: AbResult) => (r.code === TIMEOUT_EXIT ? "timed out" : (r.err || r.out).trim().slice(0, 160));
  try {
    const url = `http://127.0.0.1:${server.port}/`;
    const first = await call(["open", url]);
    if (first.code !== 0) return fail(`first open: ${reason(first)}`);
    await call(["close"]);
    const second = await call(["open", url]);
    if (second.code !== 0) return fail(`reopen: ${reason(second)}`);
    const text = await call(["get", "text", "body"]);
    return text.out.includes("cookie:present") ? { ok: true } : fail("the cookie was gone after reopening the profile");
  } finally {
    await runAb(o.bin, [...argv, "close"], CLOSE_TIMEOUT_MS);
    await server.stop(true);
    if (existsSync(root)) rmSync(root, { recursive: true, force: true });
  }
}
