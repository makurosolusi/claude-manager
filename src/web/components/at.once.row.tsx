import { Tooltip } from "@/components/ui/tooltip.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { why: (name: string) => `Said at once by the app, while ${name} was starting on it.` },
  { why: (name) => `Dijawab langsung oleh aplikasi selagi ${name} mulai mengerjakannya.` },
);

/** A sentence the app said at once for the manager: the manager's face, then the words at the size and width of an answer, muted,
 *  with no name line, time or buttons, so it never reads as the answer itself. */
export function AtOnceRow({ text, speaker }: { text: string; speaker: Speaker }) {
  const name = speakerName(speaker);
  return (
    <div data-companion-text="" className="flex min-w-0 items-start gap-2.5 text-[15px] leading-[1.7]">
      {/* As high as one line, so the face stands centred on the first one. */}
      <span aria-hidden className="flex h-[1.7em] shrink-0 items-center"><SpeakerFace speaker={speaker} size={20} /></span>
      {/* `leading-[1.7]` is what the chat's reading width goes by (READING_LINES). */}
      <div className="min-w-0 flex-1 leading-[1.7] break-words text-muted-foreground [overflow-wrap:anywhere]">
        <p>
          <span className="sr-only select-none">{name}: </span>
          <Tooltip side="top" focusable content={SAY().why(name)} className="max-w-full">
            <span className="min-w-0">{text}</span>
          </Tooltip>
        </p>
      </div>
    </div>
  );
}
