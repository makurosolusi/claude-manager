/** A grey placeholder for one remote card while the list loads; announced once by the page, hidden from screen readers itself. */
export function RemoteSkeleton() {
  return (
    <div aria-hidden className="flex animate-pulse items-center gap-3 rounded-lg border bg-card px-3 py-3 motion-reduce:animate-none">
      <span className="size-2.5 rounded-full bg-muted" />
      <span className="h-4 w-28 rounded bg-muted" />
      <span className="hidden h-4 w-16 rounded bg-muted sm:block" />
      <span className="ml-auto h-4 w-20 rounded bg-muted" />
    </div>
  );
}
