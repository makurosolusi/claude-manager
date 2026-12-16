import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Joins class names, letting later Tailwind utilities override earlier ones (copied from claude-manager 3.22.1). */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
