/** Label/value pairs of an expanded log row; values in `mono` (paths, commands, ids) are code and break anywhere. A third part is the value's title. */
export function DetailList({ fields, mono = [] }: { fields: readonly (readonly [string, string, string?])[]; mono?: readonly string[] }) {
  return (
    <dl className="flex flex-col gap-1">
      {fields.map(([k, v, title]) => (
        <div key={k} className="flex flex-wrap gap-x-4 sm:flex-nowrap">
          <dt className="w-28 shrink-0 text-muted-foreground">{k}</dt>
          <dd title={title} className={`min-w-0 flex-1 ${mono.includes(k) ? "font-mono text-xs break-all" : "break-words"}`}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
