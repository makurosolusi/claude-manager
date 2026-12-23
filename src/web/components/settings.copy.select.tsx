import { useId, useState } from "react";
import { SettingBlock } from "@/components/settings.generic.tsx";
import { readCopyOnSelect, writeCopyOnSelect } from "@/lib/selection.actions.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";

const entry = ENTRIES.find((e) => e.id === "copy-select")!;

/** Settings row: copy selected chat or document text to the clipboard at once (off by default; kept in this browser only). */
export function CopyOnSelectSetting() {
  const name = useId();
  const [on, setOn] = useState(readCopyOnSelect);
  return (
    <SettingBlock entry={entry}>
      <input id={name} type="checkbox" role="switch" aria-label={entry.label} className="size-4 max-sm:size-6" checked={on} onChange={(e) => { setOn(e.target.checked); writeCopyOnSelect(e.target.checked); }} />
    </SettingBlock>
  );
}
