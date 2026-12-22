// Temporary stub: the real People panel is built by another task.
export function InboxPeople({ onClose }: { onClose: () => void; onWrite: (threadIdOrHandle: { threadId?: string; handle?: string }) => void; join?: string; add?: boolean }) {
  return <section aria-label="People" className="p-4 text-sm"><button type="button" onClick={onClose}>Close</button> People</section>;
}
