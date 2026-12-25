import type { AiPurpose, AiWhy } from "../../claude/claude.oneshot.ts";
import { words } from "../../lang/lang.ts";
import type { WorkItem } from "../../work/work.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { fmtUsd } from "@/lib/format.ts";
import { FAMILY_LABEL, modelFamily } from "@/lib/model.tier.ts";
import { countsLine, type WorkRowItem } from "@/lib/work.client.ts";

const SAY = words(
  {
    helper: "Helper", manager: "Manager", chat: "Chat", lastActive: "Last active", failed: (n: number) => `${n} failed`, steps: "See steps",
    model: "Background AI call", times: (n: number) => `${n} times`, state: { running: "Running", ok: "Done", failed: "Failed", unknown: "Result unknown" },
    problem: (n: number) => (n === 1 ? "Small problem" : `Small problem, ${n} times`), note: "Technical note",
    what: { dashboard: "Something in the dashboard did not work as it should.", host: "Something in the background app did not work as it should." },
    purpose: {
      memory_update: "Updating the project's memory", memory_tidy: "Tidying the project's memory", recording_summary: "Summing up a recording",
      contact_reply: "Answering a contact's message", side_question: "Answering your side question", away_summary: "Summing up what happened while you were away",
      voice_summary: "Preparing what to say out loud", connection_check: "Checking that an AI connection works",
      vision_check: "Checked whether the model can read pictures",
    } satisfies Record<AiPurpose, string>,
    otherPurpose: "Other AI work",
    why: {
      timeout: "It took too long", limit: "A usage limit was reached", signin: "The sign-in was refused", bad_answer: "The answer could not be read",
      other: "Something went wrong",
    } satisfies Record<AiWhy, string>,
  },
  {
    helper: "Helper", manager: "Manager", chat: "Chat", lastActive: "Terakhir aktif", failed: (n) => `${n} gagal`, steps: "Lihat langkah",
    model: "Panggilan AI di latar", times: (n) => `${n} kali`, state: { running: "Berjalan", ok: "Selesai", failed: "Gagal", unknown: "Hasil tidak diketahui" },
    problem: (n) => (n === 1 ? "Kendala kecil" : `Kendala kecil, ${n} kali`), note: "Catatan teknis",
    what: { dashboard: "Ada yang tidak berjalan semestinya di dashboard.", host: "Ada yang tidak berjalan semestinya di aplikasi latar." },
    purpose: {
      memory_update: "Memperbarui ingatan proyek", memory_tidy: "Merapikan ingatan proyek", recording_summary: "Merangkum rekaman",
      contact_reply: "Menjawab pesan dari kontak", side_question: "Menjawab pertanyaan sampingan Anda", away_summary: "Merangkum yang terjadi selagi Anda pergi",
      voice_summary: "Menyiapkan ucapan suara", connection_check: "Memeriksa apakah sambungan AI berfungsi",
      vision_check: "Mengecek apakah model bisa membaca gambar",
    },
    otherPurpose: "Pekerjaan AI lain",
    why: {
      timeout: "Terlalu lama", limit: "Batas pemakaian tercapai", signin: "Proses masuk ditolak", bad_answer: "Jawabannya tidak bisa dibaca",
      other: "Ada yang tidak beres",
    },
  },
);

const Cost = ({ usd }: { usd: number | null }) => (usd === null ? null : <span className="tabular-nums">{fmtUsd(usd)}</span>);

function Done({ item, onOpen }: { item: WorkRowItem; onOpen: (row: WorkRowItem) => void }) {
  const role = item.agentId ? SAY().helper : item.managerId ? SAY().manager : SAY().chat;
  return (
    <li className="py-1">
      <button type="button" onClick={() => onOpen(item)} aria-label={`${SAY().steps}: ${item.title || role}`}
        className="focus-ring-inset flex w-full flex-col gap-1 rounded-md py-1.5 text-left text-sm hover:bg-accent max-sm:min-h-11">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <BotIdentity name={item.who} size="sm" manager={!item.agentId && !!item.managerId} label={item.callName} />
          <ToneBadge>{role}</ToneBadge>
          <span className="ml-auto text-xs text-muted-foreground">{SAY().lastActive} <RelativeTime iso={item.at} /></span>
        </span>
        {item.title && <span className="[overflow-wrap:anywhere]">{item.title}</span>}
        <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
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
export function WorkRow({ item, times = 1, onOpen }: { item: WorkItem; times?: number; onOpen: (row: WorkRowItem) => void }) {
  if (item.kind === "work") return <Done item={item} onOpen={onOpen} />;
  const head = item.kind === "model" ? SAY().model : SAY().problem(item.times);
  return (
    <li className="flex flex-col gap-1 py-2.5 text-sm">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{head}</span>
        {item.kind === "model" && <ToneBadge>{SAY().state[item.state]}</ToneBadge>}
        {times > 1 && <span className="text-xs text-muted-foreground tabular-nums">{SAY().times(times)}</span>}
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={item.at} /></span>
      </span>
      {item.kind === "model" ? (
        <span className="break-words">{SAY().purpose[item.purpose as AiPurpose] ?? SAY().otherPurpose}</span>
      ) : (
        <>
          <span className="break-words">{SAY().what[item.where]}</span>
          <Fold title={SAY().note} className="-mx-4">
            <p className="px-4 py-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.text}</p>
          </Fold>
        </>
      )}
      {item.kind === "model" && (
        <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {item.model && <span>{FAMILY_LABEL[modelFamily(item.model)]}</span>}
          {item.why && <span>{SAY().why[item.why as AiWhy] ?? SAY().why.other}</span>}
          <Cost usd={item.costUsd} />
        </span>
      )}
    </li>
  );
}
