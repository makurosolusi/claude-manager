import { useEffect, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { ADDRESS_WORDS, NO_TITLE, addressDismissed, saveAddress, shouldAsk, undoAddress, type Saved } from "@/lib/address.ask.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { useConfig } from "@/lib/settings.client.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

/** How long the thanks line stays, unless he is typing his name in it. */
const THANKS_MS = 8000;

/**
 * Asks once how managers should address him, from the first answer on. `answers`: how many this chat has (a new one re-reads
 * the settings). `chat` and `waiting`: while a question of this chat waits for him, the card stays out of its way.
 */
export function AddressCard({ answers, chat, waiting }: { answers: number; chat: string; waiting?: boolean }) {
  const [closed, setClosed] = useState(() => addressDismissed.get() !== null);
  if (closed || answers === 0) return null;
  return <Ask answers={answers} chat={chat} waiting={waiting} onClose={(remember) => { if (remember) addressDismissed.set("closed"); setClosed(true); }} />;
}

function Ask({ answers, chat, waiting, onClose }: { answers: number; chat: string; waiting?: boolean; onClose: (remember: boolean) => void }) {
  const config = useConfig(answers);
  const asked = useNeeds().view?.items.some((i) => i.managerId === chat && i.key.startsWith("question:"));
  const [name, setName] = useState("");
  const [saved, setSaved] = useState<Saved | null>(null);
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = ADDRESS_WORDS();
  useEffect(() => {
    if (!saved || typing || name || busy || error) return;
    const timer = setTimeout(() => onClose(false), THANKS_MS);
    return () => clearTimeout(timer);
  }, [saved, typing, name, busy, error]);
  if (!saved && (!shouldAsk(config.data) || ((waiting || asked) && !typing && !name))) return null;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const save = (title: string | null) => run(async () => {
    const done = await saveAddress(title, name);
    // A name added after the title: one Undo takes both back.
    setSaved((was) => (was ? { as: [was.as, done.as].filter(Boolean).join(" "), undo: [...done.undo, ...was.undo] } : done));
    setName("");
  });
  const undo = () => run(async () => { await undoAddress(saved!); setSaved(null); setTyping(false); });
  /** Enter or Save: the name alone means no title; after a title it only adds the name. */
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim() && !busy) void save(saved ? null : NO_TITLE); };
  const askName = !saved || !saved.undo.some(([key]) => key === "ownerName");
  const nameField = askName && (
    <form className="flex min-w-0 flex-1 basis-48 items-center gap-2" onSubmit={submit}>
      <Input aria-label={t.name} placeholder={t.name} value={name} maxLength={24} autoComplete="off" disabled={busy} onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} onChange={(e) => setName(e.target.value)} />
      {name.trim() && <Button type="submit" size="sm" variant="secondary" disabled={busy}>{t.save}</Button>}
    </form>
  );
  return (
    <div className={`${CHAT_COLUMN} pb-2`}>
      <section aria-label={t.ask} className="flex items-start gap-2 rounded-lg bg-card p-3 text-sm">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {saved ? (
            <>
              <p role="status">{t.saved(saved.as)}</p>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void undo()}>{t.undo}</Button>
            </>
          ) : (
            <>
              <p className="w-full font-medium">{t.ask}</p>
              {t.titles.map((title) => <Button key={title} type="button" size="sm" variant="outline" disabled={busy} onClick={() => void save(title)}>{title}</Button>)}
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void save(NO_TITLE)}>{t.none}</Button>
            </>
          )}
          {nameField}
          {error && <p role="alert" className="w-full text-tone-danger-fg">{t.failed}: {error}</p>}
        </div>
        <Button type="button" size="icon-sm" variant="ghost" className="max-sm:size-11" aria-label={t.none} title={t.none} onClick={() => onClose(!saved)}><X aria-hidden /></Button>
      </section>
    </div>
  );
}
