import { ChevronDown, MousePointer2 } from "lucide-react";
import { useState } from "react";
import { VoiceChip } from "@/components/pointing.chip.tsx";
import { END_ICON, endLine, Steps } from "@/components/quick.row.tsx";
import { hasHisLine, HisLine } from "@/components/workspace.fate.tsx";
import { UserBubble } from "@/components/workspace.message.tsx";
import { stepSay, whySay } from "@/lib/quick.say.ts";
import { words } from "../../lang/lang.ts";
import type { QuickPast } from "../../voice/quick.types.ts";

// An ended voice order where he said it in the chat (T-2373): his words, how it ended, its steps.

const SAY = words(
  { chip: "Voice order", typed: "On screen", onMac: (ended: string, mac: string) => `${ended} on ${mac}`, inApp: (ended: string, app: string, mac: string) => `${ended} in ${app} · ${mac}` },
  { chip: "Perintah suara", typed: "Di layar", onMac: (ended, mac) => `${ended} di ${mac}`, inApp: (ended, app, mac) => `${ended} di ${app} · ${mac}` },
);

export function QuickPastRow({ order, name }: { order: QuickPast; name?: string }) {
  const t = SAY();
  const [open, setOpen] = useState(false);
  const did = order.did.map((line, i) => stepSay(line, order.did.slice(0, i)));
  const unsure = order.unsure.map((line, i) => stepSay(line, [...order.did, ...order.unsure.slice(0, i)]));
  const how = order.end === "handed" ? "not-done" : order.end;
  const ended = endLine(how === "not-done" ? { how, why: whySay(order.why, order.who, order.about) } : { how }, did.length + unsure.length > 0, name);
  const sentence = how === "not-done" || !order.mac ? ended : order.app ? t.inApp(ended, order.app, order.mac) : t.onMac(ended, order.mac);
  const Icon = END_ICON[how];
  const line = (
    <>
      <Icon aria-hidden className={`mt-0.5 size-3 flex-none text-foreground ${how === "stopped" ? "fill-current" : ""}`} />
      <span className="min-w-0 break-words text-foreground">{sentence}</span>
    </>
  );
  return (
    <section aria-label={order.typed ? t.typed : t.chip} className="flex min-w-0 flex-col gap-2">
      <div className="min-w-0">
        {order.words && <UserBubble>{order.words}</UserBubble>}
        <div className="mt-1 flex min-w-0 flex-wrap items-center justify-end gap-2">
          {order.typed ? <VoiceChip label={t.typed} icon={MousePointer2} /> : <VoiceChip label={t.chip} />}
          {hasHisLine(order.at) && <HisLine at={order.at} />}
        </div>
      </div>
      <div className="flex min-w-0 flex-col items-start gap-1 text-xs text-muted-foreground">
        {order.said && <p className="max-w-full text-sm break-words whitespace-pre-wrap text-foreground">{order.said}</p>}
        {did.length > 0 ? (
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex max-w-full min-w-0 items-start gap-1.5 rounded-sm text-left hover:underline focus-ring max-sm:min-h-11 max-sm:items-center">
            {line}
            <ChevronDown aria-hidden className={`mt-0.5 size-3 flex-none ${open ? "rotate-180" : ""}`} />
          </button>
        ) : <p className="flex min-w-0 items-start gap-1.5">{line}</p>}
        {open && <Steps did={did} unsure={[]} all />}
        {unsure.length > 0 && <Steps did={[]} unsure={unsure} />}
      </div>
    </section>
  );
}
