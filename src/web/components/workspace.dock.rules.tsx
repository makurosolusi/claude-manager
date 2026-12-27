import { BookOpen, ChevronRight, TriangleAlert } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import type { OwnRule } from "../../habits/habits.types.ts";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { getJson } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { GLOBAL_KEY, memoryHref } from "@/lib/memory.model.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { follows: (n: number) => `Follows ${n} of your rules`, change: "Change your rules", failed: "Couldn't check which of your rules it follows." },
  { follows: (n) => `Mengikuti ${n} aturan Anda`, change: "Ubah aturan Anda", failed: "Tidak bisa memeriksa aturan Anda mana yang diikuti." },
);

const ROW ="flex min-h-7 items-center gap-1 rounded text-xs text-muted-foreground max-sm:min-h-11";

/** "Follows 3 of your rules", opening to them in his own words, with the page where he changes them. No rules, no line. */
export function RulesView({ rules }: { rules: readonly OwnRule[] }) {
  const { visible, pager } = usePager(rules, SHOW_MORE_WIDGET);
  if (!rules.length) return null;
  return (
    <details className="group/rules min-w-0">
      <summary className={cn(ROW, "cursor-pointer list-none hover:text-foreground [&::-webkit-details-marker]:hidden", FOCUS)}>
        <ChevronRight aria-hidden className="size-3 shrink-0 group-open/rules:rotate-90 motion-safe:transition-transform" />
        <span><Mark icon={BookOpen} />{SAY().follows(rules.length)}</span>
      </summary>
      <ul className="flex min-w-0 list-disc flex-col gap-1 pl-7 text-xs">{visible.map((r) => <li key={r.id} className="break-words">{r.text}</li>)}</ul>
      <Pager {...pager} label={SAY().follows(rules.length)} className="pl-4" />
      <a href={memoryHref(GLOBAL_KEY)} className={cn(ROW, "pl-4 underline hover:text-foreground", FOCUS)}>{SAY().change}</a>
    </details>
  );
}

/** Read when This chat is opened (`on`): the rules this chat's manager gets at its start, only the ones the owner approved. */
export function RulesLine({ chat, on }: { chat?: string; on: boolean }) {
  const ask = on && !!chat;
  const read = useDockRead(() => getJson<{ rules?: OwnRule[] }>("/api/habits/rules", { chat }).then((r) => r.rules ?? []), { on: ask, ms: 0, key: chat, name: "card:rules" });
  if (!ask) return null;
  if (read.fail) return read.fail.offline ? null : <p role="alert" title={read.fail.message} className="text-xs text-tone-danger-fg"><Mark icon={TriangleAlert} />{SAY().failed}</p>;
  return <RulesView rules={read.data ?? []} />;
}
