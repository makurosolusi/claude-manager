import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import { clampTreeHeight, PANE_MIN_PX, paneKeyHeight, type ChatsPanel } from "@/lib/workspace.chats.panel.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { label: "Resize projects and chats", hint: "Drag to resize, double-click to reset" },
  { label: "Ubah tinggi proyek dan chat", hint: "Seret untuk mengubah ukuran, klik dua kali untuk setel ulang" },
);

/** The draggable line between the projects tree (`tree`) and the chats panel: pointer, ↑/↓ in 16 px steps, double-click resets. */
export function ChatsDivider({ tree, panel }: { tree: RefObject<HTMLElement | null>; panel: ChatsPanel }) {
  const total = () => tree.current?.parentElement?.clientHeight ?? innerHeight;
  const now = () => tree.current?.offsetHeight ?? PANE_MIN_PX;
  const set = (h: number, persist: boolean) => panel.setHeight(clampTreeHeight(h, total()), persist);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const top = tree.current!.getBoundingClientRect().top;
    const move = (ev: globalThis.PointerEvent) => set(ev.clientY - top, false);
    const up = (ev: globalThis.PointerEvent) => {
      set(ev.clientY - top, true);
      document.body.style.removeProperty("cursor");
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    document.body.style.cursor = "row-resize";
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = paneKeyHeight(e.key, panel.height ?? now());
    if (next === null) return;
    e.preventDefault();
    set(next, true);
  };
  return (
    <div
      role="separator" aria-orientation="horizontal" aria-label={SAY().label} aria-valuemin={PANE_MIN_PX} aria-valuenow={panel.height ?? undefined} tabIndex={0}
      title={SAY().hint} onPointerDown={onPointerDown} onKeyDown={onKeyDown} onFocus={() => { if (panel.height === null) panel.setHeight(clampTreeHeight(now(), total()), false); }}
      onDoubleClick={() => panel.setHeight(null, true)}
      className="relative z-10 -mt-1 -mb-1 h-2 flex-none cursor-row-resize touch-none outline-hidden after:absolute after:inset-x-0 after:top-[3px] after:h-0.5 after:bg-transparent after:transition-colors hover:after:bg-ring/60 focus-visible:after:bg-ring motion-reduce:after:transition-none"
    />
  );
}
