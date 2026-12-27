import { useEffect, useRef } from "react";
import type { ToastSpec } from "@/components/workspace.panel.ui.tsx";
import { stopWhy } from "@/lib/workspace.suggest.ts";
import { words } from "../../lang/lang.ts";
import { personName } from "../../host/manager.people.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import type { ShellHint, useShells } from "@/lib/workspace.shells.ts";

type ShellItems = ReturnType<typeof useShells>["state"]["items"];

const SAY = words(
  {
    hint: (by: string, verb: string, text: string) => `${by} ${verb}: ${text}`,
    ran: "ran", suggests: "suggests",
    stopped: (command: string, why: string) => `\`${command}\` ${why}.`,
    restart: "Restart",
    show: "Show terminal",
  },
  {
    hint: (by, verb, text) => `${by} ${verb}: ${text}`,
    ran: "menjalankan", suggests: "menyarankan",
    stopped: (command, why) => `\`${command}\` ${why}.`,
    restart: "Mulai ulang",
    show: "Buka terminal",
  },
);

/** A short, self-closing toast when an agent acts in one of the project's terminals through the MCP terminal tools ("beo ran: ...", "beo suggests: ..."). */
export function useAgentInputToast(socket: ManagersSocket, enabled: boolean, toast: (t: ToastSpec) => void): void {
  useEffect(() => {
    if (!enabled) return;
    return socket.on("sh.hint", (f: { id: string; hint: ShellHint }) => {
      if (f.hint.kind !== "agent-input") return;
      const t = SAY();
      const verb = f.hint.verb === undefined || f.hint.verb === "ran" ? t.ran : f.hint.verb === "suggests" ? t.suggests : f.hint.verb;
      toast({ text: t.hint(personName(f.hint.by), verb, f.hint.text) });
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
      toast({ tone: "danger", text: SAY().stopped(command, stopWhy(s)), action: { label: SAY().restart, onClick: () => act.restart(command) }, also: { label: SAY().show, onClick: () => act.show(s.id) } });
    }
  }, [items]);
}
