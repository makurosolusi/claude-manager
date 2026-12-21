import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { goTo, SHOW_TOAST_MS, type ShowOffer, useShowOffers } from "@/lib/show.client.ts";

/** The offer itself: "<manager> wants to show you: <label>", Show me and Dismiss. Moves nothing until Show me. */
export function ShowOfferToast({ offer, onClose, onShow = goTo }: { offer: ShowOffer; onClose: () => void; onShow?: (o: ShowOffer) => void }) {
  return (
    <Toast tone="info" autoDismissMs={SHOW_TOAST_MS} onClose={onClose}>
      <p>{offer.by} wants to show you: <strong>{offer.label}</strong></p>
      <div className="mt-2 flex gap-2">
        <Button size="xs" onClick={() => { onShow(offer); onClose(); }}>Show me</Button>
        <Button size="xs" variant="outline" onClick={onClose}>Dismiss</Button>
      </div>
    </Toast>
  );
}

/** Mounted once in the app shell: shows the newest offer from a manager, in a visible tab only. */
export function ShowOffers() {
  const { offer, close } = useShowOffers();
  return offer ? <ShowOfferToast key={offer.id} offer={offer} onClose={close} /> : null;
}
