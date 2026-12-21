import { useEffect, useState } from "react";
import { SettingBlock } from "@/components/settings.generic.tsx";
import { cn } from "@/lib/cn.ts";
import { MANAGER_DRIVE_EVENT, MANAGER_DRIVE_KEY, readManagerDrive, writeManagerDrive } from "@/lib/drive.pref.ts";
import { SELECTED } from "@/lib/selected.style.ts";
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
      <button
        type="button" role="switch" aria-checked={on} aria-label={entry.label} onClick={() => writeManagerDrive(!on)}
        className="group flex shrink-0 items-center justify-center outline-hidden max-sm:size-11"
      >
        <span className={cn("relative block h-5 w-9 rounded-full border transition-colors group-focus-visible:outline-2 group-focus-visible:outline-solid group-focus-visible:outline-ring", on ? SELECTED : "bg-muted")}>
          <span aria-hidden className={cn("absolute top-0.5 left-0.5 size-3.5 rounded-full shadow-xs transition-transform motion-reduce:transition-none", on ? "translate-x-4 bg-tone-info-fg" : "bg-background")} />
        </span>
      </button>
    </SettingBlock>
  );
}
