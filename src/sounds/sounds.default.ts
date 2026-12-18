import { isHeadless } from "../machine/machine.headless.ts";

// The confirm sound is on out of the box on a desktop and off on a headless box (a VPS has nobody to hear it).

const DESKTOP_CONFIRM_SOUND: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "system:Glass",
  linux: "system:message", // freedesktop stereo theme
  win32: "system:Windows Notify System Generic",
};

/** The default for `soundConfirm`: a system sound on a desktop with a display, null on a headless machine or an unknown OS. */
export function defaultConfirmSound(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): string | null {
  if (isHeadless(platform, env)) return null;
  return DESKTOP_CONFIRM_SOUND[platform] ?? null;
}
