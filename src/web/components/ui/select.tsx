import type { ComponentProps } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn.ts";

/** Props of Select: a native select's props; `label` is its accessible name and `className` styles the wrapper (set a width there). */
export interface SelectProps extends Omit<ComponentProps<"select">, "aria-label"> {
  label: string;
}

/** A styled native select (`h-hit`, input border, md radius, our chevron): the native list keeps the phone picker and keyboard type-ahead. */
export function Select({ label, className, children, ...rest }: SelectProps) {
  return (
    <span className={cn("relative inline-flex min-w-0", className)}>
      <select aria-label={label} {...rest}
        className="h-hit w-full min-w-0 appearance-none rounded-md border border-input bg-background pr-8 pl-2.5 text-ui text-foreground focus-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive max-sm:h-touch max-sm:text-base">
        {children}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
    </span>
  );
}
