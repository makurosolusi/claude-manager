import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { goTo, SHOW_TOAST_MS, type ShowOffer, useShowOffers } from "@/lib/show.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { wants: (by: string) => `${by} wants to show you:`, show: "Show me", dismiss: "Dismiss" },
  { wants: (by) => `${by} ingin menunjukkan sesuatu kepada Anda:`, show: "Tunjukkan", dismiss: "Tutup" },
);

/** The offer itself: "<manager> wants to show you: <label>", Show me and Dismiss. Moves nothing until Show me. */
export function ShowOfferToast({ offer, onClose, onShow = goTo }: { offer: ShowOffer; onClose: () => void; onShow?: (o: ShowOffer) => void }) {
  return (
    <Toast tone="info" autoDismissMs={SHOW_TOAST_MS} onClose={onClose}>
      <p>{SAY().wants(offer.by)} <strong>{offer.label}</strong></p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="xs" variant="outline" onClick={() => { onShow(offer); onClose(); }}>{SAY().show}</Button>
        <Button size="xs" variant="outline" onClick={onClose}>{SAY().dismiss}</Button>
      </div>
    </Toast>
  );
}

/** Mounted once in the app shell: shows the newest offer from a manager, in a visible tab only. */
export function ShowOffers() {
  const { offer, close } = useShowOffers();
  return offer ? <ShowOfferToast key={offer.id} offer={offer} onClose={close} /> : null;
}
