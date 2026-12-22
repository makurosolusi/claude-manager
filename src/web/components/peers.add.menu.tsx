import { ManageButton } from "@/components/peers.contact.card.tsx";

/** How a computer is connected: an invite for one of the owner's devices, an invite for a friend, or the form for a code. */
export type AddKind = "mine" | "friend" | "join";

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
