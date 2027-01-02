import { ActMark } from "@/components/act.mark.tsx";
import { keepFocus, SpeechIcons } from "@/components/speech.buttons.tsx";
import { showSpoken, SPEECH_SAY, useHeld, useName } from "@/components/speech.controls.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { useSpeechBox } from "@/lib/speech.place.ts";
import { useSpeech, type Speech } from "@/lib/voice.stop.ts";

/** The speaking controls in a message box's row of voice buttons. */
export function ChipBody({ speech, name, onShow }: { speech: Speech; name: string; onShow: () => void }) {
  const t = SPEECH_SAY();
  const paused = speech.state === "paused";
  const held = useHeld(speech);
  const who = name === t.someone ? t.someoneWithin : name;
  const label = `${(paused ? t.paused : t.speaking)(name, speech.at)}. ${t.show}`;
  return (
    <div onMouseDown={keepFocus} role="group" aria-label={t.region} className="flex h-8 flex-none items-center rounded-full border border-tone-info-border px-1 max-sm:h-11">
      {!held && (
        <Tooltip side="top" content={label}>
          <button type="button" aria-label={label} onClick={onShow} className="inline-flex h-full min-w-8 cursor-pointer items-center justify-center gap-1.5 rounded-full px-1.5 text-xs font-medium focus-ring max-sm:min-w-11">
            <ActMark act="speak" still={paused} className={paused ? "text-muted-foreground" : ""} />
            <span className="flex items-center gap-1 whitespace-nowrap">
              <span className="max-w-28 truncate">{name}</span>
              {speech.at && <span className="max-w-28 truncate text-muted-foreground">{t.at(speech.at)}</span>}
              {paused && <span className="flex-none">{t.pausedMark}</span>}
            </span>
          </button>
        </Tooltip>
      )}
      <SpeechIcons paused={paused} hear={held ? { text: t.hear(who), label: t.hearFull(who) } : undefined} />
    </div>
  );
}

function Placed({ speech, managerId }: { speech: Speech; managerId: string | undefined }) {
  const { mark, here } = useSpeechBox(managerId, speech.managerId);
  const name = useName(speech.managerId);
  const row = useManagerRows()?.find((m) => m.id === speech.managerId);
  // In a narrow box it has a line of its own, so the mic keeps its place.
  return (
    <span ref={mark} data-speech={here ? "" : undefined} className={here ? "inline-flex justify-end @max-[26rem]/box:basis-full" : "hidden"}>
      {here && <ChipBody speech={speech} name={name} onShow={() => showSpoken(speech.managerId, row)} />}
    </span>
  );
}

/** Stands first in the row of voice buttons; draws the controls while a voice speaks or is paused and this box is the one to have them. */
export function SpeechChip({ managerId }: { managerId: string | undefined }) {
  const speech = useSpeech();
  return speech.state === "idle" ? null : <Placed speech={speech} managerId={managerId} />;
}
