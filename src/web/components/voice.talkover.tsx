import { useEffect, useRef, useState } from "react";
import { AudioLines, Copy, LoaderCircle, Square } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { CheckList } from "@/components/voice.status.tsx";
import { linesOf, runTalkover, type TalkoverResult } from "@/lib/talkover.check.ts";
import type { CheckLine } from "@/lib/voice.abilities.ts";

// Settings › Voice › Talk-over test (T-877): about 40 seconds on the owner's own mic and speakers. Live prompts while it runs, then the
// measured numbers and PASS or FAIL (talkover.check.ts), with the result as JSON to paste to the manager.

const ACTION = "max-sm:min-h-11 max-sm:w-full";

export function TalkoverTest({ disabled }: { disabled: boolean }) {
  const [prompt, setPrompt] = useState<string | null>(null);
  const [result, setResult] = useState<TalkoverResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);
  const running = prompt !== null;

  const start = async () => {
    const ctrl = new AbortController();
    run.current = ctrl;
    setResult(null);
    setError(null);
    setCopied(false);
    setPrompt("Starting…");
    try {
      const r = await runTalkover({ prompt: setPrompt, signal: ctrl.signal });
      if (!ctrl.signal.aborted) setResult(r);
    } catch (err) {
      if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (run.current === ctrl) { run.current = null; setPrompt(null); }
    }
  };
  const stop = () => { run.current?.abort(); run.current = null; setPrompt(null); };
  const copy = () => {
    if (!result) return;
    navigator.clipboard.writeText(JSON.stringify(result, null, 2)).then(
      () => setCopied(true),
      (err: unknown) => setError(`the result could not be copied: ${err instanceof Error ? err.message : String(err)}`),
    );
  };

  const lines: CheckLine[] = result ? linesOf(result) : error ? [{ tone: "bad", text: `FAIL: the test could not finish: ${error}` }] : [];
  return (
    <div data-spot="voice-talkover" className="flex flex-col border-t">
      <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <p className="min-w-0 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Talk-over test</span> · about 40 seconds on your normal speakers. Follow the prompts.
        </p>
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
          {running ? (
            <Button type="button" variant="outline" className={ACTION} onClick={stop}><Square aria-hidden />Stop</Button>
          ) : (
            <Button type="button" variant="outline" className={ACTION} disabled={disabled} onClick={() => void start()}><AudioLines aria-hidden />Talk-over test</Button>
          )}
          {result && !running && (
            <Button type="button" variant="outline" className={ACTION} onClick={copy}><Copy aria-hidden />{copied ? "Copied" : "Copy result (JSON)"}</Button>
          )}
        </div>
      </div>
      {running && (
        <p role="status" aria-live="assertive" className="flex items-center gap-2 px-4 pb-3 text-lg font-medium text-foreground">
          <LoaderCircle aria-hidden className="size-4 shrink-0 text-muted-foreground motion-safe:animate-spin" />{prompt}
        </p>
      )}
      <CheckList lines={lines} />
    </div>
  );
}
