import { useState } from "react";
import { Ellipsis } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ManagerModelPicker } from "@/components/manager.model.picker.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { useHandoffMenu } from "@/components/handoff.menu.tsx";
import type { Mode } from "@/lib/managers.term.ts";

const MENU_ITEM =
  "flex min-h-11 w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";

/** Runs a menu action and closes the "More actions" popover (it is a native `popover`, so light-dismiss alone leaves it open after an item click). */
export function closeMenu(e: { currentTarget: Element }, action: () => void): void {
  (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.();
  action();
}

const SAY = words(
  {
    body: "It stops and is removed from your managers list. Claude Code keeps the conversation in its history.", region: "Manager actions", more: "More actions", rename: "Rename",
    makeDefault: "Make default", makeDefaultHint: "The one that opens for this project.", destructive: "Destructive", forget: "Forget", title: "Forget this manager?", confirm: "Forget manager",
  },
  {
    body: "Manager dihentikan dan dikeluarkan dari daftar manager Anda. Claude Code tetap menyimpan percakapannya di riwayat.", region: "Aksi manager", more: "Aksi lainnya", rename: "Ganti nama",
    makeDefault: "Jadikan bawaan", makeDefaultHint: "Yang dibuka untuk proyek ini.", destructive: "Aksi berbahaya", forget: "Hapus dari daftar", title: "Hapus manager ini dari daftar?", confirm: "Hapus manager",
  },
);
/** Body of the Forget confirm: says what is lost and what stays. */
export const forgetBody = (): string => SAY().body;

interface Props {
  manager: ManagerRecord;
  busy: string | null;
  onRename: () => void;
  /** Makes this the project's default manager (pins it). */
  onDefault: () => void;
  onForget: () => void;
  /** Restarts the manager in the other mode (Continue in web / Return to terminal, once the handoff checks pass). */
  onMode: (mode: Mode) => void;
  /** Sets the manager's model (`null` = role default); without it the menu has no model picker. */
  onModel?: (model: string | null) => void;
  modelBusy?: boolean;
}

/** "More actions": Rename, Make default, Model, Switch mode, and Forget apart in a destructive section; mode switch and Forget confirm first. */
export function SessionMenu({ manager: m, busy, onRename, onDefault, onForget, onMode, onModel, modelBusy = false }: Props) {
  const [confirm, setConfirm] = useState<"forget" | null>(null);
  const handoff = useHandoffMenu(m, busy === "mode", onMode, m.id);
  const say = SAY();
  return (
    <>
      <Popover
        label={say.region}
        align="end"
        trigger={(t) => (
          <Button size="icon-sm" variant="ghost" aria-label={say.more}className="max-sm:size-11" {...t}>
            <Ellipsis aria-hidden />
          </Button>
        )}
      >
        <div role="menu" className="flex w-60 flex-col py-1">
          <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onRename)}>{say.rename}</button>
          {!m.pinned && (
            <button type="button" role="menuitem" className={MENU_ITEM} disabled={busy === "pin"} onClick={(e) => closeMenu(e, onDefault)}>
              {say.makeDefault}
              <span className="text-xs text-muted-foreground">{say.makeDefaultHint}</span>
            </button>
          )}
          {onModel && <ManagerModelPicker manager={m} busy={modelBusy} itemClass={MENU_ITEM} onPick={(model, e) => closeMenu(e, () => onModel(model))} />}
          {handoff.entry(MENU_ITEM, closeMenu)}
          <div role="group" aria-label={say.destructive}className="mt-1 border-t">
            <button type="button" role="menuitem" className={`${MENU_ITEM} text-tone-danger-fg`} disabled={busy === "forget"} onClick={(e) => closeMenu(e, () => setConfirm("forget"))}>{say.forget}</button>
          </div>
        </div>
      </Popover>
      {/* Outside the popover: a modal inside a hidden popover would never show. */}
      {handoff.dialogs}
      <ConfirmDialog
        open={confirm === "forget"}
        destructive
        title={say.title}
        body={say.body}
        confirmLabel={say.confirm}
        busy={busy === "forget"}
        onConfirm={() => { setConfirm(null); onForget(); }}
        onCancel={() => setConfirm(null)}
      />
    </>
  );
}
