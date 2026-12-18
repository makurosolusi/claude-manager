import { useEffect, useRef } from "react";
import type { ToastSpec } from "@/components/workspace.panel.ui.tsx";
import { stopWhy } from "@/lib/workspace.suggest.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import type { ShellHint, useShells } from "@/lib/workspace.shells.ts";

type ShellItems = ReturnType<typeof useShells>["state"]["items"];

/** A short, self-closing toast when an agent acts in one of the project's terminals through the MCP terminal tools ("beo ran: ...", "beo suggests: ..."). */
export function useAgentInputToast(socket: ManagersSocket, enabled: boolean, toast: (t: ToastSpec) => void): void {
  useEffect(() => {
    if (!enabled) return;
    return socket.on("sh.hint", (f: { id: string; hint: ShellHint }) => {
      if (f.hint.kind === "agent-input") toast({ text: `${f.hint.by} ${f.hint.verb ?? "ran"}: ${f.hint.text}` });
    });
  }, [socket, enabled]);
}

/** Toasts a task that was seen running and then crashed, with Restart and Show terminal; tasks already dead when the panel opened stay quiet. */
export function useShellCrashToast(items: ShellItems, toast: (t: ToastSpec) => void, act: { restart: (command: string) => void; show: (id: string) => void }): void {
  const seenRunning = useRef(new Set<string>());
  useEffect(() => {
    for (const s of items) {
      if (s.state === "running") { seenRunning.current.add(s.id); continue; }
      if (s.command === null || !(s.exit?.code || s.exit?.signal) || !seenRunning.current.delete(s.id)) continue;
      const command = s.command;
      toast({ tone: "danger", text: `\`${command}\` ${stopWhy(s)}.`, action: { label: "Restart", onClick: () => act.restart(command) }, also: { label: "Show terminal", onClick: () => act.show(s.id) } });
    }
  }, [items]);
}
