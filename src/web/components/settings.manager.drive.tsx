import { useEffect, useState } from "react";
import { SettingBlock } from "@/components/settings.generic.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { MANAGER_DRIVE_EVENT, MANAGER_DRIVE_KEY, readManagerDrive, writeManagerDrive } from "@/lib/drive.pref.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";

const entry = ENTRIES.find((e) => e.id === "manager-drive")!;

/** Settings row: managers may open, point at and click things in this dashboard for you (on by default; kept in this browser only). */
export function ManagerDriveSetting() {
  const [on, setOn] = useState(readManagerDrive);
  useEffect(() => {
    const sync = () => setOn(readManagerDrive());
    const fromStorage = (e: StorageEvent) => { if (e.key === null || e.key === MANAGER_DRIVE_KEY) sync(); };
    window.addEventListener(MANAGER_DRIVE_EVENT, sync);
    window.addEventListener("storage", fromStorage);
    return () => { window.removeEventListener(MANAGER_DRIVE_EVENT, sync); window.removeEventListener("storage", fromStorage); };
  }, []);
  return (
    <SettingBlock entry={entry}>
      <Switch showState label={entry.label} checked={on} onCheckedChange={writeManagerDrive} />
    </SettingBlock>
  );
}
