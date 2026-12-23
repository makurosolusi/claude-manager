import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { SendHorizontal } from "lucide-react";
import { currentLang, words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { Button } from "@/components/ui/button.tsx";

/** Host limit for one user turn (spec §5.3), in characters as a close-enough stand-in for bytes. */
export const MESSAGE_MAX = 32 * 1024;
/** Tallest the textarea grows before it scrolls, in px. */
const MAX_HEIGHT_PX = 200;

/** Helper chips: they only insert `text` into the box (`tip` says so on hover); the owner edits and sends. */
export const TEMPLATES = [
  { label: "Delegate a task", tip: "Inserts \"Delegate this to a worker:\" so you can finish the sentence.", text: "Delegate this to a worker: " },
  { label: "Ask for a status update", tip: "Inserts a question: what is done, in progress and blocked.", text: "Status? What is done, what is in progress, and what is blocked?" },
  { label: "Wrap up and report", tip: "Inserts a request to finish the current step, summarize what changed and list what is left for you.", text: "Wrap up: finish the current step, summarize what changed, and list anything left for me." },
] as const;
// The Indonesian chips; the English ones say "worker", which the word list allows no table (F10).
const TEMPLATES_ID: readonly { label: string; tip: string; text: string }[] = [
  { label: "Delegasikan tugas", tip: "Menyisipkan \"Delegasikan ini ke pembantu:\" agar Anda bisa melanjutkan kalimatnya.", text: "Delegasikan ini ke pembantu: " },
  { label: "Minta kabar status", tip: "Menyisipkan pertanyaan: apa yang selesai, sedang dikerjakan, dan terblokir.", text: "Status? Apa yang sudah selesai, apa yang sedang dikerjakan, dan apa yang terblokir?" },
  { label: "Rampungkan dan laporkan", tip: "Menyisipkan permintaan untuk menyelesaikan langkah saat ini, merangkum yang berubah, dan menyebut sisa untuk Anda.", text: "Rampungkan: selesaikan langkah saat ini, rangkum apa yang berubah, dan sebutkan sisa yang perlu saya kerjakan." },
];

const SAY = words(
  { region: "Message templates", sending: "sending…", box: "Message the manager", send: "Send", long: (max: string) => `Message is too long (max ${max} characters).` },
  { region: "Templat pesan", sending: "mengirim…", box: "Kirim pesan ke manager", send: "Kirim", long: (max) => `Pesan terlalu panjang (maksimal ${max} karakter).` },
);

/** Touch devices type newlines with Enter and send with the button. */
const isTouch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

interface Props {
  onSend: (text: string) => void;
  /** This tab has a message the host has not echoed back yet. */
  sending: boolean;
  /** An example prompt picked elsewhere: replaces the box content; `n` changes on every pick so the same prompt can be picked twice. */
  fill?: { text: string; n: number };
  /** Set while the session switches mode: the placeholder shown; the box is locked, the draft kept and nothing is sent. */
  switching?: string;
}

/** Autosizing composer: Enter sends on desktop (Shift+Enter = newline); on touch Enter is a newline and Send sends. */
export function Composer({ onSend, sending, fill, switching }: Props) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const set = setText;
  // After React wrote the text: measured any earlier, a text that was put in (not typed) kept the old height.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text]);
  useEffect(() => {
    if (!fill) return;
    set(fill.text);
    ref.current?.focus();
  }, [fill?.n]);
  const tooLong = text.length > MESSAGE_MAX;
  const submit = () => {
    if (!text.trim() || tooLong || switching) return;
    onSend(text);
    set("");
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || isTouch()) return;
    e.preventDefault();
    submit();
  };
  const insert = (t: string) => {
    set(text.trim() ? `${text.replace(/\s+$/, "")}\n${t}` : t);
    ref.current?.focus();
  };
  const say = SAY();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={say.region}>
        {(currentLang() === "id" ? TEMPLATES_ID : TEMPLATES).map((t) => (
          <Button key={t.label} type="button" size="xs" variant="outline" className="rounded-full" title={t.tip} onClick={() => insert(t.text)}>{t.label}</Button>
        ))}
        {sending && <span role="status" className="ml-auto self-center text-xs whitespace-nowrap text-muted-foreground">{say.sending}</span>}
      </div>
      <div className="flex items-end gap-2 rounded-lg border bg-background p-1.5 focus-within:border-ring">
        <textarea
          ref={ref}
          rows={1}
          value={text}
          aria-label={say.box}
          placeholder={switching ?? say.box}
          disabled={!!switching}
          enterKeyHint="enter"
          onChange={(e) => set(e.target.value)}
          onKeyDown={onKey}
          className="max-h-[200px] min-h-9 max-sm:min-h-11 max-sm:py-2.5 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-base outline-hidden placeholder:text-muted-foreground focus-visible:outline-solid focus-visible:outline-0 sm:text-sm"
        />
        <Button type="button" size="icon" data-focus-skip="" aria-label={say.send} disabled={!text.trim() || tooLong || !!switching} onClick={submit} className="max-sm:size-11">
          <SendHorizontal aria-hidden />
        </Button>
      </div>
      {tooLong && <p role="alert" className="text-xs text-tone-danger-fg">{say.long(currentLang() === "id" ? fmtInt(MESSAGE_MAX) : MESSAGE_MAX.toLocaleString())}</p>}
    </div>
  );
}
