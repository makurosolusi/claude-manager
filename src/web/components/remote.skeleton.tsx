import { SkeletonBar } from "@/components/ui/skeleton.tsx";

/** A grey placeholder for one remote card while the list loads; announced once by the page, hidden from screen readers itself. */
export function RemoteSkeleton() {
  return (
    <div aria-hidden className="flex items-center gap-3 rounded-lg border bg-card px-3 py-3">
      <SkeletonBar className="size-2.5 rounded-full" />
      <SkeletonBar className="h-4 w-28" />
      <SkeletonBar className="hidden h-4 w-16 sm:block" />
      <SkeletonBar className="ml-auto h-4 w-20" />
    </div>
  );
}
