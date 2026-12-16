import { useEffect, useState } from "react";
import { trashWithUndo } from "../lib/actions.ts";
import { errorText, useApi } from "../lib/api.ts";
import { copyText, fmtDate, toJson, toMarkdown } from "../lib/format.ts";
import { KINDS, STATUSES, type Item } from "../lib/types.ts";
import { Badge } from "../ui/badge.tsx";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { ItemAudit } from "./ItemAudit.tsx";
import { ItemTriage } from "./ItemTriage.tsx";
import { useNotify } from "./Toasts.tsx";

const SELECT = "h-9 rounded-md border border-input bg-transparent px-2 text-sm";
const AREA = "min-h-32 w-full rounded-md border border-input bg-transparent p-2 text-sm";

/** The patch for what changed between the stored item and the form; labels come from a comma-separated field. */
export interface Form { title: string; body: string; status: string; kind: string; labels: string; note: string }

export function buildPatch(orig: Item, form: Form): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (form.title !== orig.title) patch.title = form.title;
  if (form.body !== (orig.body ?? "")) patch.body = form.body;
  if (form.status !== orig.status) patch.status = form.status;
  if (form.kind !== orig.kind) patch.kind = form.kind;
  if (form.note !== (orig.note ?? "")) patch.note = form.note;
  const labels = form.labels.split(",").map((l) => l.trim()).filter(Boolean);
  if (labels.join("\n") !== orig.labels.join("\n")) patch.labels = labels;
  return patch;
}

const formOf = (i: Item): Form => ({ title: i.title, body: i.body ?? "", status: i.status, kind: i.kind, labels: i.labels.join(", "), note: i.note ?? "" });

/** One item: the facts, an edit form, copy as Markdown or JSON, and move to the trash. */
export function ItemDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const api = useApi();
  const notify = useNotify();
  const [item, setItem] = useState<Item | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"details" | "audit">("details");

  useEffect(() => {
    api.call<Item>("GET", `/v1/admin/items/${id}`).then((i) => { setItem(i); setForm(formOf(i)); }).catch((e: unknown) => setError(errorText(e)));
  }, [api, id]);

  if (error) return <p role="alert" className="text-destructive">{error}</p>;
  if (!item || !form) return <p className="text-muted-foreground">Loading…</p>;
  const patch = buildPatch(item, form);
  const save = async () => {
    try {
      const next = await api.call<Item>("PATCH", `/v1/admin/items/${id}`, patch);
      setItem(next);
      setForm(formOf(next));
      notify({ text: "Saved" });
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  const copy = async (text: string, what: string) => notify(await copyText(text) ? { text: `Copied as ${what}` } : { text: "The browser refused to copy", tone: "error" });
  const set = (k: keyof Form) => (v: string) => setForm({ ...form, [k]: v });

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>← Back</Button>
        <h2 className="text-lg font-semibold">#{item.id}</h2>
        <Badge variant="secondary">{item.status}</Badge>
        {item.groupId && <Badge variant="outline">group #{item.groupId}</Badge>}
        {item.category && <Badge variant="outline">{item.category}</Badge>}
        {item.priority && <Badge variant={item.priority === "p1" ? "destructive" : "outline"}>{item.priority}</Badge>}
        {item.assignedTo && <Badge variant="outline">→ {item.assignedTo}</Badge>}
        <span className="text-muted-foreground">{item.project} · {item.machine} · v{item.cmVersion} · {item.os} · seen {item.count}× · {fmtDate(item.createdAt)}</span>
      </div>
      <div role="tablist" className="flex gap-1">
        {(["details", "audit"] as const).map((t) => <Button key={t} role="tab" aria-selected={tab === t} size="sm" variant={tab === t ? "secondary" : "ghost"} onClick={() => setTab(t)}>{t === "audit" ? "Audit" : "Details"}</Button>)}
      </div>
      {tab === "audit" ? <ItemAudit id={id} /> : (
        <>
          <Input aria-label="Title" value={form.title} onChange={(e) => set("title")(e.target.value)} />
          <textarea className={AREA} aria-label="Body" value={form.body} onChange={(e) => set("body")(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <select className={SELECT} aria-label="Status" value={form.status} onChange={(e) => set("status")(e.target.value)}>
              {[...STATUSES, ...(STATUSES.includes(item.status as never) ? [] : [item.status])].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select className={SELECT} aria-label="Kind" value={form.kind} onChange={(e) => set("kind")(e.target.value)}>
              {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
            <Input className="max-w-64" aria-label="Labels" placeholder="labels, comma separated" value={form.labels} onChange={(e) => set("labels")(e.target.value)} />
          </div>
          <Input aria-label="Note" placeholder="Note" value={form.note} onChange={(e) => set("note")(e.target.value)} />
          <ItemTriage item={item} onChange={setItem} />
          <div className="flex flex-wrap gap-2">
            <Button disabled={Object.keys(patch).length === 0} onClick={() => void save()}>Save</Button>
            <Button variant="outline" onClick={() => void copy(toMarkdown(item), "Markdown")}>Copy as Markdown</Button>
            <Button variant="outline" onClick={() => void copy(toJson(item), "JSON")}>Copy as JSON</Button>
            {item.status !== "trashed" && <Button variant="destructive" onClick={() => void trashWithUndo(api, [id], notify, onBack)}>Move to trash</Button>}
          </div>
        </>
      )}
    </section>
  );
}
