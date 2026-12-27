import { useId } from "react";
import { PictureInPicture2 } from "lucide-react";
import { setCompanionOn, useCompanionPref } from "@/components/companion.layer.tsx";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { ENTRIES } from "@/lib/settings.registry.ts";
import { words } from "../../lang/lang.ts";

// Kept apart from companion.layer.tsx, which is in the first load: the settings controls are not.

const SAY = words({ companion: "Companion" }, { companion: "Pendamping" });

const entry = ENTRIES.find((e) => e.id === "voice-companion")!;

/** Settings › Voice: the Companion switch (on by default; kept in this browser only). */
export function CompanionSetting() {
  const name = useId();
  const on = useCompanionPref();
  return (
    <SettingGroup title={SAY().companion} icon={PictureInPicture2}>
      <SettingBlock entry={entry}>
        <input id={name} type="checkbox" role="switch" aria-label={entry.label} className="size-4 max-sm:size-6" checked={on} onChange={(e) => setCompanionOn(e.target.checked)} />
      </SettingBlock>
    </SettingGroup>
  );
}
