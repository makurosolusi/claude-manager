// Linux service extras for servers: the no-systemd message, the user-bus hint and the headless linger attempt.

/**
 * On a headless machine, `service install` tries `loginctl enable-linger <user>` so the service survives logout. Set to
 * false to never touch linger (the status then only reminds the user). Pending the owner's decision (2026-12-17) on whether to keep it on.
 */
export const AUTO_LINGER_HEADLESS = true;

/** Added to a failed `systemctl --user` step: the user bus is missing when the shell is not a real login of this user. */
export const BUS_HINT =
  "systemctl --user needs this user's systemd session: log in over ssh as this user (not su or sudo), or run: export XDG_RUNTIME_DIR=/run/user/$(id -u)";

/** Why service mode cannot work here, and what to do instead. */
export const noSystemdMessage = (container: boolean) =>
  `Service mode needs systemd, which is not running${container ? " (this looks like a container)" : ""}. ` +
  `Run "claude-manager dashboard" under ${container ? "the container's restart policy" : "your init system"}, or inside tmux.`;

/** Shown while linger is off. On a headless machine the user cannot just retry: polkit may be missing. */
export const lingerText = (user: string, headless: boolean) =>
  headless
    ? `Linger is off, so the service stops when you log out. Install polkitd, or run: sudo loginctl enable-linger ${user}`
    : `The service runs while you are logged in. To keep it running after logout: loginctl enable-linger ${user}`;

/** Tries to turn linger on for `user` (a failure is expected without polkit; the status reports it). True when it was tried. */
export async function tryEnableLinger(
  d: { headless?: boolean; user: string; lingerEnabled: (u: string) => boolean; run: (argv: string[]) => Promise<unknown> },
  enabled = AUTO_LINGER_HEADLESS,
): Promise<boolean> {
  if (!enabled || !d.headless || d.lingerEnabled(d.user)) return false;
  // The name is passed because the service has no logind session of its own to infer it from.
  await d.run(["loginctl", "enable-linger", d.user]).catch((err) => console.error(`service: loginctl enable-linger ${d.user} failed: ${(err as Error).message}`));
  return true;
}
