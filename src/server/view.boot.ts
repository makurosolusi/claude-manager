import { homedir, hostname } from "node:os";
import pkg from "../../package.json" with { type: "json" };
import { isPrivacy } from "./privacy.state.ts";

// What the app's page is told about the reader before it starts, so it can show the last view it stored in this browser at once
// (docs/plans/fast-dashboard.md F4, F5). The page drops what it stored when any of these no longer matches.

/** The browser database holding the last view. */
export const VIEW_DB = "cm-view";
export const VIEW_BOOT_ID = "cm-view-boot";
/** Raise when the shape of the stored view changes. */
export const VIEW_SCHEMA = 1;
const VIEWER_CHARS = 32;

export interface ViewBoot { v: string; schema: number; viewer: string; paired: boolean; privacy: boolean }

/**
 * One key per computer, account and device: one localhost port can be a tunnel to another computer. A hash, so the page holds no
 * name or folder; made from the device's id and never from its token.
 */
const viewerKey = (deviceId: string | undefined): string =>
  new Bun.CryptoHasher("sha256").update([hostname(), process.env.HOME || homedir(), deviceId ?? "local"].join("\0")).digest("hex").slice(0, VIEWER_CHARS);

/**
 * The boot facts for one request; `deviceId` is the paired device behind it, if any, and `here` says the request came straight
 * to this computer's own address. `paired` means "keep as for another device": an ssh tunnel on another port is one too.
 */
export const viewBoot = (deviceId: string | undefined, here: boolean): ViewBoot =>
  ({ v: pkg.version, schema: VIEW_SCHEMA, viewer: viewerKey(deviceId), paired: deviceId !== undefined || !here, privacy: isPrivacy() });

/** `b` as a JSON script tag; "<" is escaped so no value can end the tag. */
export const bootTag = (b: ViewBoot): string =>
  `<script type="application/json" id="${VIEW_BOOT_ID}">${JSON.stringify(b).replaceAll("<", "\\u003c")}</script>`;

/** `html` with the tag at the end of its head (at the end of the page if it has none). */
export function withBootTag(html: string, b: ViewBoot): string {
  const at = html.indexOf("</head>");
  return at < 0 ? html + bootTag(b) : html.slice(0, at) + bootTag(b) + html.slice(at);
}
