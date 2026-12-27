import { RotateCcw } from "lucide-react";
import type { GoOnSettings as GoOn } from "../../config/config.smart.ts";
import { Panel, useSaved } from "@/components/budget.panel.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import type { SmartPatch } from "@/lib/smart.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "Go on by itself after a pause",
    hint: "A chat a limit stopped in the middle of an open request goes on once, within 12 hours. It costs money again. A chat you stopped stays stopped.",
    afterAdd: "When I press +$5 for today", newDay: "At midnight, when a new day begins",
  },
  {
    title: "Lanjut sendiri setelah jeda",
    hint: "Chat yang dihentikan batas di tengah permintaan yang masih terbuka dilanjutkan sekali, dalam 12 jam. Ini memakan biaya lagi. Chat yang Anda hentikan tetap berhenti.",
    afterAdd: "Saat saya menekan +$5 untuk hari ini", newDay: "Tengah malam, saat hari baru mulai",
  },
);
const KEYS: readonly (keyof GoOn)[] = ["afterAdd", "newDay"];

/** Whether work a limit cut goes on without him; each change saves at once. */
export function GoOnAfterPause({ goOn, readOnly, busy, onSave }: { goOn: GoOn; readOnly: boolean; busy: boolean; onSave: (patch: SmartPatch) => Promise<boolean> }) {
  const { saved, save } = useSaved(onSave);
  const t = SAY();
  return (
    <Panel icon={RotateCcw} title={t.title}hint={t.hint} saved={saved}>
      {KEYS.map((key) => (
        <Switch key={key} showLabel label={t[key]} checked={goOn[key]} disabled={readOnly} busy={busy} onCheckedChange={(on) => void save({ goOn: { [key]: on } })} />
      ))}
    </Panel>
  );
}
