import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** The spacing and type steps in ui.tokens.css; tailwind-merge must know them or `size-hit` and `size-6` would both stay. */
const merge = extendTailwindMerge({
  extend: {
    theme: {
      spacing: ["hit", "touch", "bar", "gutter", "gutter-sm", "gap"],
      text: ["ui", "meta", "title", "figure", "eyebrow"],
      shadow: ["raised", "overlay", "floating"],
    },
  },
});

/** Joins class names, letting later Tailwind utilities override earlier ones (shadcn/ui helper). */
export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
