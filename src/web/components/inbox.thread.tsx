// Temporary stub: the real conversation pane is built by another task.
export function InboxThread({ id, onBack }: { id: string; onBack?: () => void; onChanged: () => void }) {
  return <section aria-label="Conversation" className="p-4 text-sm">{onBack && <button type="button" onClick={onBack}>Back</button>} Conversation {id}</section>;
}
