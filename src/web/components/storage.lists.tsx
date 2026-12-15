import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Page, StorageGroup, StorageItem } from "../../attachments/storage.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { Button } from "@/components/ui/button.tsx";
import { locateParam } from "@/lib/chat.locate.ts";
import { REOPEN_PARAM } from "@/lib/chat.reopen.ts";
import { fmtInt, fmtRelative, plural } from "@/lib/format.ts";
import { fmtBytes, machineError } from "@/lib/machine.ts";
import { storageGroups, storageItems } from "@/lib/storage.client.ts";

// The Chat images panel's lists: by project (each opens to its chats) and the biggest images, each paged with Show more.

const PAGE = 20;

/** One paged list: the first page on mount and whenever `tick` moves, more pages on `more`. */
export function usePaged<T>(load: (cursor: string | null) => Promise<Page<T>>, tick: number) {
  const [s, setS] = useState<{ items: T[]; next: string | null; error: string | null; loading: boolean }>({ items: [], next: null, error: null, loading: true });
  // `load` is rebuilt every render; the list reads again only when `tick` moves.
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    let live = true;
    loader.current(null).then((p) => live && setS({ items: p.items, next: p.next, error: null, loading: false }), (e: unknown) => live && setS((x) => ({ ...x, error: machineError(e), loading: false })));
    return () => { live = false; };
  }, [tick]);
  const more = () => {
    if (s.next === null) return;
    setS((x) => ({ ...x, loading: true }));
    load(s.next).then((p) => setS((x) => ({ items: [...x.items, ...p.items], next: p.next, error: null, loading: false })), (e: unknown) => setS((x) => ({ ...x, error: machineError(e), loading: false })));
  };
  return { ...s, more };
}

function Paged<T>({ list, empty, children }: { list: ReturnType<typeof usePaged<T>>; empty: string; children: (items: T[]) => ReactNode }) {
  if (list.loading && !list.items.length) return <p className="text-xs text-muted-foreground">Loading…</p>;
  return (
    <>
      {list.error && <p role="alert" className="text-xs text-tone-danger-fg">Could not read the list: {list.error}</p>}
      {!list.items.length && !list.error ? <p className="text-xs text-muted-foreground">{empty}</p> : children(list.items)}
      {list.next !== null && <Button size="xs" variant="outline" disabled={list.loading} onClick={list.more} className={`w-fit ${TAP}`}>Show more</Button>}
    </>
  );
}

/** "12 images · 34 MB · newest 2 days ago". */
export const groupMeta = (g: StorageGroup, now: number): string => `${plural(g.files, "image")} · ${fmtBytes(g.bytes)} · newest ${fmtRelative(new Date(g.lastAt).toISOString(), now)}`;

/** One project or chat: title and numbers; a chat links to its page. */
export function GroupRow({ g, now }: { g: StorageGroup; now: number }) {
  // A chat that is not open is reopened by the Workspace page, as the sidebar reopens a past chat.
  const title = g.kind === "chat" ? <a href={workspaceHref(g.root ?? undefined, g.managerId ?? g.key, REOPEN_PARAM)} className="underline-offset-2 hover:underline">{g.title}</a> : g.title;
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm">{title}</span>
      <span className="block text-xs text-muted-foreground">{groupMeta(g, now)}</span>
    </span>
  );
}

function Chats({ project, now, tick }: { project: string; now: number; tick: number }) {
  const list = usePaged((cursor) => storageGroups({ by: "chat", project, cursor, limit: PAGE }), tick);
  return (
    <Paged list={list} empty="No chats with images.">
      {(items) => <ul className="flex flex-col gap-2 border-l pl-3">{items.map((g) => <li key={g.key} className="flex"><GroupRow g={g} now={now} /></li>)}</ul>}
    </Paged>
  );
}

/** Projects by the space their chat images take; Show chats lists a project's chats. */
export function GroupsList({ now, tick }: { now: number; tick: number }) {
  const list = usePaged((cursor) => storageGroups({ by: "project", cursor, limit: PAGE }), tick);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Paged list={list} empty="No chat images yet.">
      {(items) => (
        <ul className="flex flex-col divide-y">
          {items.map((g) => (
            <li key={g.key} className="flex flex-col gap-2 py-2">
              <span className="flex items-center gap-3">
                <GroupRow g={g} now={now} />
                <Button size="xs" variant="outline" aria-expanded={open === g.key} onClick={() => setOpen(open === g.key ? null : g.key)} className={TAP}>{open === g.key ? "Hide chats" : "Show chats"}</Button>
              </span>
              {open === g.key && <Chats project={g.key} now={now} tick={tick} />}
            </li>
          ))}
        </ul>
      )}
    </Paged>
  );
}

/** Where a big image is shown: Locate opens its chat at the message; no Delete here (deleting stays in each chat's Files card). */
export function ItemRow({ it }: { it: StorageItem }) {
  const shown = it.refCount > 1 ? ` · shown in ${fmtInt(it.refCount)} messages` : "";
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{it.name ?? "Image"} · {fmtBytes(it.bytes)}</span>
        <span className="block truncate text-xs text-muted-foreground">{it.ref ? it.ref.title : "No chat shows it"}{shown}</span>
      </span>
      {it.ref && <a href={workspaceHref(it.ref.root, it.ref.managerId, { locate: locateParam(it.ref), ...REOPEN_PARAM })} className={`text-xs underline ${TAP}`}>Locate</a>}
    </li>
  );
}

/** The biggest stored images first. */
export function BiggestList({ tick }: { tick: number }) {
  const list = usePaged((cursor) => storageItems({ cursor, limit: PAGE }), tick);
  return (
    <Paged list={list} empty="No chat images yet.">
      {(items) => <ul className="flex flex-col divide-y">{items.map((it) => <ItemRow key={it.sha} it={it} />)}</ul>}
    </Paged>
  );
}
