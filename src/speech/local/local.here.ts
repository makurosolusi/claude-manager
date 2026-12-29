// What the rest of the app needs to know of "This computer" without loading its engine.
import { isMusl } from "../../browser/browser.pin.ts";
import { localSupported } from "./local.pins.ts";

/** The same address as in local.run.ts, which is loaded only for a real call. */
export const LOCAL_BASE = "http://127.0.0.1/claude-manager-speech/v1";
export const isLocalBase = (url: string): boolean => url === LOCAL_BASE || url.startsWith(`${LOCAL_BASE}/`);

let supported: boolean | undefined;
const machine = (): boolean => (supported ??= localSupported(process.platform, process.arch, process.platform === "linux" && isMusl()));

/** The owner saved "This computer" as the first choice of `role`: nothing of that role is sent anywhere else, also where it can't run. */
export const choseHere = (c: { speech?: unknown }, role: "listen" | "speak"): boolean => (c.speech as { primary?: Partial<Record<string, unknown>> } | undefined)?.primary?.[role] === "local";

/** Whether this computer can listen and speak by itself; the env `CM_LOCAL_SPEECH=off` turns it off. */
export const localHere = (able: () => boolean = machine): boolean => process.env.CM_LOCAL_SPEECH !== "off" && able();
