import { useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import { download } from "../lib/format.ts";
import { exportPath } from "../lib/query.ts";
import { EMPTY_FILTER, type Filter, type ImportResult } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { ItemFilters } from "./ItemFilters.tsx";

/** The server caps match these (feedback-server/src/config.ts IMPORT_MAX and IMPORT_MAX_BYTES); the server stays the judge, this only saves a round trip. */
export const IMPORT_MAX_ITEMS = 1000;
export const IMPORT_MAX_BYTES = 8 * 1024 * 1024;

/** A client-side check of an import text before it is sent: null when fine, else why not. */
export function importProblem(text: string): string | null {
  if (!text.trim()) return "Paste or choose a file first.";
  if (new TextEncoder().encode(text).length > IMPORT_MAX_BYTES) return "Over 8 MiB: split the file.";
  const lines = text.trim().startsWith("[") ? 0 : text.split("\n").filter((l) => l.trim()).length;
  return lines > IMPORT_MAX_ITEMS ? `Over ${IMPORT_MAX_ITEMS} items: split the file.` : null;
}

/** Counts of an import answer as a sentence. */
export const importSummary = (r: ImportResult): string => `${r.added} added, ${r.skipped} skipped, ${r.invalid} invalid`;

/** Export (download as NDJSON, with the filter) and import (paste or file, capped, with the counts). */
export function DataView({ onImported }: { onImported?: () => void }) {
  const api = useApi();
  const [filter, setFilter] = useState<Filter>(EMPTY_FILTER);
  const [text, setText] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const doExport = async () => {
    try {
      download("feedback-export.ndjson", await api.text(exportPath(filter)));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const doImport = async () => {
    const problem = importProblem(text);
    if (problem) { setError(problem); return; }
    try {
      setResult(importSummary(await api.post<ImportResult>("/v1/admin/import", text)));
      setError(null);
      onImported?.();
    } catch (e) {
      setResult(null);
      setError(errorText(e));
    }
  };
  const pick = async (file: File | undefined) => { if (file) setText(await file.text()); };

  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Export</h2>
        <p className="text-sm text-muted-foreground">Downloads every match as NDJSON, one item per line (the trash is included unless you pick a status).</p>
        <ItemFilters filter={filter} onFilter={setFilter} />
        <div><Button variant="outline" onClick={() => void doExport()}>Download export</Button></div>
      </div>
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Import</h2>
        <p className="text-sm text-muted-foreground">A JSON array or NDJSON in the export format, up to {IMPORT_MAX_ITEMS} items and 8 MiB. Items already stored are skipped.</p>
        <input type="file" accept=".ndjson,.json,.jsonl,text/plain,application/json" aria-label="Import file" onChange={(e) => void pick(e.target.files?.[0])} />
        <textarea className="min-h-40 w-full rounded-md border border-input bg-transparent p-2 font-mono text-xs" aria-label="Import text" value={text} onChange={(e) => setText(e.target.value)} />
        <div><Button onClick={() => void doImport()}>Import</Button></div>
        {result && <p role="status" className="text-sm">{result}</p>}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
