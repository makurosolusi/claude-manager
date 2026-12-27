import { useId } from "react";
import { Captions } from "lucide-react";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { useSubtitlesPref } from "@/components/subtitle.bar.tsx";
import { ENTRIES } from "@/lib/settings.registry.ts";
import { setSubtitlesOn } from "@/lib/subtitle.store.ts";

const entry = ENTRIES.find((e) => e.id === "voice-subtitles")!;

/** Settings › Voice: the Subtitles switch (on by default; kept in this browser only). */
export function SubtitlesSetting() {
  const name = useId();
  const on = useSubtitlesPref();
  return (
    <SettingGroup title="Subtitles" icon={Captions}>
      <SettingBlock entry={entry}>
        <input id={name} type="checkbox" role="switch" aria-label={entry.label} className="size-4 max-sm:size-6" checked={on} onChange={(e) => setSubtitlesOn(e.target.checked)} />
      </SettingBlock>
    </SettingGroup>
  );
}
