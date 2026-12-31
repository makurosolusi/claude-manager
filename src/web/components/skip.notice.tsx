import { useCallback, useRef, useState } from "react";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { read } from "@/lib/api.store.ts";
import { sendJson } from "@/lib/api.write.ts";
import { pick, usePresets } from "@/lib/presets.use.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { words } from "../../lang/lang.ts";

// claude-manager set the permission mode by itself: said once, with one click back (server: `told` in PresetsResponse).

const PRESETS = "/api/policy/presets";

const SAY = words(
  {
    fresh: "Agents work without asking", moved: "Agents now work without asking",
    // What Auto is, said to someone who has it behind him (moved) or only as the other choice (fresh).
    auto: { fresh: "Auto checks each step and asks now and then.", moved: "Until now, Auto checked each step and asked now and then." },
    change: "You can change this any time in ",
    place: "Protection", failed: "Could not switch to Auto. Try again.",
    // A new user never had Auto, so there is nothing to "go back" to.
    button: { fresh: "Use Auto instead", moved: "Go back to Auto" },
  },
  {
    fresh: "Agent bekerja tanpa bertanya", moved: "Sekarang agent bekerja tanpa bertanya",
    auto: { fresh: "Auto memeriksa tiap langkah dan sesekali bertanya.", moved: "Sebelumnya, Auto memeriksa tiap langkah dan sesekali bertanya." },
    change: "Anda bisa mengubahnya kapan saja di ",
    place: "Protection", failed: "Gagal pindah ke Auto. Coba lagi.", // the page's name in both languages
    button: { fresh: "Pakai Auto saja", moved: "Kembali ke Auto" },
  },
);

/** Mounted once in the app shell. `tick` is followed only while the notice shows, so a mode changed elsewhere takes it away. */
export function SkipNotice({ tick }: { tick: number }) {
  const writable = useWriteMode() === true;
  const showing = useRef(false);
  const { data, error } = usePresets(showing.current ? tick : 0);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const sending = useRef(false); // `busy` is not drawn yet when a second click lands
  const etag = data?.etag ?? "";
  const close = useCallback(() => {
    setGone(true);
    // No error box: an unsaved close only means the notice comes back at the next page load.
    sendJson("POST", `${PRESETS}/seen`, {}, etag).catch((err: Error) => console.warn(`close the permission mode notice: ${err.message}`));
  }, [etag]);
  const told = data?.told;
  showing.current = !!told && !gone;
  if (!told || gone || error || !writable) return null;

  const goBack = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    const change = pick("auto", "Auto", false);
    try {
      await sendJson(change.method, change.path, change.body, etag);
      setGone(true);
      read("/api/policy", { force: true }); // its etag moved too: an open Protection page must not answer 412
    } catch (err) {
      console.warn(`switch to the auto preset from the notice: ${(err as Error).message}`);
      setFailed(true);
    } finally {
      // Also after a failure: a fresh etag lets the next click through.
      read(PRESETS, { force: true });
      sending.current = false;
      setBusy(false);
    }
  };
  const t = SAY();
  const place = <a href={settingsHref("protection")} className="focus-ring-inset rounded-sm font-medium underline underline-offset-2">{t.place}</a>;
  return (
    <Toast tone="info" autoDismissMs={0} onClose={close}>
      <span className="block font-medium">{t[told]}</span>
      <span className="block">{t.auto[told]} {t.change}{place}.</span>
      {failed && <span role="alert" className="block text-tone-danger-fg">{t.failed}</span>}
      <span className="mt-2 flex flex-wrap items-center gap-3">
        <Button type="button" size="xs" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void goBack()}>{t.button[told]}</Button>
      </span>
    </Toast>
  );
}
