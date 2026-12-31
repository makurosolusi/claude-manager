// The words of the card that replaces a laptop-only feature; REMOTES_SAY (remotes.words.ts) takes them in too.
import { words } from "../../lang/lang.ts";

export const REMOTE_ONLY_SAY = words(
  {
    thisIs: (label: string) => `This is the ${label} dashboard`, onlyLaptop: (what: string) => `${what} is only available on your laptop.`,
    managedLaptop: "Remotes are managed from your laptop.", openLaptop: "Open laptop dashboard",
  },
  {
    thisIs: (label) => `Ini dashboard ${label}`, onlyLaptop: (what) => `${what} hanya ada di laptop Anda.`,
    managedLaptop: "Remote diatur dari laptop Anda.", openLaptop: "Buka dashboard laptop",
  },
);
