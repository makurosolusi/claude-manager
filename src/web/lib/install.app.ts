import { useEffect, useState, useSyncExternalStore } from "react";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { getJson } from "./api.client.ts";
import { isChatPath, type Route } from "./hash.route.ts";
import { hasNativeBridge } from "./native.bridge.ts";
import { useDashboardPlace } from "./remote.only.ts";
import { CONFIG_PATH, type ConfigView } from "./settings.client.ts";
import { chatTitle } from "./workspace.use.ts";
import { DESKTOP_NAME, DESKTOP_WORDS } from "../../desktop/desktop.name.ts";

// The dashboard as an installed app (docs/app-window.md): what this browser can offer, and the few things its own window does differently.
// No service worker: the window always loads the current page. The last view's names and numbers are kept (view.store.ts).

/** The one address an app is installed from; `localhost` would be a second app with its own icon and permissions. */
const APP_HOST = "127.0.0.1";
const OTHER_NAMES = new Set(["localhost", "[::1]"]);
/** The first Safari with File › Add to Dock…. */
const SAFARI_WITH_DOCK = 17;
/** What an address without a port means. */
const HTTP_PORT = "80";
const STANDALONE ="(display-mode: standalone)";

/** `prompt` = one click; `address` = go to the one address first; `safari`, `chrome`, `edge` = said in words; null = nothing to offer. */
export type InstallKind = "prompt" | "address" | "safari" | "chrome" | "edge" | "unsupported" | null;
export interface InstallEnv {
  hostname: string; ua: string;
  /** This computer serves the page, on its saved port. Another computer's (a tunnel) would be a second icon with the same name. */
  own: boolean;
  /** This is an app window already. */
  standalone: boolean;
  /** Inside the macOS app (native/macos). */
  native: boolean;
  /** The browser said it can ask. */
  prompt: boolean;
}

export function installKind({ hostname, ua, own, standalone, native, prompt }: InstallEnv): InstallKind {
  if (native || standalone || !own) return null;
  if (OTHER_NAMES.has(hostname)) return "address";
  if (prompt) return "prompt";
  if (/Edg\//.test(ua)) return "edge";
  if (/Chrome\//.test(ua)) return "chrome";
  const safari = /Macintosh.*Version\/(\d+).*Safari\//.exec(ua);
  return safari && Number(safari[1]) >= SAFARI_WITH_DOCK ? "safari" : "unsupported";
}

/** Whether More has the entry. Chrome and Edge without their question have it installed, or cannot: Settings explains, the menu keeps quiet. */
export const inMenu = (kind: InstallKind): boolean => kind !== null && kind !== "chrome" && kind !== "edge";

/** This page at the one address. */
export const oneAddress = (at: Pick<Location, "port" | "hash">): string => `http://${APP_HOST}${at.port ? `:${at.port}` : ""}/${at.hash}`;

interface PromptEvent extends Event { prompt(): Promise<unknown> }
let waiting: PromptEvent | null = null;
const listeners = new Set<() => void>();
const keep = (e: PromptEvent | null) => { waiting = e; listeners.forEach((l) => l()); };

/** This window is an app window: the installed app, or one without browser bars. */
export const isAppWindow = (): boolean => typeof matchMedia === "function" && matchMedia(STANDALONE).matches;

/** `local` is the server's word (null = not asked yet); a tunnel or another device is not local. */
export const isOwnPage = (local: boolean | null, savedPort: unknown, at: Pick<Location, "port">): boolean => local === true && String(savedPort) === (at.port || HTTP_PORT);

/** The dashboard's saved port, read once per page: changing it moves the page anyway. */
let savedPort: Promise<unknown> | null = null;
const readSavedPort = (): Promise<unknown> => (savedPort ??= getJson<ConfigView>(CONFIG_PATH).then(
  (c) => c.settings.find((s) => s.key === "dashboardPort")?.value,
  (err: unknown) => { savedPort = null; console.warn(`install: the saved port is unknown, so nothing is offered: ${(err as Error).message}`); },
));

const kindNow = (own: boolean): InstallKind => installKind({
  hostname: location.hostname, ua: navigator.userAgent, own, standalone: isAppWindow(), native: hasNativeBridge(), prompt: waiting !== null,
});

export function useInstallKind(): InstallKind {
  const { local } = useDashboardPlace();
  const [own, setOwn] = useState(false);
  useEffect(() => {
    if (!local) return;
    let alive = true;
    void readSavedPort().then((port) => { if (alive) setOwn(isOwnPage(local, port, location)); });
    return () => { alive = false; };
  }, [local]);
  return useSyncExternalStore((l) => { listeners.add(l); return () => void listeners.delete(l); }, () => kindNow(own), () => null);
}

/** Shows the browser's own question. Call from a click; an event asks only once, the browser sends a new one after a No. */
export async function askInstall(): Promise<void> {
  const event = waiting;
  if (!event) return;
  keep(null);
  try {
    await event.prompt();
  } catch (err) {
    console.warn(`install: the browser did not ask: ${(err as Error).message}`);
  }
}

/** Where a second start of the app should go: the place in its link, or null = stay (a plain click on the icon). */
export const launchHash = (target: string | undefined): string | null => (target && new URL(target).hash) || null;

interface LaunchQueue { setConsumer(fn: (p: { targetURL?: string }) => void): void }

/** Hears the browser's offer from the start (it comes before the page is drawn), and starts of an app whose window is open already. */
export function startInstallApp(): void {
  addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); keep(e as PromptEvent); });
  addEventListener("appinstalled", () => keep(null));
  (globalThis as { launchQueue?: LaunchQueue }).launchQueue?.setConsumer(({ targetURL }) => {
    const hash = launchHash(targetURL);
    if (hash) location.hash = hash;
  });
}

/** What the app window is called: the chat on screen, else `base`. */
export function windowTitle(route: Route, rows: readonly Pick<ManagerRow, "id" | "name" | "title" | "cwd" | "createdAt">[], base: string): string {
  const chat = isChatPath(route.path) ?rows.find((m) => m.id === route.params.get("chat")) : undefined;
  return chat ? chatTitle(chat) : base;
}

/** "mouse", "keyboard" and "claude-manager" in every language: an agent's click on a window titled with all three is refused (desktop.gate.ts). */
const DESKTOP_TITLE = words({ title: `${DESKTOP_NAME} (${DESKTOP_WORDS.en}) · claude-manager` }, { title: `${DESKTOP_NAME} (${DESKTOP_WORDS.id}) · claude-manager` });

/** The page's own title, in place of the app's name; "" keeps the name. An app window is called by the chat on screen. */
export function pageTitle(route: Route, rows: Parameters<typeof windowTitle>[1], appWindow: boolean): string {
  if (route.path === "/desktop") return DESKTOP_TITLE().title;
  return appWindow ? windowTitle(route, rows, "") : "";
}

/** True when a read got no answer at all (the service is off), not when it got an error. */
export function isOffline(err: Error | undefined): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) if (e instanceof TypeError) return true;
  return false;
}
