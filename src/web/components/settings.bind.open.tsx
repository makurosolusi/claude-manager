import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { applyQuestion, BindApplied, useBindApply } from "@/components/settings.bind.apply.tsx";
import { Button } from "@/components/ui/button.tsx";
import { getJson } from "@/lib/api.client.ts";
import { CONFIG_PATH, putSetting, type ConfigView } from "@/lib/settings.client.ts";
import { exposureWarning, isLoopbackAddress } from "@/lib/settings.exposure.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    note: "This dashboard answers on this computer only, so no other device can open it yet. Open its address first, then add the device.",
    working: "Working…", open: "Open the address", title: "Open the dashboard to your other devices?",
  },
  {
    note: "Dashboard ini hanya menjawab di komputer ini, jadi perangkat lain belum bisa membukanya. Buka alamatnya dulu, lalu tambahkan perangkat.",
    working: "Memproses…", open: "Buka alamat", title: "Buka dashboard untuk perangkat Anda yang lain?",
  },
);
const KEY = "dashboardHost";
/** Every network this computer is on. */
const ALL_NETWORKS = "0.0.0.0";

/** Saves the open address, unless one is saved already and only waits to be applied. */
async function saveOpenAddress(): Promise<void> {
  const view = await getJson<ConfigView>(CONFIG_PATH);
  const saved = view.settings.find((r) => r.key === KEY)?.value;
  if (typeof saved === "string" && !isLoopbackAddress(saved)) return;
  await putSetting(KEY, { value: ALL_NETWORKS }, view.etag);
}

/** Add a device while the dashboard answers on this computer only: says so and opens the address to the owner's networks in one confirmed step. */
export function OpenAddress() {
  const [asking, setAsking] = useState(false);
  const { busy, error, applied, apply } = useBindApply();
  const t = SAY();
  return (
    <div className="flex flex-col items-start gap-3 rounded-md bg-foreground/[0.04] p-4">
      <p className="text-sm text-muted-foreground">{t.note}</p>
      {error && <p role="alert" className="text-sm text-tone-danger-fg"><LineMark icon={TriangleAlert} />{error}</p>}
      {applied ? <BindApplied applied={applied} /> : <Button type="button" busy={busy && "run"} disabled={busy} onClick={() => setAsking(true)} className="min-h-11 sm:min-h-0">{busy ? t.working : t.open}</Button>}
      <ConfirmDialog open={asking} title={t.title} body={`${exposureWarning(KEY, { value: ALL_NETWORKS }, null)} ${applyQuestion()}`} confirmLabel={t.open} busy={busy}
        onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); void apply(saveOpenAddress); }} />
    </div>
  );
}
