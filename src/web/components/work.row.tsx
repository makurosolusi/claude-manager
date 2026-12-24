import { words } from "../../lang/lang.ts";
import type { WorkItem } from "../../work/work.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { fmtUsd } from "@/lib/format.ts";
import { FAMILY_LABEL, modelFamily } from "@/lib/model.tier.ts";
import { countsLine, type WorkRowItem } from "@/lib/work.client.ts";

const SAY = words(
  {
    helper: "Helper", manager: "Manager", chat: "Chat", lastActive: "Last active", failed: (n: number) => `${n} failed`, steps: "See steps",
    model: "Background AI call", state: { running: "Running", ok: "Done", failed: "Failed", unknown: "Result unknown" },
    problem: (n: number) => (n === 1 ? "Small problem" : `Small problem, ${n} times`),
  },
  {
    helper: "Pembantu", manager: "Manager", chat: "Chat", lastActive: "Terakhir aktif", failed: (n) => `${n} gagal`, steps: "Lihat langkah",
    model: "Panggilan AI di latar", state: { running: "Berjalan", ok: "Selesai", failed: "Gagal", unknown: "Hasil tidak diketahui" },
    problem: (n) => (n === 1 ? "Kendala kecil" : `Kendala kecil, ${n} kali`),
  },
);

const Cost = ({ usd }: { usd: number | null }) => (usd === null ? null : <span className="tabular-nums">{fmtUsd(usd)}</span>);

function Done({ item, onOpen }: { item: WorkRowItem; onOpen: (row: WorkRowItem) => void }) {
  const role = item.agentId ? SAY().helper : item.managerId ? SAY().manager : SAY().chat;
  return (
    <li className="py-1">
      <button type="button" onClick={() => onOpen(item)} aria-label={`${SAY().steps}: ${item.title || role}`}
        className="focus-ring-inset flex w-full flex-col gap-1 rounded-md py-1.5 text-left text-sm hover:bg-accent">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <BotIdentity name={item.who} size="sm" manager={!item.agentId && !!item.managerId} />
          <ToneBadge>{role}</ToneBadge>
          <span className="ml-auto text-xs text-muted-foreground">{SAY().lastActive} <RelativeTime iso={item.at} /></span>
        </span>
        {item.title && <span className="break-words">{item.title}</span>}
        <span className="flex flex-wrap gap-x-3 break-words text-xs text-muted-foreground">
          {item.task && <span>{item.task}</span>}
          {item.project && <span>{item.project}</span>}
          <span>{countsLine(item.counts)}</span>
          {!!item.failed && <span>{SAY().failed(item.failed)}</span>}
          <Cost usd={item.costUsd} />
        </span>
      </button>
    </li>
  );
}

/** One line of the Work list: a helper's or manager's day (opens its steps), a background AI call, or a small problem. */
export function WorkRow({ item, onOpen }: { item: WorkItem; onOpen: (row: WorkRowItem) => void }) {
  if (item.kind === "work") return <Done item={item} onOpen={onOpen} />;
  const head = item.kind === "model" ? SAY().model : SAY().problem(item.times);
  return (
    <li className="flex flex-col gap-1 py-2.5 text-sm">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{head}</span>
        {item.kind === "model" && <ToneBadge>{SAY().state[item.state]}</ToneBadge>}
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={item.at} /></span>
      </span>
      <span className="break-words">{item.kind === "model" ? item.purpose : item.text}</span>
      {item.kind === "model" && (
        <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {item.model && <span>{FAMILY_LABEL[modelFamily(item.model)]}</span>}
          {item.why && <span className="break-words">{item.why}</span>}
          <Cost usd={item.costUsd} />
        </span>
      )}
    </li>
  );
}
