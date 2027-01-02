import { useState } from "react";
import { ShieldQuestion } from "lucide-react";
import { ASK_CHOICES, type AskChoice } from "../../desktop/desktop.types.ts";
import { words } from "../../lang/lang.ts";
import { Choice } from "@/components/choice.tsx";
import { Panel } from "@/components/panel.tsx";

const SAY = words(
  {
    title: "When does the agent ask first?", byDefault: "default",
    /** Names the card's own button (native/desktop/Card.swift). */
    onCard: "Click Yes on the card that appeared on this Mac.",
    choice: {
      risky: ["Only risky steps you did not ask for", "Your order is enough: the agent just does it, such as sending, deleting, answering a dialog or clearing all notifications. Still asked: payments, and risky steps you did not ask for or that are not clear."],
      unknown: ["Every risky step", "The agent always asks first, even when you gave the order. Also for buttons that do not say what they do."],
      nothing: ["Almost never", "The agent sends, pays and deletes right away. It still asks only in claude-manager's own window. Password fields and password apps stay closed."],
    } satisfies Record<AskChoice, [string, string]>,
  },
  {
    title: "Kapan agent bertanya dulu?", byDefault: "bawaan",
    onCard: "Klik Ya di kartu yang muncul di layar Mac ini.",
    choice: {
      risky: ["Hanya langkah berisiko yang tidak Anda minta", "Perintah Anda sudah cukup: agent langsung mengerjakannya, misalnya mengirim, menghapus, menjawab dialog, atau menutup semua notifikasi. Yang tetap ditanyakan: pembayaran, dan langkah berisiko yang tidak Anda minta atau belum jelas."],
      unknown: ["Setiap langkah berisiko", "Agent selalu bertanya dulu, walaupun Anda yang menyuruh. Juga untuk tombol yang tidak jelas gunanya."],
      nothing: ["Hampir tidak pernah", "Agent langsung mengirim, membayar, dan menghapus. Hanya di jendela claude-manager agent tetap bertanya. Kolom dan aplikasi password tidak dibuka."],
    },
  },
);

/**
 * What he wants to be asked before: three choices, applied at once. While it is saved the pressed one already looks chosen.
 * `here`: on the Mac itself, where "nothing" counts only after a click on its card. `choosing`: that card is open.
 */
export function DesktopChoice({ asks, busy, here, choosing, onChoose }: { asks: AskChoice; busy: boolean; here: boolean; choosing: boolean; onChoose: (ask: AskChoice) => void }) {
  const t = SAY();
  const [pressed, setPressed] = useState<AskChoice | null>(null);
  const shown = (busy && pressed) || asks;
  return (
    <Panel icon={ShieldQuestion} title={t.title} lead>
      <div className="grid gap-2 md:grid-cols-3" role="radiogroup" aria-label={t.title}>
        {ASK_CHOICES.map((c) => (
          <Choice key={c} name="desktop-ask" checked={shown === c} disabled={busy} title={t.choice[c][0]} badge={c === "risky" ? t.byDefault : undefined}
            text={t.choice[c][1]} onChange={() => { setPressed(here && c === "nothing" ? null : c); onChoose(c); }}
            waiting={c === "nothing" ? choosing && t.onCard : undefined} />
        ))}
      </div>
    </Panel>
  );
}
