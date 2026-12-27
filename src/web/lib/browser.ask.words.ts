import { siteOf, type PermissionName } from "../../browser/browser.permissions.text.ts";
import { words } from "../../lang/lang.ts";

// The words of a site's question, apart from its component: the server reaches them through browser.view.ts.

// The English of these matches browser.permissions.text.ts, which the server also loads.
const SAY = words(
  {
    use: { camera: "use the camera", microphone: "use the microphone", geolocation: "know the location", notifications: "send notifications", "clipboard-read": "read the clipboard" },
    and: " and ", andUse: " and use ",
    wants: (site: string, uses: string) => `${site} wants to ${uses}`,
  },
  {
    use: { camera: "memakai kamera", microphone: "memakai mikrofon", geolocation: "mengetahui lokasi", notifications: "mengirim notifikasi", "clipboard-read": "membaca clipboard" },
    and: " dan ", andUse: " dan memakai ",
    wants: (site, uses) => `${site} ingin ${uses}`,
  },
);

/** "meet.example.com wants to use the camera and the microphone", in the owner's language. */
export function askSay(origin: string, wants: readonly PermissionName[]): string {
  const t = SAY();
  return t.wants(siteOf(origin), wants.map((w) => t.use[w]).join(t.and).replace(t.andUse, t.and));
}
