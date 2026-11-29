import { Button } from "@/components/ui/button.tsx";

/** Example prompts on an empty chat; a click fills the input (it never sends). */
export const EXAMPLE_PROMPTS = [
  "Run the tests and fix whatever fails.",
  "Review the latest changes and list any risks.",
  "Plan how to add a new feature, then split it between workers.",
] as const;

/** Empty-chat state for a manager with no messages yet. */
export function ChatEmpty({ onPick, readOnly }: { onPick?: (text: string) => void; readOnly?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <p className="max-w-md text-sm text-muted-foreground">No messages yet. Tell the manager what you want done; it plans the work and sends it to workers.</p>
      {onPick && !readOnly && (
        <div role="group" aria-label="Example prompts" className="flex flex-wrap justify-center gap-2">
          {EXAMPLE_PROMPTS.map((t) => (
            <Button key={t} type="button" size="sm" variant="outline" className="h-auto max-w-full py-1.5 whitespace-normal max-sm:min-h-11" onClick={() => onPick(t)}>{t}</Button>
          ))}
        </div>
      )}
    </div>
  );
}
