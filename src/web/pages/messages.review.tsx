import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { MuteControl } from "@/components/messages.mute.tsx";
import { fileLine } from "@/components/peers.chat.file.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";
import { ageLine, handleName, senderLabel, type ReviewAction, type ReviewRow } from "@/lib/messages.client.ts";
import type { MuteFor } from "@/lib/peers.client.ts";

export const REVIEW_EMPTY = "Nothing waits for review.";
export const REVIEW_EMPTY_LINE = "Messages from friends' devices land here first.";
const NO_TEXT = "The text is not stored on this device. Open the thread in Contacts to read it.";

interface RowProps {
  row: ReviewRow;
  now: number;
  managers: { handle: string; label: string }[];
  /** Set on a phone: the actions are off and this says why. */
  manageHint?: string;
  busy: boolean;
  onAct: (action: ReviewAction, row: ReviewRow, to?: string) => void;
  /** Mutes or unmutes the row's thread; without it the control is not shown. */
  onMute?: (row: ReviewRow, span: MuteFor) => void;
}

/** One waiting message. Its text and thread title come from another device: plain text only, under a "From outside" chip. */
export function ReviewItemRow({ row, now, managers, manageHint, busy, onAct, onMute }: RowProps) {
  const [picking, setPicking] = useState(false);
  const [to, setTo] = useState("");
  const [confirming, setConfirming] = useState(false);
  const off = busy || manageHint !== undefined;
  const choices = managers.filter((m) => m.handle !== row.target);
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Badge variant="outline">From outside</Badge>
        <span className="font-medium break-all">{senderLabel(row)}</span>
        <span className="text-muted-foreground break-all">→ {handleName(row.target)}</span>
        <span className="ml-auto text-xs text-muted-foreground">{ageLine(row, now)}</span>
      </div>
      {row.title !== null && <p className="text-sm font-medium break-words">{row.title}</p>}
      <p className="text-sm whitespace-pre-wrap break-words rounded-md bg-muted/40 px-2 py-1.5">{row.text ?? <span className="text-muted-foreground">{NO_TEXT}</span>}</p>
      {row.file && <p className="text-xs text-muted-foreground break-all" aria-label="Attached file">Attached: {fileLine(row.file)} (not opened for the manager; it only learns the file exists)</p>}
      <div className="flex flex-wrap gap-2 max-sm:[&>*]:flex-1" title={manageHint}>
        <Button size="sm" disabled={off} onClick={() => onAct("forward", row)}>Forward</Button>
        <Button size="sm" variant="outline" disabled={off || !choices.length} onClick={() => setPicking((p) => !p)} aria-expanded={picking}>Redirect…</Button>
        <Button size="sm" variant="outline" disabled={off} onClick={() => onAct("reject", row)}>Reject</Button>
        <Button size="sm" variant="destructive" disabled={off} onClick={() => setConfirming(true)}>Reject and block</Button>
      </div>
      {onMute && <MuteControl name={row.title ?? senderLabel(row)} mutedUntil={row.mutedUntil} now={now} hint={manageHint} busy={busy} onMute={(span) => onMute(row, span)} />}
      {picking && (
        <div className="flex flex-wrap items-center gap-2">
          <Select label="Send to manager" className="min-w-0 flex-1 sm:max-w-xs" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Pick a manager</option>
            {choices.map((m) => <option key={m.handle} value={m.handle}>{m.label}</option>)}
          </Select>
          <Button size="sm" disabled={off || !to} onClick={() => { onAct("redirect", row, to); setPicking(false); }}>Send there</Button>
        </div>
      )}
      <ConfirmDialog open={confirming} destructive busy={busy} title="Reject and block this device?" confirmLabel="Reject and block"
        body={`${senderLabel(row)} can no longer reach you, and its other waiting messages are turned away. You can unblock it in Contacts.`}
        onConfirm={() => { setConfirming(false); onAct("reject-block", row); }} onCancel={() => setConfirming(false)} />
    </li>
  );
}

/** The review queue, oldest first as the server lists it, or the empty state. */
export function ReviewList(props: Omit<RowProps, "row"> & { rows: ReviewRow[] }) {
  const { rows, ...rest } = props;
  if (!rows.length) return <EmptyState icon={UI_ICON.empty} title={REVIEW_EMPTY} line={REVIEW_EMPTY_LINE} />;
  return <ul className="flex flex-col gap-3">{rows.map((r) => <ReviewItemRow key={r.id} row={r} {...rest} />)}</ul>;
}
