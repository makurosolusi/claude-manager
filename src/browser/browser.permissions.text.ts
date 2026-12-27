// What a site in one of our browsers can ask for, and what the owner reads about it. No file access here: the page loads it too.

/** Chrome's names (Permissions API) of what a site can ask for. */
export const PERMISSION_NAMES = ["camera", "microphone", "geolocation", "notifications", "clipboard-read"] as const;
export type PermissionName = (typeof PERMISSION_NAMES)[number];
export const isPermissionName = (v: unknown): v is PermissionName => (PERMISSION_NAMES as readonly unknown[]).includes(v);

/** In a browser an agent drives, these are refused by themselves: news sites ask for them unprompted, and the work goes on without. */
export const REFUSED_FOR_AGENTS: readonly PermissionName[] = ["notifications", "geolocation", "clipboard-read"];

/** What the owner can answer. */
export const PERMISSION_ANSWERS = ["allow", "once", "block"] as const;
export type PermissionAnswer = (typeof PERMISSION_ANSWERS)[number];

/** A remembered answer. */
export type PermissionSetting = "allow" | "block";
export interface SitePermission {
  origin: string;
  name: PermissionName;
  setting: PermissionSetting;
}

const USE: Record<PermissionName, string> = {
  camera: "use the camera",
  microphone: "use the microphone",
  geolocation: "know the location",
  notifications: "send notifications",
  "clipboard-read": "read the clipboard",
};
const NOUN: Record<PermissionName, string> = { camera: "camera", microphone: "microphone", geolocation: "location", notifications: "notifications", "clipboard-read": "clipboard" };
const PANE: Partial<Record<PermissionName, string>> = { camera: "Camera", microphone: "Microphone", geolocation: "Location Services" };

/** "camera and microphone". */
export const nounsOf = (names: readonly PermissionName[], word = "and"): string => names.map((n) => NOUN[n]).join(` ${word} `);

/** The http(s) origin of an address, or null (about:blank, chrome://, not an address). */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null; // not an address: no site to give anything to
  }
}

/** "https://meet.example.com" as people read it: the host, with the port when there is one. */
export const siteOf = (origin: string): string => origin.replace(/^https?:\/\//, "");

/** "meet.example.com wants to use the camera and the microphone". */
export const askText = (origin: string, wants: readonly PermissionName[]): string => `${siteOf(origin)} wants to ${wants.map((w) => USE[w]).join(" and ").replace(" and use ", " and ")}`;

/** Whose camera (microphone, …) it is: the browser runs on claude-manager's computer, wherever the owner looks from. */
export const whoseText = (wants: readonly PermissionName[], computer: string): string =>
  wants.includes("notifications")
    ? `The browser runs on ${computer}, not on the device you are looking from. It has no window, so its notifications do not show on a screen.`
    : `This is the ${nounsOf(wants)} of ${computer}, the computer this browser runs on, not of the device you are looking from.`;

/** Why an allowed site still has no camera, microphone or location. `outcome`: the page's error name, or "waiting" for no answer after some seconds. */
export function deviceProblem(devices: readonly PermissionName[], outcome: string, computer: string, platform: string): string {
  const what = nounsOf(devices);
  if (outcome === "NotFoundError") return `The site is allowed, but Chrome finds no ${nounsOf(devices, "or")} on ${computer}.`;
  if (outcome === "NotReadableError") return `The site is allowed, but Chrome could not start the ${what} of ${computer}. Another app may be using it.`;
  const waiting = outcome === "waiting";
  if (platform !== "darwin") return waiting ? `The site is allowed, but the ${what} of ${computer} has not answered.` : `The site is allowed, but ${computer} did not let Chrome use the ${what}.`;
  const panes = devices.map((d) => `System Settings › Privacy & Security › ${PANE[d] ?? NOUN[d]}`).join(" and ");
  // macOS holds the program that started Chrome responsible, so the switch often carries that name, not Chrome's.
  return `macOS has not allowed Chrome to use the ${what} on ${computer}: ${panes}. The switch may be listed as claude-manager, which starts this Chrome.${waiting ? ` A macOS question may be waiting on the screen of ${computer}.` : ""}`;
}
