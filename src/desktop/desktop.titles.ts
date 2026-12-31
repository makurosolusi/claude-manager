import { type Lang, words } from "../lang/lang.ts";
import { CLOSES, type Closes, type Consequence } from "./desktop.types.ts";

// A question by what the press leads to, for the server (the card, Needs you) and the page alike: no React, node or config here.

type Lead = Exclude<Consequence, "none"> | Closes;
const TITLES = words<Record<Lead, (app: string) => string>>(
  {
    send: (app) => `Send in ${app}`, call: (app) => `Start a call in ${app}`, delete: (app) => `Delete in ${app}`, pay: (app) => `Pay or order in ${app}`,
    post: (app) => `Post in ${app}`, leave: (app) => `Leave or end it in ${app}`, accept: (app) => `Agree or give access in ${app}`,
    run: (app) => `Run or change something in ${app}`,
    program: (app) => `Quit ${app}`, window: (app) => `Close a window of ${app}`, windows: (app) => `Close all windows of ${app}`,
  },
  {
    send: (app) => `Kirim di ${app}`, call: (app) => `Mulai panggilan di ${app}`, delete: (app) => `Hapus di ${app}`, pay: (app) => `Bayar atau pesan di ${app}`,
    post: (app) => `Terbitkan di ${app}`, leave: (app) => `Keluar atau akhiri di ${app}`, accept: (app) => `Setujui atau beri akses di ${app}`,
    run: (app) => `Jalankan atau ubah sesuatu di ${app}`,
    program: (app) => `Tutup aplikasi ${app}`, window: (app) => `Tutup satu jendela di ${app}`, windows: (app) => `Tutup semua jendela di ${app}`,
  },
);
/** Their title says it all: what has the keyboard, or the menu item's name, adds nothing. */
const WHOLE: ReadonlySet<string> = new Set(CLOSES);

/** The question, or null when `leads` says nothing this version knows ("none" too): the caller then asks by the verb. A name that only repeats the app's is left out. */
export function leadTitle(leads: string | undefined, name: string, app: string, lang: Lang): string | null {
  const titles = TITLES(lang);
  if (!leads || !Object.hasOwn(titles, leads)) return null;
  const title = titles[leads as Lead](app);
  const own = WHOLE.has(leads) ? "" : name.trim().toLowerCase();
  return own && own !== app.trim().toLowerCase() ? `${title}: "${name}"?` : `${title}?`;
}
