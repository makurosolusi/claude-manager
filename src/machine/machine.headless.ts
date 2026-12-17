// Detects a headless Linux machine (a VPS) and whether systemd is the running init. Pure: env and the file check are injected.

type Env = Record<string, string | undefined>;
type Exists = (path: string) => boolean;

/** The directory systemd creates at boot; libsystemd's sd_booted() checks the same one. */
export const SYSTEMD_RUN_DIR = "/run/systemd/system";

/** Linux with no X11 and no Wayland display: nobody sits at this machine. */
export function isHeadless(platform: NodeJS.Platform, env: Env): boolean {
  return platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;
}

/** systemd is PID 1 (so `systemctl --user` can work). */
export const systemdBooted = (exists: Exists): boolean => exists(SYSTEMD_RUN_DIR);

/** Docker, Podman or another container runtime. */
export function inContainer(env: Env, exists: Exists): boolean {
  return exists("/.dockerenv") || exists("/run/.containerenv") || Boolean(env.container);
}
