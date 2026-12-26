import { useEffect } from "react";
import { BotGallery } from "@/bots/index.ts";
import { FaceMenu, useFaces } from "@/components/faces.menu.tsx";
import { FACES_SAY } from "@/lib/faces.words.ts";
import { PageHeader } from "@/components/page.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { NAV_ICON } from "@/lib/icon.map.ts";

/** `#/bots` was the gallery's first address; it now lives at `#/faces`. */
export function FacesRedirect() {
  useEffect(() => { location.replace("#/faces"); }, []);
  return null;
}

/** `#/faces`: the 33 bot faces an agent can wear, in any palette colour, size and theme; click one to give it to an agent or copy its name. */
export function FacesPage({ dataVersion }: { dataVersion: number }) {
  const faces = useFaces(dataVersion);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Bot faces" icon={NAV_ICON.faces} description={FACES_SAY().description} />
      <BotGallery say={FACES_SAY()} face={({ ref, className, children }) => (
        <Popover label={FACES_SAY().menu(ref)} trigger={(t) => <button type="button" aria-haspopup="menu" className={className} {...t}>{children}</button>}>
          <FaceMenu face={ref} agents={faces.agents} error={faces.error} write={faces.write} onRetry={faces.reload}
            onUse={(agent) => void faces.use(agent, ref)} onCopy={() => void faces.copy(ref)} />
        </Popover>
      )} />
      {faces.toast}
    </div>
  );
}
