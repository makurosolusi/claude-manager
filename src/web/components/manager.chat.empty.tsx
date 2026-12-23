import { Button } from "@/components/ui/button.tsx";
import { currentLang, words } from "../../lang/lang.ts";

/** Example prompts on an empty chat; a click fills the input (it never sends). */
export const EXAMPLE_PROMPTS = [
  "Run the tests and fix whatever fails.",
  "Review the latest changes and list any risks.",
  "Plan how to add a new feature, then split it between workers.",
] as const;
// The Indonesian side; the English one says "workers", which the word list allows no table (F10).
const PROMPTS_ID: readonly string[] = [
  "Jalankan tes dan perbaiki yang gagal.",
  "Tinjau perubahan terbaru dan sebutkan risikonya.",
  "Rencanakan cara menambah fitur baru, lalu bagi ke beberapa pembantu.",
];
const SAY = words({ region: "Example prompts" }, { region: "Contoh prompt" });

/** Empty-chat state for a manager with no messages yet. */
export function ChatEmpty({ onPick, readOnly }: { onPick?: (text: string) => void; readOnly?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <p className="max-w-md text-sm text-muted-foreground">{currentLang() === "id" ? "Belum ada pesan. Beri tahu manager apa yang Anda inginkan; ia merencanakan pekerjaannya dan membaginya ke pembantu." : "No messages yet. Tell the manager what you want done; it plans the work and sends it to workers."}</p>
      {onPick && !readOnly && (
        <div role="group" aria-label={SAY().region} className="flex flex-wrap justify-center gap-2">
          {(currentLang() === "id" ? PROMPTS_ID : EXAMPLE_PROMPTS).map((t) => (
            <Button key={t} type="button" size="sm" variant="outline" className="h-auto max-w-full py-1.5 whitespace-normal max-sm:min-h-11" onClick={() => onPick(t)}>{t}</Button>
          ))}
        </div>
      )}
    </div>
  );
}
