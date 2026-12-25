import { Cpu, Gauge, Shuffle } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { offModels, offModelText, modelLabel, rateChip } from "@/lib/budget.model.ts";
import type { ChatState } from "@/lib/managers.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { tip: "Uses the model set for this role on the Roles page.", chip: "Model: role default" },
  { tip: "Memakai model yang diatur untuk peran ini di halaman Roles.", chip: "Model: bawaan peran" },
);

/** The manager's chosen model ("Opus", "Role default"); the picker in the session menu changes it. */
export function ModelChip({ model }: { model: string | undefined }) {
  if (model) return <ToneBadge icon={Cpu}>{modelLabel(model)}</ToneBadge>;
  const t = SAY();
  return <Tooltip content={t.tip} focusable><ToneBadge icon={Cpu}>{t.chip}</ToneBadge></Tooltip>;
}

/** The chips under the session title: model, "ran on Sonnet · $0.08" when the last turn used another model, and the account rate limit. */
export function UsageChips({ manager, chat }: { manager: Pick<ManagerRecord, "model" | "agent">; chat?: Pick<ChatState, "lastModels" | "rateLimit"> }) {
  const off = offModels(chat?.lastModels, manager);
  const rate = rateChip(chat?.rateLimit);
  return (
    <>
      <ModelChip model={manager.model} />
      {off.length > 0 && <ToneBadge icon={Shuffle}>{offModelText(off)}</ToneBadge>}
      {rate && <ToneBadge tone={rate.tone} icon={Gauge}>{rate.text}</ToneBadge>}
    </>
  );
}
