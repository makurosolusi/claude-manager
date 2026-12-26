import { useState } from "react";
import type { SettingsSource } from "../../server/claude.types.ts";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";
import { SETTINGS_SAY } from "@/lib/claude.settings.words.ts";

/** Copies `path` to the clipboard and flips its label for a moment. */
function CopyPath({ path }: { path: string }) {
  const [done, setDone] = useState(false);
  const t = SETTINGS_SAY();
  return (
    <Button size="xs" variant="outline" aria-label={t.copyPathOf(path)} className="max-sm:min-h-11" onClick={() => {
      void navigator.clipboard?.writeText(path).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, (e: unknown) => console.warn("copy failed", e));
    }}>
      <UI_ICON.copy aria-hidden />{done ? t.copied : t.copyPath}
    </Button>
  );
}

/** Raw sub-view: each settings file with its path, the masked JSON and any parse error. Read-only by design. */
export function SettingsRaw({ sources }: { sources: SettingsSource[] }) {
  return (
    <div className="flex flex-col gap-3">
      {sources.map((s) => (
        <section key={`${s.scope}:${s.path}`} className="flex min-w-0 flex-col gap-2 rounded-md bg-foreground/[0.04] p-3">
          <div className="flex flex-wrap items-center gap-2">
            <SourceBadge scope={s.scope} />
            <code className="min-w-0 flex-1 text-xs break-all">{s.path}</code>
            <CopyPath path={s.path} />
          </div>
          {s.error && <p role="alert" className="text-xs text-tone-danger-fg">{s.error}</p>}
          {!s.exists && !s.error && <p className="text-xs text-muted-foreground">{SETTINGS_SAY().noFile}</p>}
          {s.raw != null && <pre className="max-h-96 overflow-auto rounded-sm bg-muted p-2 text-xs">{JSON.stringify(s.raw, null, 2)}</pre>}
        </section>
      ))}
    </div>
  );
}
