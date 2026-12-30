import { isAppWindow } from "@/lib/install.app.ts";
import { keysOf, MORE_SHORTCUTS, topShortcuts, useAllKeys, type Shortcut } from "@/lib/shortcuts.list.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ all: "Show all shortcuts" }, { all: "Tampilkan semua shortcut" });

/** Keys as caps, one beside the other. */
export const KeyCaps = ({ keys }: { keys: readonly string[] }) =>
  keys.map((k) => <kbd key={k} className="inline-flex min-w-6 items-center justify-center rounded-sm bg-muted px-1.5 py-0.5 font-sans text-xs">{k}</kbd>);

function Rows({ items, mac }: { items: readonly Shortcut[]; mac: boolean }) {
  return (
    <dl className="flex flex-col">
      {items.map((s) => (
        <div key={s.what} className="flex min-h-9 items-center justify-between gap-4 border-b py-1 last:border-b-0">
          <dt className="text-sm">{s.what}</dt>
          <dd className="flex flex-none items-center gap-1"><KeyCaps keys={keysOf(s, mac)} /></dd>
        </div>
      ))}
    </dl>
  );
}

/** The list itself: the ten most useful, and the rest behind one button. */
export function ShortcutsList({ mac, all, onAll, app = isAppWindow() }: { mac: boolean; all: boolean; onAll: () => void; app?: boolean }) {
  useAllKeys();
  const top = topShortcuts(app);
  return (
    <>
      <Rows items={all ? [...top, ...MORE_SHORTCUTS] : top} mac={mac} />
      {!all && <button type="button" onClick={onAll} className="focus-ring min-h-8 self-start rounded-sm text-sm underline underline-offset-2 max-sm:min-h-11">{SAY().all}</button>}
    </>
  );
}
