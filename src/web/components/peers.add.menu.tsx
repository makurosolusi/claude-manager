import { Button } from "@/components/ui/button.tsx";

/** How a computer is connected: an invite for one of the owner's devices, an invite for a friend, or the form for a code. */
export type AddKind = "mine" | "friend" | "join";

/** The three ways to connect, worded as what the owner wants to do (the People panel). */
export const CONNECT_CHOICES: readonly { kind: AddKind; label: string }[] = [
  { kind: "friend", label: "Connect someone" },
  { kind: "join", label: "I have a code" },
  { kind: "mine", label: "Another computer of mine" },
];

/** `phone`: a paired phone, which may only invite a friend. */
export function ConnectChoices({ onPick, phone }: { onPick: (kind: AddKind) => void; phone: boolean }) {
  return (
    <div role="group" aria-label="Connect a computer" className="flex flex-wrap gap-2">
      {CONNECT_CHOICES.filter((c) => !phone || c.kind === "friend").map((c, i) => (
        <Button key={c.kind} size="sm" variant={i === 0 ? "default" : "outline"} className="min-h-11" onClick={() => onPick(c.kind)}>{c.label}</Button>
      ))}
    </div>
  );
}
