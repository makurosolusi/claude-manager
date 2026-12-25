import { useState } from "react";
import { SettingBlock } from "@/components/settings.generic.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { readCopyOnSelect, writeCopyOnSelect } from "@/lib/selection.actions.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";

const entry = ENTRIES.find((e) => e.id === "copy-select")!;

/** Settings row: copy selected chat or document text to the clipboard at once (off by default; kept in this browser only). */
export function CopyOnSelectSetting() {
  const [on, setOn] = useState(readCopyOnSelect);
  return (
    <SettingBlock entry={entry}>
      <Switch showState label={entry.label} checked={on} onCheckedChange={(v) => { setOn(v); writeCopyOnSelect(v); }} />
    </SettingBlock>
  );
}
