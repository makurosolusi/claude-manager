import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { loadMonaco } from "@/lib/workspace.monaco.load.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    diffLabel: (path: string) => `Changes in ${path}`,
    compareLabel: "Your version beside the version on disk",
    changed: "This file changed on disk while you were editing.",
    paused: "Autosave is paused until you choose.",
    compare: "Compare",
    hide: "Hide compare",
    useDisk: "Use disk version",
    keepMine: "Keep mine",
  },
  {
    diffLabel: (path) => `Perubahan di ${path}`,
    compareLabel: "Versi Anda di samping versi di disk",
    changed: "File ini berubah di disk saat Anda mengedit.",
    paused: "Simpan otomatis dijeda sampai Anda memilih.",
    compare: "Bandingkan",
    hide: "Tutup perbandingan",
    useDisk: "Pakai versi disk",
    keepMine: "Pakai versi saya",
  },
);

interface Props {
  path: string;
  /** The text in the editor now. */
  mine: () => string;
  /** The version on disk; null while it is being read (or could not be). */
  disk: { text: string } | null;
  onUseDisk: () => void;
  onKeepMine: () => void;
}

/** Read-only diff of your text (left) against the disk version (right). */
function Compare({ path, mine, disk }: { path: string; mine: string; disk: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let dispose: (() => void) | undefined;
    loadMonaco().then((m) => { if (alive && host.current) dispose = m.mountDiff(host.current, { before: mine, after: disk, path, sideBySide: true, ariaLabel: SAY().diffLabel(path) }).dispose; }, (e: unknown) => alive && setError(whyFailed(e)));
    return () => { alive = false; dispose?.(); };
  }, [path, mine, disk]);
  return error ? <p role="alert" className="px-3 py-2 text-sm text-tone-danger-fg">{error}</p> : <div ref={host} aria-label={SAY().compareLabel} className="h-64 flex-none border-b" />;
}

/** Shown when the file changed on disk while you have edits: Compare, Use disk version (Undo brings your text back) or Keep mine. */
export function ConflictBanner({ path, mine, disk, onUseDisk, onKeepMine }: Props) {
  const [compare, setCompare] = useState<string | null>(null);
  const t = SAY();
  return (
    <>
      <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg">
        <span className="min-w-0 flex-[1_1_100%] [overflow-wrap:anywhere]">
          <strong className="font-medium">{t.changed}</strong> {t.paused}
        </span>
        <Button size="sm" variant="outline" disabled={!disk} onClick={() => setCompare((c) => (c === null ? mine() : null))}>{compare === null ? t.compare : t.hide}</Button>
        <Button size="sm" variant="outline" disabled={!disk} onClick={() => { setCompare(null); onUseDisk(); }}>{t.useDisk}</Button>
        <Button size="sm" variant="outline" onClick={() => { setCompare(null); onKeepMine(); }}>{t.keepMine}</Button>
      </div>
      {compare !== null && disk && <Compare path={path} mine={compare} disk={disk.text} />}
    </>
  );
}
