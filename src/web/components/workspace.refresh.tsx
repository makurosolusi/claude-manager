import { useEffect } from "react";
import { CircleAlert } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { Button } from "@/components/ui/button.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import { hostState } from "@/lib/system.status.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

const SAY = words(
  { projects: "Could not refresh the project list. What you see may be out of date.", chats: "Could not refresh the chat list. What you see may be out of date.", retry: "Retry" },
  { projects: "Daftar proyek tidak bisa disegarkan. Yang terlihat mungkin sudah usang.", chats: "Daftar chat tidak bisa disegarkan. Yang terlihat mungkin sudah usang.", retry: "Coba lagi" },
);

/** A list kept from before that could not be read again. Silent while the host is stopped or down: the Start banner says so and offers the way out. */
export function RefreshBanner({ list, error, onRetry }: { list: "projects" | "chats"; error: Error; onRetry: () => void }) {
  const host = hostState(error, true);
  // The technical text is for the console, not the owner.
  useEffect(() => { console.warn(`refresh of the ${list} list failed: ${error.message}`); }, [list, error.message]);
  if (host === "down" || host === "stopped") return null;
  const t = SAY();
  return (
    <div className={`${CHAT_COLUMN} pt-2`}>
      <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={onRetry}>{t.retry}</Button>}>{t[list]}</Strip>
    </div>
  );
}
