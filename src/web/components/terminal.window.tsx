import { useSyncExternalStore } from "react";
import { AppWindow, PanelRightClose, SquareTerminal } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { TerminalWindowShell } from "@/components/terminal.window.shell.tsx";
import { useLang } from "@/lib/lang.use.ts";
import type { TerminalAddress } from "@/lib/terminal.window.address.ts";
import type { HeldTerminal } from "@/lib/terminal.window.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    gone: "This terminal is gone", goneLine: "It was closed, or the address is not complete.",
    elsewhere: "This terminal is already in another window", here: "Use it here", back: "The terminal is back in the dashboard",
  },
  {
    gone: "Terminal ini sudah tidak ada", goneLine: "Sudah ditutup, atau alamatnya tidak lengkap.",
    elsewhere: "Terminal ini sudah ada di jendela lain", here: "Pakai di sini", back: "Terminal sudah kembali ke dashboard",
  },
);

const Gone = () => <EmptyState icon={SquareTerminal} title={SAY().gone} line={SAY().goneLine} />;

function Held({ address, held }: { address: TerminalAddress; held: HeldTerminal }) {
  const socket = useManagersSocket();
  const place = useSyncExternalStore(held.on, held.place);
  if (place === "elsewhere") return <EmptyState icon={AppWindow} title={SAY().elsewhere} action={{ label: SAY().here, onClick: () => void held.useHere() }} />;
  if (place === "back") return <EmptyState icon={PanelRightClose} title={SAY().back} />;
  // Asking takes a moment: only the plain background shows.
  return place === "mine" ? <TerminalWindowShell socket={socket} address={address} gone={<Gone />} onBack={held.bringBack} /> : null;
}

/** All of a terminal's own window: the terminal, or one sentence on why it is not here. `of` null: the address names none. */
export function TerminalWindow({ of }: { of: { address: TerminalAddress; held: HeldTerminal } | null }) {
  useLang(); // its redraw reaches the whole tree, as in the app
  return <main className="flex h-dvh flex-col bg-background text-foreground">{of ? <Held {...of} /> : <Gone />}</main>;
}
