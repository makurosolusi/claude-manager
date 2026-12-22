import { ChevronDown } from "lucide-react";
import { ManageButton } from "@/components/peers.contact.card.tsx";
import { MENU_ITEM } from "@/components/reminder.snooze.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";

/** What Add device opens: an invite for one of the owner's devices, an invite for a friend, or the Join form. */
export type AddKind = "mine" | "friend" | "join";
const ITEMS: { kind: AddKind; label: string; line: string }[] = [
  { kind: "mine", label: "My device", line: "Another computer of yours" },
  { kind: "friend", label: "Friend", line: "Someone else's device: chat only until you allow more" },
  { kind: "join", label: "Join", line: "Paste a code made on another device" },
];

const choices = (onPick: (kind: AddKind) => void, role?: "menuitem") => ITEMS.map((i) => (
  <button key={i.kind} type="button" role={role} className={cn(MENU_ITEM, "flex-col items-start gap-0 rounded-sm")}
    onClick={(e) => { (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.(); onPick(i.kind); }}>
    <span className="font-medium">{i.label}</span>
    <span className="text-xs text-muted-foreground">{i.line}</span>
  </button>
));

/** The same three choices laid open on the page, for `#/contacts?add=1` and the empty state. */
export function AddDeviceChoices({ onPick, onClose }: { onPick: (kind: AddKind) => void; onClose: () => void }) {
  return (
    <section aria-label="Add device" className="flex w-full max-w-md flex-col rounded-lg border p-1">
      <div className="flex items-center justify-between gap-2 pl-3">
        <h2 className="text-sm font-semibold">Add device</h2>
        <Button type="button" size="sm" variant="ghost" className="max-sm:min-h-11" onClick={onClose}>Close</Button>
      </div>
      {choices(onPick)}
    </section>
  );
}

/** The three ways to connect, worded as what the owner wants to do (the People panel). */
export const CONNECT_CHOICES: readonly { kind: AddKind; label: string }[] = [
  { kind: "friend", label: "Invite a friend" },
  { kind: "join", label: "I have a code" },
  { kind: "mine", label: "Another computer of mine" },
];

export function ConnectChoices({ onPick, manageHint }: { onPick: (kind: AddKind) => void; manageHint?: string }) {
  return (
    <div role="group" aria-label="Connect a computer" className="flex flex-wrap gap-2">
      {CONNECT_CHOICES.map((c, i) => (
        <ManageButton key={c.kind} size="sm" variant={i === 0 ? "default" : "outline"} className="min-h-11" hint={manageHint} onClick={() => onPick(c.kind)}>{c.label}</ManageButton>
      ))}
    </div>
  );
}

/** The header's "Add device ▾" menu; on a paired phone it is one disabled button with the hint as tooltip. */
export function AddDeviceMenu({ onPick, manageHint }: { onPick: (kind: AddKind) => void; manageHint?: string }) {
  if (manageHint !== undefined) return <ManageButton size="sm" hint={manageHint}>Add device<ChevronDown aria-hidden /></ManageButton>;
  return (
    <Popover label="Add device" align="end" trigger={(t) => (
      <button type="button" {...t} aria-haspopup="menu" className={cn(buttonVariants({ size: "sm" }), "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring")}>
        Add device<ChevronDown aria-hidden />
      </button>
    )}>
      <div role="menu" aria-label="Add device" className="flex w-72 flex-col p-1">
        {choices(onPick, "menuitem")}
      </div>
    </Popover>
  );
}
