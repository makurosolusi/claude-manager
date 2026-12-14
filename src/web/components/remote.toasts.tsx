import { useCallback, useRef, useState, type ReactNode } from "react";
import { Toast } from "@/components/toaster.tsx";

/** Tone of a toast. */
export type NoticeTone = "success" | "danger" | "warning" | "info";
/** Shows one toast for an action; the Remotes components get it as a prop. */
export type Notify = (tone: NoticeTone, text: string) => void;

interface Item { id: number; tone: NoticeTone; text: string }

/** Toast state of the Remotes page: `notify` queues a toast, `toasts` is what to render (each closes itself). */
export function useRemoteToasts(): { notify: Notify; toasts: ReactNode } {
  const [items, setItems] = useState<Item[]>([]);
  const next = useRef(0);
  const notify = useCallback<Notify>((tone, text) => setItems((l) => [...l.slice(-2), { id: next.current++, tone, text }]), []);
  const toasts = items.map((i) => <Closing key={i.id} item={i} onClose={(id) => setItems((l) => l.filter((x) => x.id !== id))} />);
  return { notify, toasts };
}

function Closing({ item, onClose }: { item: Item; onClose: (id: number) => void }) {
  const close = useCallback(() => onClose(item.id), [onClose, item.id]);
  return <Toast tone={item.tone} onClose={close}>{item.text}</Toast>;
}
