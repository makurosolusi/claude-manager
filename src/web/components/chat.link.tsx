import { useState, type MouseEvent } from "react";
import { words } from "../../lang/lang.ts";
import { ExternalLink, Globe } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { goesDirect, openInManagerBrowser, type PostSession } from "@/lib/chat.links.open.ts";

const ITEM = "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent focus-ring-inset max-sm:min-h-touch";

const SAY = words(
  { region: "Open link", manager: "Open in claude-manager browser", system: "Open in default browser", failed: (why: string) => `Not opened: ${why}`, open: (label: string) => `Open ${label}` },
  { region: "Buka tautan", manager: "Buka di browser claude-manager", system: "Buka di browser bawaan", failed: (why) => `Belum terbuka: ${why}`, open: (label) => `Buka ${label}` },
);

/** The two ways to open a link: a claude-manager browser session, or the OS default browser. */
export function LinkMenu({ url, post }: { url: string; post?: PostSession }) {
  const [state, setState] = useState<"idle" | "busy" | string>("idle");
  const open = () => {
    setState("busy");
    void openInManagerBrowser(url, post).then((r) => {
      if (r.ok) { setState("idle"); location.hash = r.href; } else setState(r.why);
    });
  };
  return (
    <div role="menu" aria-label={SAY().region}className="flex flex-col p-1">
      <p className="truncate px-2 py-1 text-xs text-muted-foreground" title={url}>{url}</p>
      <button type="button" role="menuitem" disabled={state === "busy"} onClick={open} className={ITEM}>
        <Globe aria-hidden className="size-4 shrink-0" />{SAY().manager}
      </button>
      <a role="menuitem" href={url} target="_blank" rel="noopener noreferrer" className={ITEM}>
        <ExternalLink aria-hidden className="size-4 shrink-0" />{SAY().system}
      </a>
      {state !== "idle" && state !== "busy" && <p role="alert" className="px-2 py-1 text-xs text-destructive">{SAY().failed(state)}</p>}
    </div>
  );
}

/**
 * A link in a chat message. A plain click opens the menu; Ctrl/Cmd-click and middle-click follow the address in the default browser;
 * Enter on the focused link opens the menu. `url` is already checked (http or https); `label` is shown as text.
 */
export function ChatLink({ url, label, post }: { url: string; label: string; post?: PostSession }) {
  return (
    <Popover label={SAY().open(label)}trigger={({ popoverTarget, "aria-expanded": expanded }) => {
      const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
        if (goesDirect(e) || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        document.getElementById(popoverTarget)?.togglePopover?.();
      };
      return (
        <a href={url} target="_blank" rel="noopener noreferrer" aria-haspopup="menu" aria-expanded={expanded}
          ref={(el) => el?.setAttribute("popovertarget", popoverTarget)} onClick={onClick}
          className="break-all text-primary underline underline-offset-2 hover:opacity-80 focus-ring rounded-xs">{label}</a>
      );
    }}>
      <LinkMenu url={url} post={post} />
    </Popover>
  );
}
