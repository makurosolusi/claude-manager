import { useId, useState } from "react";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { readCopyOnSelect, writeCopyOnSelect } from "@/lib/selection.actions.ts";

/** Settings row: copy selected chat or document text to the clipboard at once (on by default; kept in this browser only). */
export function CopyOnSelectSetting() {
  const name = useId();
  const [on, setOn] = useState(readCopyOnSelect);
  return (
    <SettingGroup title="Selection">
      <div className="flex items-center justify-between gap-6 px-4 py-3">
        <label htmlFor={name} className="flex flex-col text-sm">
          <span className="font-medium text-foreground">Copy selected text</span>
          <span className="text-xs text-muted-foreground">Selecting text in a chat or a document copies it and shows quick actions. Saved in this browser only.</span>
        </label>
        <input id={name} type="checkbox" role="switch" className="size-4 max-sm:size-6" checked={on} onChange={(e) => { setOn(e.target.checked); writeCopyOnSelect(e.target.checked); }} />
      </div>
    </SettingGroup>
  );
}
