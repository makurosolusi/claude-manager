import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { KeyHint } from "@/components/ui/key.hint.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { ariaKeys, useKeyLabel, type ActionId } from "@/lib/shortcuts.keys.ts";

/** Shortcut text as the `aria-keyshortcuts` value ("⌘⇧B" -> "Meta+Shift+B", "⌥M" -> "Alt+M"). */
const kbdAria = (kbd: string) => kbd.replace("⌘", "Meta+").replace("⇧", "Shift+").replace("⌥", "Alt+");

/** Props of IconButton: the button's own props plus its name, shortcut, tooltip side and pressed state. */
export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "aria-pressed"> {
  /** The button's accessible name; also the tooltip text. */
  label: string;
  /** A fixed key shown next to the label in the tooltip ("⌘S"). */
  kbd?: string;
  /** The action this button does: the tooltip and `aria-keyshortcuts` show the key that works now. */
  keyId?: ActionId;
  side?: "top" | "bottom" | "right";
  /** Toggle state; sets `aria-pressed` and the pressed look. Leave it out for a plain action. */
  pressed?: boolean;
  children: ReactNode;
}

/** An icon button with a `size-hit` hit area (`size-touch` on phones), its name and shortcut in a tooltip, and the shared focus ring. */
export function IconButton({ label, kbd, keyId, side = "bottom", pressed, children, className, ...rest }: IconButtonProps) {
  const key = useKeyLabel(keyId); // also draws the button again when the key changes, for `aria-keyshortcuts`
  return (
    <Tooltip side={side} content={kbd || key ? <span className="flex items-center gap-2">{label}{key ? <KeyHint id={keyId} /> : <kbd className="font-sans text-muted-foreground">{kbd}</kbd>}</span> : label}>
      <button type="button" aria-label={label} aria-pressed={pressed} aria-keyshortcuts={keyId ? ariaKeys(keyId) : kbd ? kbdAria(kbd) : undefined}
        className={cn("inline-flex size-hit flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-50 aria-expanded:bg-accent aria-expanded:text-foreground aria-pressed:bg-tone-info-bg aria-pressed:text-tone-info-fg max-sm:size-touch", className)} {...rest}>
        {children}
      </button>
    </Tooltip>
  );
}

/** A row of icon buttons with the shared `gap-1`. */
export function IconBar({ className, children, ...rest }: { className?: string; children: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, "className" | "children">) {
  return <div className={cn("flex items-center gap-1", className)} {...rest}>{children}</div>;
}
