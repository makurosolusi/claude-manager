import { useId, useState, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from "react";
import { fbOptionId, RefMenu } from "@/components/workspace.feedback.menu.tsx";
import { ManagerMenu } from "@/components/workspace.mention.menu.tsx";
import { SlashMenu, slashOptionId } from "@/components/workspace.slash.tsx";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";
import { useFileRows, type FileChoice } from "@/lib/workspace.mention.files.ts";
import { atMenu, atQuery, useMentionPeers, useOwnLabel, withChoice, type ManagerChoice } from "@/lib/workspace.mention.manager.ts";
import type { ChatMeta } from "@/lib/workspace.meta.ts";
import { refQuery, useRefs, withRef, type Ref } from "@/lib/workspace.refs.ts";
import { filterSlash, slashItems, slashQuery, slashStep, type SlashItem } from "@/lib/workspace.slash.ts";

/** What a key does to a menu over the box: `count` options can be moved over and picked; an `open` menu without any only closes on Esc. */
export function menuKey(key: string, active: number, count: number, open: boolean): { do: "move" | "pick"; index: number } | { do: "close" } | null {
  if (count > 0) {
    const step = slashStep(key, active, count);
    if (step !== null) return { do: "move", index: step };
    if (key === "Enter" || key === "Tab") return { do: "pick", index: Math.min(active, count - 1) };
  }
  return open && key === "Escape" ? { do: "close" } : null;
}

interface Input {
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  box: RefObject<HTMLTextAreaElement | null>;
  meta: ChatMeta;
  /** The project whose tasks, notes and reports `#` lists. */
  rootId: string | undefined;
  /** The project whose files `@` lists; absent where they cannot be mentioned. */
  filesRootId: string | undefined;
  managerId?: string;
  /** `/clear` was picked. */
  onClear: () => void;
}

/** The list a sign opens over the message box: "/" commands, "#" tasks, notes and reports, "@" managers and files. It writes what he picks into the box. */
export function useBoxLists({ text, setText, box, meta, rootId, filesRootId, managerId, onClear }: Input) {
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();

  const query = dismissed ? null : slashQuery(text);
  const matches = query === null ? [] : filterSlash(slashItems(meta), query);
  const withReports = useNavPresenceValue().feedback === true;
  const refq = dismissed ? null : refQuery(text, withReports);
  const refs = useRefs(refq, rootId, withReports, managerId);
  const atq = dismissed || query !== null || refq !== null ? null : atQuery(text);
  const [peersFailed, setPeersFailed] = useState(false);
  const peers = useMentionPeers(atq !== null, true, setPeersFailed);
  const ownLabel = useOwnLabel(atq !== null, managerId);
  const files = useFileRows(filesRootId, atq);
  // With nothing to pick a menu only says why, so an Enter after `@Nobody` or `#nothing` still sends.
  const at = atq === null ? null : atMenu(peers, ownLabel, atq, Date.now(), files, peersFailed);
  const atMatches = at?.items ?? [];
  const count = refq !== null ? refs.items.length : at ? atMatches.length + files.items.length : matches.length;
  const menu = query !== null || refq !== null || count > 0;
  const open = menu || at !== null;

  const write = (next: (cur: string) => string) => { setText(next); setActive(0); box.current?.focus(); };
  const pick = (it: SlashItem) => (it.name === "clear" ? onClear() : write(() => `/${it.name} `));
  const pickRef = (r: Ref) => write((cur) => withRef(cur, r));
  const pickAt = (c: ManagerChoice | FileChoice) => write((cur) => withChoice(cur, c));
  return {
    /** A list is over the box, also one that only says why it is empty. */
    open,
    /** Esc closed it: it stays away until he types again. */
    close: () => setDismissed(true),
    /** He typed: a list may open again, on its first row. */
    typed: () => { setDismissed(false); setActive(0); },
    /** Takes a key the open list uses; false leaves it to the box. */
    onKey: (e: KeyboardEvent): boolean => {
      const act = menuKey(e.key, active, menu ? count : 0, open);
      if (!act) return false;
      e.preventDefault();
      if (act.do === "close") setDismissed(true);
      else if (act.do === "move") setActive(act.index);
      else if (refq !== null) pickRef(refs.items[act.index]!);
      else if (at) pickAt(atMatches[act.index] ?? files.items[act.index - atMatches.length]!);
      else pick(matches[act.index]!);
      return true;
    },
    /** What the box says of its list to a screen reader. */
    aria: {
      "aria-expanded": menu,
      "aria-controls": menu ? listId : undefined,
      "aria-activedescendant": menu && count > 0 ? (query === null ? fbOptionId : slashOptionId)(listId, Math.min(active, count - 1)) : undefined,
    },
    node: (
      <>
        {query !== null && <SlashMenu listId={listId} items={matches} active={Math.min(active, Math.max(matches.length - 1, 0))} onPick={pick} onHover={setActive} />}
        {refq !== null && <RefMenu listId={listId} query={refq} {...refs} active={Math.min(active, Math.max(count - 1, 0))} onPick={pickRef} onHover={setActive} />}
        {at && <ManagerMenu listId={listId} groups={at.groups} files={files.items} lines={at.lines} active={Math.min(active, count - 1)} onPick={pickAt} onPickFile={pickAt} onHover={setActive} />}
      </>
    ),
  };
}
