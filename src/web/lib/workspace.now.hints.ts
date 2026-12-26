import { useEffect } from "react";
import type { Clash, NowHints, Slow } from "../../since/since.types.ts";
import { getJson } from "@/lib/api.client.ts";
import { fmtDuration, fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { onWork } from "@/lib/needs.store.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import type { ActiveBot } from "@/lib/workspace.turn.ts";

// Two hints of Working now, from the host's own records: helpers on one file, and one that takes long for its role.

const NOW_HINTS_PATH = "/api/since/now";
const HINTS_POLL_MS = 60_000;

/** The hints of this chat, while helpers run. A read that fails gives none: an old hint is no hint. */
export function useNowHints(on: boolean, chat: string | undefined): NowHints | null {
  const ask = on && !!chat;
  const read = useDockRead(() => getJson<NowHints>(NOW_HINTS_PATH, { chat }), { on: ask, ms: HINTS_POLL_MS, key: chat, name: "card:now.hints" });
  useEffect(() => (ask ? onWork(() => void read.reload()) : undefined), [ask, read.reload]);
  return ask && !read.fail && read.data?.clashes ? read.data : null;
}

const SAY = words(
  {
    both: (names: readonly string[]) => `${names.join(" and ")} are both`, several: (n: number) => `${n} helpers are`,
    clash: (who: string, file: string, more: number) => `${who} changing ${file}${more > 0 ? ` and ${plural(more, "more file")}` : ""}`,
    slow: (so: string, role: string, usual: string) => `${so} so far; ${/^[aeiou]/i.test(role) ? "an" : "a"} ${role} usually takes ${usual}`,
  },
  {
    both: (names) => `${names.join(" dan ")} sama-sama`, several: (n) => `${fmtInt(n)} helper sedang`,
    clash: (who, file, more) => `${who} mengubah ${file}${more > 0 ? ` dan ${fmtInt(more)} file lain` : ""}`,
    slow: (so, role, usual) => `sudah ${so}; ${role} biasanya butuh ${usual}`,
  },
);

/** "Cody and Remy are both changing src/a.ts"; null when none of the clashes is between helpers on screen. */
export function clashLine(clashes: readonly Clash[], bots: readonly Pick<ActiveBot, "taskId" | "nickname">[]): string | null {
  const nameOf = new Map(bots.map((b) => [b.taskId, b.nickname]));
  const live = clashes.filter((c) => c.taskIds.every((id) => nameOf.has(id)));
  const first = live[0];
  if (!first) return null;
  const names = first.taskIds.map((id) => nameOf.get(id)!);
  const more = live.filter((c) => c.taskIds.join() === first.taskIds.join()).length - 1;
  const t = SAY();
  const who = names.length === 2 && names[0] !== names[1] ? t.both(names) : t.several(names.length);
  return t.clash(who, first.file, more);
}

/** "41m so far; a coder usually takes 12m". */
export const slowLine = (s: Slow): string => SAY().slow(fmtDuration(s.forMs), s.role, fmtDuration(s.usualMs));
