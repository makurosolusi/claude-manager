import { INSTALL_ID, INSTALL_NAME, InstallHow } from "@/components/install.app.tsx";
import { SettingBlock } from "@/components/settings.generic.tsx";
import { askInstall, oneAddress, useInstallKind } from "@/lib/install.app.ts";
import type { SettingEntry } from "@/lib/settings.registry.ts";

// Kept apart from install.app.tsx, which is in the first load: the settings controls are not.

const ENTRY: SettingEntry = {
  id: INSTALL_ID, section: "general", label: INSTALL_NAME, help: "The dashboard in its own window, with its own icon and the number of things that wait for you. It updates by itself.",
  store: "browser", scope: "browser", gate: "none",
};

/** Settings › General, first row; nothing in the app itself. */
export function InstallSetting() {
  const kind = useInstallKind();
  if (!kind) return null;
  return (
    <div className="overflow-hidden rounded-lg bg-card">
      <SettingBlock entry={ENTRY} stack={kind !== "prompt"}><InstallHow kind={kind} href={oneAddress(location)} onInstall={() => void askInstall()} /></SettingBlock>
    </div>
  );
}
