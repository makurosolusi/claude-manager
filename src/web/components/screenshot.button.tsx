import { useEffect, useRef, useState } from "react";
import { Camera } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ScreenshotEditor } from "@/components/screenshot.editor.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { captureFrame } from "@/lib/screenshot.capture.ts";
import { screenshotKeyLabel } from "@/lib/screenshot.keys.ts";
import { secureHint, type SecureEnv } from "@/lib/secure.context.ts";
import { registerScreenshot } from "@/lib/screenshot.registry.ts";
import type { Source } from "@/lib/screenshot.render.ts";

const SAY = words(
  { take: "Take a screenshot", tip: (key: string) => `Screenshot (${key})`, notImage: (name: string) => `${name || "That file"} is not an image I can open.`, choose: "Choose file" },
  { take: "Ambil tangkapan layar", tip: (key) => `Tangkapan layar (${key})`, notImage: (name) => `${name || "File itu"} bukan gambar yang bisa dibuka.`, choose: "Pilih file" },
);

type Props = { onImage: (file: File) => void; className?: string };

/** The notice after a failed capture: the secure-address line on plain http, else the capture error's own message. */
export const captureNotice = (e: unknown, w?: SecureEnv): string => secureHint("screen", w) ?? (e instanceof Error ? e.message : String(e));

/** Composer camera button (and the shortcut): capture a screen or pick an image, mark it up, and hand the PNG to `onImage`. */
export function ScreenshotButton({ onImage, className = "" }: Props) {
  const [source, setSource] = useState<Source | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = useRef(false);
  const picker = useRef<HTMLInputElement>(null);

  const start = async () => {
    if (busy.current || source) return;
    busy.current = true;
    setNotice(null);
    try { setSource(await captureFrame()); } catch (e) { setNotice(captureNotice(e)); } finally { busy.current = false; }
  };
  const startRef = useRef(start);
  startRef.current = start;

  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const scope = () => btn.current?.closest(".group\\/composer") ?? btn.current;
    return registerScreenshot({
      start: () => void startRef.current(),
      contains: (n) => n instanceof Node && !!scope()?.contains(n),
      visible: () => !!btn.current && btn.current.getClientRects().length > 0,
    });
  }, []);

  const open = async (file: File | undefined) => {
    if (!file) return;
    try { setSource(await createImageBitmap(file)); setNotice(null); } catch { setNotice(SAY().notImage(file.name)); }
  };

  return (
    <>
      <input ref={picker} type="file" accept="image/*" hidden onChange={(e) => { void open(e.target.files?.[0]); e.target.value = ""; }} />
      <Tooltip side="top" content={SAY().tip(screenshotKeyLabel(typeof navigator === "undefined" ? "" : navigator.platform))}>
        <button ref={btn} type="button" aria-label={SAY().take} onClick={() => void start()} className={className}><Camera aria-hidden className="size-4" /></button>
      </Tooltip>
      {notice && (
        <span role="alert" className="text-xs text-tone-danger-fg">{notice} <button type="button" className="underline" onClick={() => picker.current?.click()}>{SAY().choose}</button></span>
      )}
      {source && <ScreenshotEditor source={source} onCancel={() => setSource(null)} onSend={(png) => { onImage(new File([png], `screenshot-${Date.now()}.png`, { type: "image/png" })); setSource(null); }} />}
    </>
  );
}
