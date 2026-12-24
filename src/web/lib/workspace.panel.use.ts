import { useEffect } from "react";
import { offerPaletteActions } from "@/lib/palette.actions.ts";
import { tabForAltKey, type PanelController } from "@/lib/workspace.panel.ts";
import { useLang } from "@/lib/lang.use.ts";
import { words } from "../../lang/lang.ts";

// The search words are both languages' on the Indonesian side, so either finds the action.
const SAY = words(
  {
    hint: "Files panel",
    changes: "Show changes", changesKeys: "diff git review",
    terminal: "New terminal", terminalKeys: "shell console",
    agent: "Watch agent browser", agentKeys: "browser session live agent web",
  },
  {
    hint: "Panel file",
    changes: "Lihat perubahan", changesKeys: "diff git review show changes",
    terminal: "Terminal baru", terminalKeys: "shell console new terminal",
    agent: "Tonton browser agent", agentKeys: "browser session live agent web watch sesi",
  },
);

/** Alt+1 to Alt+5 open the panel on that tab, and the palette offers "Show changes", "New terminal", "Watch agent browser" and the project's files while the workspace is on screen. */
export function usePanelShortcuts(ctl: Pick<PanelController, "setOpen" | "setTab" | "showAgent" | "openFile">, newShell: () => void) {
  const { setOpen, setTab, showAgent, openFile } = ctl;
  const lang = useLang();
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
  useEffect(() => {
    const t = SAY(lang);
    return offerPaletteActions([
      { id: "panel-changes", label: t.changes, hint: t.hint, keywords: t.changesKeys, run: () => { setTab("changes"); setOpen(true); } },
      { id: "panel-terminal", label: t.terminal, hint: t.hint, keywords: t.terminalKeys, run: () => { setTab("terminal"); setOpen(true); newShell(); } },
      { id: "panel-agent-browser", label: t.agent, hint: t.hint, keywords: t.agentKeys, run: () => showAgent?.() },
    ], openFile);
  }, [lang, setOpen, setTab, showAgent, newShell, openFile]);
}
