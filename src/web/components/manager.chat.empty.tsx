import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";

/** Example prompts on an empty chat; a click fills the input (it never sends). */
export const EXAMPLE_PROMPTS = words(
  {
    tests: "Run the tests and fix whatever fails.",
    review: "Review the latest changes and list any risks.",
    plan: "Plan how to add a new feature, then split it between helpers.",
  },
  {
    tests: "Jalankan tes dan perbaiki yang gagal.",
    review: "Tinjau perubahan terbaru dan sebutkan risikonya.",
    plan: "Rencanakan cara menambah fitur baru, lalu bagi ke beberapa pembantu.",
  },
);
const SAY = words(
  { region: "Example prompts", empty: "No messages yet. Tell the manager what you want done; it plans the work and sends it to helpers." },
  { region: "Contoh prompt", empty: "Belum ada pesan. Beri tahu manager apa yang Anda inginkan; ia merencanakan pekerjaannya dan membaginya ke pembantu." },
);

/** Empty-chat state for a manager with no messages yet. */
export function ChatEmpty({ onPick, readOnly }: { onPick?: (text: string) => void; readOnly?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <p className="max-w-md text-sm text-muted-foreground">{SAY().empty}</p>
      {onPick && !readOnly && (
        <div role="group" aria-label={SAY().region} className="flex flex-wrap justify-center gap-2">
          {Object.values(EXAMPLE_PROMPTS()).map((t) => (
            <Button key={t} type="button" size="sm" variant="outline" className="h-auto max-w-full py-1.5 whitespace-normal max-sm:min-h-11" onClick={() => onPick(t)}>{t}</Button>
          ))}
        </div>
      )}
    </div>
  );
}
