import { useState } from "react";
import { ShieldQuestion } from "lucide-react";
import { ASK_CHOICES, type AskChoice } from "../../desktop/desktop.types.ts";
import { words } from "../../lang/lang.ts";
import { Choice } from "@/components/choice.tsx";
import { Panel } from "@/components/panel.tsx";

const SAY = words(
  {
    title: "Ask me before", byDefault: "default",
    /** Names the card's own button (native/desktop/Card.swift). */
    onCard: "Click Yes on the card that appeared on this Mac.",
    choice: {
      risky: ["Risky things only", "Sending, calling, paying, posting, deleting, leaving a call, signing out, giving access or running a command. Anything else goes without a question."],
      unknown: ["Risky and unknown things", "Also when a button does not say what it does. That means more questions."],
      nothing: ["Nothing", "Agents send, pay and delete without asking. Password fields and password managers stay closed, and in claude-manager's own window agents still ask."],
    } satisfies Record<AskChoice, [string, string]>,
  },
  {
    title: "Tanya saya sebelum", byDefault: "bawaan",
    onCard: "Klik Ya di kartu yang muncul di layar Mac ini.",
    choice: {
      risky: ["Hal berisiko saja", "Mengirim, menelepon, membayar, menerbitkan, menghapus, keluar dari panggilan atau akun, memberi akses, atau menjalankan perintah. Selain itu berjalan tanpa bertanya."],
      unknown: ["Hal berisiko dan yang belum dikenal", "Juga saat sebuah tombol tidak menyebut kegunaannya. Pertanyaannya jadi lebih sering."],
      nothing: ["Tidak ada", "Agent mengirim, membayar, dan menghapus tanpa bertanya. Kolom password dan pengelola password tetap tertutup, dan di jendela claude-manager sendiri agent tetap bertanya."],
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
    <Panel icon={ShieldQuestion} title={t.title}>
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
