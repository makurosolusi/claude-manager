import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Copy } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { flagsOf, getDirSize, getInfo, octalOf, setMode, type DirSize, type FileInfo } from "@/lib/files.info.ts";
import { formatSize } from "@/lib/files.sort.ts";
import { fmtClock } from "@/lib/format.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

const FOCUS = "focus-ring";
const WHO = ["Owner", "Group", "Others"] as const;
const WHAT = ["Read", "Write", "Execute"] as const;
const when = (iso: string) => `${new Date(iso).toLocaleDateString()}, ${fmtClock(new Date(iso))}`;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex gap-3 py-0.5"><dt className="w-24 flex-none text-muted-foreground">{label}</dt><dd className="min-w-0 flex-1 break-all">{children}</dd></div>;
}

/** The rwx grid and octal box of the owner's permission change; Apply sends the octal text. */
function Permissions({ info, root, onChanged }: { info: FileInfo; root: string; onChanged: (i: FileInfo) => void }) {
  const [octal, setOctal] = useState(info.octal);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setOctal(info.octal), [info.octal]);
  const flags = flagsOf(octal);
  const toggle = (i: number) => flags && setOctal(octalOf(flags.map((f, j) => (j === i ? !f : f))));
  const apply = () => {
    setBusy(true);
    setError(null);
    setMode(root, info.path, octal).then(onChanged, (e: unknown) => setError(whyFailed(e))).finally(() => setBusy(false));
  };
  if (!info.canChmod) return <p className="mt-1 text-xs text-muted-foreground">Permissions cannot be changed on Windows.</p>;
  if (info.type === "symlink") return <p className="mt-1 text-xs text-muted-foreground">This is a link: change the permissions of what it points to.</p>;
  return (
    <div className="mt-2 rounded-md bg-foreground/[0.04] p-2">
      <table className="text-xs">
        <thead><tr><th className="sr-only">Who</th>{WHAT.map((w) => <th key={w} className="px-2 font-normal text-muted-foreground">{w}</th>)}</tr></thead>
        <tbody>
          {WHO.map((who, r) => (
            <tr key={who}>
              <th scope="row" className="pr-2 text-left font-normal text-muted-foreground">{who}</th>
              {WHAT.map((what, c) => (
                <td key={what} className="px-2 text-center"><input type="checkbox" aria-label={`${who} can ${what.toLowerCase()}`} checked={flags?.[r * 3 + c] ?? false} disabled={!flags || busy} onChange={() => toggle(r * 3 + c)} className="size-4" /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs">Octal
          <input value={octal} onChange={(e) => setOctal(e.target.value)} inputMode="numeric" maxLength={3} spellCheck={false} aria-invalid={!flags} className="h-8 w-16 rounded-md border border-input bg-transparent px-2 font-mono text-sm" />
        </label>
        <Button type="button" size="sm" busy={busy && "write"} disabled={busy || !flags || octal === info.octal} onClick={apply} className={FOCUS}>{busy ? "Applying…" : "Apply"}</Button>
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}

function FolderSize({ root, path }: { root: string; path: string }) {
  const [state, setState] = useState<{ busy: boolean; size?: DirSize; error?: string }>({ busy: false });
  const run = () => {
    setState({ busy: true });
    getDirSize(root, path).then((size) => setState({ busy: false, size }), (e: unknown) => setState({ busy: false, error: whyFailed(e) }));
  };
  const { size } = state;
  return (
    <span className="flex flex-wrap items-center gap-2">
      {size && <span>{size.complete ? "" : "more than "}{formatSize(size.bytes)} ({size.bytes.toLocaleString()} bytes, {size.complete ? "" : "more than "}{size.entries.toLocaleString()} items)</span>}
      {state.error && <span className="text-tone-danger-fg">{state.error}</span>}
      <Button type="button" size="sm" variant="outline" busy={state.busy && "look"} disabled={state.busy} onClick={run} className={FOCUS}>{state.busy ? "Calculating…" : size ? "Calculate again" : "Calculate size"}</Button>
    </span>
  );
}

/** What the owner asks first: size, last change, kind, place. The rest (dates, owner, permissions) is folded under Advanced. */
export function InfoFacts({ info, root, onCopyPath, onChanged }: { info: FileInfo; root: string; onCopyPath: () => void; onChanged: (i: FileInfo) => void }) {
  return (
    <>
      <dl>
        <Row label="Size">
          {info.type === "dir" ? <><span className="mr-2">{info.items === null ? "cannot be listed" : `${info.items} item${info.items === 1 ? "" : "s"}`}</span><FolderSize root={root} path={info.path} /></> : `${formatSize(info.size)} (${info.size.toLocaleString()} bytes)`}
        </Row>
        <Row label="Changed">{when(info.modified)}</Row>
        <Row label="Kind">{info.type === "dir" ? "Folder" : info.type === "symlink" ? "Link" : "File"}</Row>
        {(info.git || info.lastCommit) && (
          <Row label="Git">{info.git}{info.lastCommit && <span className="block text-muted-foreground">{`Last changed by ${info.lastCommit.author}, ${when(info.lastCommit.at)}`}</span>}</Row>
        )}
        {info.target !== null && <Row label="Points to"><span className="font-mono">{info.target}</span></Row>}
        <Row label="Path"><span className="font-mono">{info.path || "."}</span> <button type="button" aria-label="Copy path" onClick={onCopyPath} className={`inline-flex size-6 items-center justify-center rounded align-middle text-muted-foreground hover:bg-accent max-sm:size-11 ${FOCUS}`}><Copy aria-hidden className="size-3.5" /></button></Row>
      </dl>
      <details className="group/adv mt-2 border-t pt-1">
        <summary className={`flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-sm font-medium max-sm:min-h-11 [&::-webkit-details-marker]:hidden ${FOCUS}`}><ChevronRight aria-hidden className="size-3.5 text-muted-foreground transition-transform group-open/adv:rotate-90 motion-reduce:transition-none" />Advanced</summary>
        <dl>
          <Row label="Type">{info.mime}</Row>
          <Row label="Created">{when(info.created)}</Row>
          <Row label="Opened">{when(info.accessed)}</Row>
          <Row label="Owner">{info.owner ?? info.uid ?? "unknown"} / {info.group ?? info.gid ?? "unknown"}</Row>
          <Row label="Permissions"><span className="font-mono">{info.rwx} · {info.octal}</span></Row>
        </dl>
        {info.path !== "" && <Permissions info={info} root={root} onChanged={onChanged} />}
      </details>
    </>
  );
}

/** The Info dialog of one file or folder. `path` null = closed. */
export function InfoPanel({ root, path, onClose, onToast }: { root: string; path: string | null; onClose: () => void; onToast: (text: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [info, setInfo] = useState<FileInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (path === null) { if (d.open) d.close(); return; }
    setInfo(null);
    setError(null);
    if (!d.open) d.showModal();
    let alive = true;
    getInfo(root, path).then((i) => alive && setInfo(i), (e: unknown) => alive && setError(whyFailed(e)));
    return () => { alive = false; };
  }, [root, path]);
  const copy = () => info && navigator.clipboard.writeText(info.path).then(() => onToast("Copied path"), (e: unknown) => setError(`Could not copy the path: ${whyFailed(e)}`));
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={`m-auto w-[min(30rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}>
      <h2 id={`${id}-t`} className="truncate text-base font-semibold">{info?.name ?? path ?? "Info"}</h2>
      <div className="mt-2 max-h-[calc(100dvh-10rem)] overflow-y-auto text-[13px]">
        {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
        {!info && !error && <p className="text-muted-foreground">Loading…</p>}
        {info && <InfoFacts info={info} root={root} onCopyPath={() => void copy()} onChanged={(i) => { setInfo(i); onToast("Permissions changed"); }} />}
      </div>
      <div className="mt-4 flex justify-end"><Button type="button" variant="outline" onClick={onClose} className={FOCUS}>Close</Button></div>
    </dialog>
  );
}
