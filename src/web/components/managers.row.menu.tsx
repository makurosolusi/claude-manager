import { Fragment } from "react";
import { Ellipsis } from "lucide-react";
import { useHandoffMenu } from "@/components/handoff.menu.tsx";
import type { HealthItem, ManagerRow } from "../../server/managers.types.ts";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { ManagerModelPicker } from "@/components/manager.model.picker.tsx";
import type { Ask } from "@/components/managers.dialogs.tsx";
import { MENU_SAY } from "@/components/managers.row.words.ts";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { ACTION_LABEL, actionsFor, stopNeedsConfirm, type ActionId } from "@/lib/managers.actions.ts";
import type { RowCtl } from "@/lib/managers.row.use.ts";
import type { RowStatus } from "@/lib/managers.status.ts";

const ITEM = "flex min-h-11 w-full items-center px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";
const DANGER = "text-tone-danger-fg";

interface Props {
  m: ManagerRow;
  status: RowStatus;
  /** The row's health warning: a down row's lead action follows it. */
  warn?: HealthItem;
  /** Workers running now; a stop that would cut them short asks first. */
  workers: number;
  ctl: RowCtl;
  ask: Ask;
  /** Menu button size: the phone card wants 44 px. */
  className?: string;
}

/** The "More actions" menu of one row; which items show depends on the state (`actionsFor`). Destructive items sit in their own section. */
export function RowMenu({ m, status, warn, workers, ctl, ask, className }: Props) {
  const a = actionsFor(m, status, warn);
  const busy = ctl.busyId === m.id;
  const handoff = useHandoffMenu(m, busy, () => ctl.mode(m), m.id);
  const run: Record<ActionId, () => void> = {
    open: () => { location.hash = hashHref(`/managers/${encodeURIComponent(m.id)}`); },
    resume: () => ctl.resume(m),
    restore: () => ctl.resume(m, "vault"),
    fresh: () => ctl.resume(m, "brain"),
    stop: () => (stopNeedsConfirm(m, workers) ? ask("stop", m, workers) : ctl.stop(m)),
    rename: () => ask("rename", m),
    default: () => ctl.pin(m, true),
    undefault: () => ctl.pin(m, false),
    model: () => {},
    mode: () => ctl.mode(m),
    forget: () => ask("forget", m),
  };
  const item = (id: ActionId) => {
    if (id === "model") return <ManagerModelPicker key={id} manager={m} busy={busy} itemClass={ITEM} onPick={(model, e) => closeMenu(e, () => ctl.model(m, model))} />;
    if (id === "mode") return <Fragment key={id}>{handoff.entry(ITEM, closeMenu)}</Fragment>;
    return (
      <button key={id} type="button" role="menuitem" className={cn(ITEM, id === "forget" && DANGER)} disabled={busy} onClick={(e) => closeMenu(e, run[id])}>
        {ACTION_LABEL[id]}
      </button>
    );
  };
  const main = a.primary === "forget" ? [] : [a.primary];
  const danger = a.primary === "forget" ? ["forget" as const] : a.danger;
  const t = MENU_SAY();
  return (
    <>
    <Popover
      label={t.actions}
      align="end"
      trigger={(props) => (
        <Button size="icon-sm" variant="ghost" aria-label={t.more(m.name ?? m.cwd.split("/").filter(Boolean).at(-1) ?? t.unnamed)} className={cn("max-sm:size-11", className)} {...props}>
          <Ellipsis aria-hidden />
        </Button>
      )}
    >
      <div role="menu" className="flex w-64 flex-col py-1">
        {[...main, ...a.others].map(item)}
        {danger.length > 0 && <div role="group" className="mt-1 flex flex-col border-t pt-1">{danger.map(item)}</div>}
      </div>
    </Popover>
    {/* Outside the popover: a modal inside a hidden popover would never show. */}
    {handoff.dialogs}
    </>
  );
}
