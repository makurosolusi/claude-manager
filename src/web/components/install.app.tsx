import { useCallback, useEffect, useState } from "react";
import { Download } from "lucide-react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { SettingBlock } from "@/components/settings.generic.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { MoreEntry } from "@/components/workspace.header.more.tsx";
import { askInstall, inMenu, isAppWindow, isOffline, oneAddress, useInstallKind, type InstallKind } from "@/lib/install.app.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import type { SettingEntry } from "@/lib/settings.registry.ts";

// Installing the dashboard as an app: its row in Settings › General, its entry in the header's More menu, and the line its window shows
// while the service is off. Nothing here asks by itself.

export const INSTALL_ID = "install-app";
const NAME = "Install app";
const ENTRY: SettingEntry = {
  id: INSTALL_ID, section: "general", label: NAME, help: "The dashboard in its own window, with its own icon and the number of things that wait for you. It updates by itself.",
  store: "browser", scope: "browser", gate: "none",
};
export const OFFLINE_COMMAND = "claude-manager open --app";
/** A restart takes a few seconds; only a longer silence is worth a line. */
const OFFLINE_AFTER_MS = 12_000;

const STEPS: Record<"safari" | "chrome" | "edge", { steps: string[]; note?: string }> = {
  safari: { steps: ["In the menu bar, choose File › Add to Dock…", "Choose Add."] },
  chrome: { steps: ["Choose ⋮ › Cast, save and share › Install page as app…", "Choose Install."], note: "Installed already? Open it from its icon." },
  edge: { steps: ["Choose … › More tools › Apps › Install this site as an app.", "Choose Install."], note: "Installed already? Open it from its icon." },
};

const Command = () => (
  <span className="flex items-center gap-1"><code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">{OFFLINE_COMMAND}</code><CopyButton text={OFFLINE_COMMAND} label="Copy the command" /></span>
);

/** How to install it in this browser. */
export function InstallHow({ kind, href, onInstall }: { kind: Exclude<InstallKind, null>; href: string; onInstall: () => void }) {
  if (kind === "prompt") return <Button size="sm" onClick={onInstall} className="max-sm:min-h-11">Install</Button>;
  if (kind === "address") return <p className="text-sm text-muted-foreground">Install it from its own address, so there is one app: <a href={href} className="font-medium text-foreground underline underline-offset-4">Open 127.0.0.1</a></p>;
  if (kind === "unsupported") return <div className="flex flex-col gap-1 text-sm text-muted-foreground"><p>This browser can't install it. In Terminal, this opens it in its own window:</p><Command /></div>;
  const { steps, note } = STEPS[kind];
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <ol className="list-decimal pl-5">{steps.map((s) => <li key={s}>{s}</li>)}</ol>
      {note && <p>{note}</p>}
    </div>
  );
}

/** Settings › General, first row; nothing in the app itself. */
export function InstallSetting() {
  const kind = useInstallKind();
  if (!kind) return null;
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <SettingBlock entry={ENTRY} stack={kind !== "prompt"}><InstallHow kind={kind} href={oneAddress(location)} onInstall={() => void askInstall()} /></SettingBlock>
    </div>
  );
}

/** The entry in the header's More menu: the browser's question at once, else the row in Settings that says how. */
export function InstallEntry() {
  const kind = useInstallKind();
  if (!inMenu(kind)) return null;
  const select = () => { if (kind === "prompt") void askInstall(); else location.hash = `${settingsHref()}?focus=${INSTALL_ID}`; };
  return <MoreEntry id="install" icon={Download} name={NAME} onSelect={select} />;
}

export function OfflineLine({ here, onClose }: { here: boolean; onClose: () => void }) {
  return (
    <Toast tone="warning" autoDismissMs={0} onClose={onClose}>
      <span className="font-medium">claude-manager is not running</span>
      <span className="block">{here ? "Start it in Terminal. This window then goes on by itself." : "Start it on its computer. This window then goes on by itself."}</span>
      {here && <Command />}
    </Toast>
  );
}

/** In an app window, which has no browser to say it: the service is off. `error` is the shell's last failed read. */
export function OfflineNotice({ error }: { error: Error | undefined }) {
  const { local } = useDashboardPlace(); // through a tunnel the dashboard to start is on the other computer
  const off = isOffline(error);
  const [show, setShow] = useState(false);
  useEffect(() => {
    setShow(false);
    if (!off || !isAppWindow()) return;
    const timer = setTimeout(() => setShow(true), OFFLINE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [off]);
  const close = useCallback(() => setShow(false), []);
  return show ? <OfflineLine here={local === true} onClose={close} /> : null;
}
