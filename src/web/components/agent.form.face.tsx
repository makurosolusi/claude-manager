import { BotPicker, botRef, parseBotRef } from "@/bots/index.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { face: "Face", browse: "Browse all faces", own: "Use the role's own bot" },
  { face: "Wajah", browse: "Lihat semua wajah", own: "Pakai bot bawaan peran ini" },
);

/** "Face" picker: one of the 33 bots in a palette colour, shown live next to the legend; "" = the role's own bot. */
export function FaceField({ id, name, icon, set }: { id: string; name: string; icon: string; set: (patch: { icon: string }) => void }) {
  const chosen = parseBotRef(icon);
  const t = SAY();
  return (
    <div className="flex flex-col gap-2">
      <BotPicker
        name={`${id}-face`}
        value={chosen}
        onChange={(v) => set({ icon: botRef(v.id, v.color) })}
        legend={<span className="inline-flex items-center gap-2">{t.face} <AgentAvatar role={name} icon={icon} size={40} decorative /></span>}
      />
      <a href="#/faces" className="self-start text-xs text-muted-foreground underline underline-offset-2">{t.browse}</a>
      {chosen && <Button type="button" size="xs" variant="ghost" className="self-start max-sm:min-h-11" onClick={() => set({ icon: "" })}>{t.own}</Button>}
    </div>
  );
}
