import { useState } from "react";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { ChatLink } from "@/components/chat.link.tsx";
import { Lightbox, type LightboxImage } from "@/components/chat.lightbox.tsx";

const nameOf = (url: string): string => decodeURIComponent(new URL(url).pathname.split("/").pop() || url);

const SAY = words(
  { list: (n: number) => (n === 1 ? "1 linked image" : `${n} linked images`), open: (name: string) => `Open ${name}` },
  { list: (n) => `${fmtInt(n)} gambar dari tautan`, open: (name) => `Buka ${name}` },
);

/** Inline previews of the image links in a message; click opens the lightbox. One that fails to load is shown as its plain link instead. */
export function LinkImages({ urls }: { urls: readonly string[] }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<number | null>(null);
  if (!urls.length) return null;
  const shown: LightboxImage[] = urls.filter((u) => !failed.has(u)).map((u) => ({ key: u, src: u, mime: "image/*", label: nameOf(u) }));
  return (
    <>
      <ul aria-label={SAY().list(urls.length)}className="mt-2 flex flex-wrap items-start gap-2 whitespace-normal">
        {urls.map((u) => (
          <li key={u} className="max-w-full">
            {failed.has(u) ? <ChatLink url={u} label={u} /> : (
              <button type="button" aria-label={SAY().open(nameOf(u))}onClick={() => setOpen(shown.findIndex((s) => s.key === u))}
                className="block overflow-hidden rounded-md border bg-muted focus-ring">
                <img src={u} alt={nameOf(u)} loading="lazy" decoding="async" referrerPolicy="no-referrer"
                  onError={() => setFailed((f) => new Set(f).add(u))} className="max-h-40 max-w-full object-contain sm:max-w-64" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {open !== null && open >= 0 && <Lightbox images={shown} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}
