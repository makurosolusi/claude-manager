import { useEffect } from "react";
import { offerPaletteActions } from "@/lib/palette.actions.ts";
import { tabForAltKey, type PanelController } from "@/lib/workspace.panel.ts";

/** Alt+1 to Alt+5 open the panel on that tab, and the palette offers "Show changes", "New terminal", "Watch agent browser" and the project's files while the workspace is on screen. */
export function usePanelShortcuts(ctl: Pick<PanelController, "setOpen" | "setTab" | "showAgent" | "openFile">, newShell: () => void) {
  const { setOpen, setTab, showAgent, openFile } = ctl;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const to = tabForAltKey(e);
      if (!to) return;
      e.preventDefault();
      setTab(to);
      setOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [setOpen, setTab]);
  useEffect(() => offerPaletteActions([
    { id: "panel-changes", label: "Show changes", hint: "Files panel", keywords: "diff git review", run: () => { setTab("changes"); setOpen(true); } },
    { id: "panel-terminal", label: "New terminal", hint: "Files panel", keywords: "shell console", run: () => { setTab("terminal"); setOpen(true); newShell(); } },
    { id: "panel-agent-browser", label: "Watch agent browser", hint: "Files panel", keywords: "browser session live agent web", run: () => showAgent?.() },
  ], openFile), [setOpen, setTab, showAgent, newShell, openFile]);
}
