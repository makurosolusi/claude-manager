import { useState } from "react";
import { FileSearch, History, MessageSquareText, Pin, PinOff, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";

interface Props {
  pinned: boolean;
  historyOpen: boolean;
  /** An action is running; the others wait. */
  busy: boolean;
  onPin: () => void;
  onHistory: () => void;
  onSummarise: () => void;
  /** Set on a recorded note, instead of Summarise with manager: what people said never goes to a manager that can act on it. */
  rewrite?: { disabled: boolean; onClick: () => void };
  onPromote: (kind: "research" | "plan") => void;
  onTrash: () => void;
}

/** What the owner can do with the open note beyond writing in it. */
export function NoteActions({ pinned, historyOpen, busy, onPin, onHistory, onSummarise, rewrite, onPromote, onTrash }: Props) {
  const [promoting, setPromoting] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Note actions">
      <Button size="sm" variant="outline" disabled={busy} onClick={onPin} aria-pressed={pinned}>
        {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}{pinned ? "Unpin" : "Pin"}
      </Button>
      <Button size="sm" variant={historyOpen ? "secondary" : "outline"} aria-pressed={historyOpen} onClick={onHistory}><History aria-hidden />History</Button>
      {rewrite
        ? <Button size="sm" variant="outline" disabled={busy || rewrite.disabled} onClick={rewrite.onClick} title="Write a new summary from the full text of the recording"><RefreshCw aria-hidden />Write the summary again</Button>
        : <Button size="sm" variant="outline" disabled={busy} onClick={onSummarise} title="Send the note to the manager of your chat and ask for a summary and follow-ups"><MessageSquareText aria-hidden />Summarise with manager</Button>}
      {promoting ? (
        <span className="flex items-center gap-1.5" role="group" aria-label="Promote to">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => { setPromoting(false); onPromote("research"); }}>Research</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => { setPromoting(false); onPromote("plan"); }}>Plan</Button>
          <Button size="sm" variant="ghost" onClick={() => setPromoting(false)}>Cancel</Button>
        </span>
      ) : (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setPromoting(true)} title="Make a research or plan file and board card from this note"><FileSearch aria-hidden />Promote…</Button>
      )}
      <Button size="sm" variant="ghost" disabled={busy} onClick={onTrash} className="text-destructive hover:text-destructive"><Trash2 aria-hidden />Delete</Button>
    </div>
  );
}
