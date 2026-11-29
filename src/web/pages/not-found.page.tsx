import { hashHref } from "@/lib/hash.route.ts";

/** Shown for an unknown route: says so and links back to Overview. */
export function NotFoundPage({ path }: { path: string }) {
  return (
    <section aria-labelledby="not-found" className="flex flex-col items-start gap-3 py-8">
      <h1 id="not-found" className="text-xl font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">There is no page at <code className="font-mono break-all">{path}</code>. Check the address, or go back to the start.</p>
      <a href={hashHref("/", {})} className="inline-flex min-h-9 items-center rounded-md border px-3 text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">Back to Overview</a>
    </section>
  );
}
