import type { WindowGap } from "../../server/windows.api.ts";
import { words } from "../../lang/lang.ts";

export const WINDOWS_API = "/api/windows";

const span = (min: number, hour: string, minute: string) => [min >= 60 ? `${Math.floor(min / 60)} ${hour}` : "", min % 60 || min < 60 ? `${min % 60} ${minute}` : ""].filter(Boolean).join(" ");
const two = (n: number) => String(n).padStart(2, "0");

const SAY = words(
  {
    locale: "en-GB", colon: ":", dash: "-", took: (min: number) => span(min, "h", "min"),
    all: (when: string, took: string) => `No dashboard window was connected, ${when} (${took}). Work on this computer went on; voice, video and recording in your browser stopped.`,
    one: (kind: string, when: string, took: string) => `No window of ${kind} was connected, ${when} (${took}).`,
    unknown: (took: string) => `The app itself was not running for ${took} of that, so that part is unknown.`,
    kind: (kind: string) => kind,
  },
  {
    locale: "id-ID", colon: ".", dash: "–", took: (min) => span(min, "jam", "menit"),
    all: (when, took) => `Tidak ada jendela dashboard yang terhubung, ${when} (${took}). Pekerjaan di komputer ini tetap jalan; suara, video, dan rekaman di browser Anda berhenti.`,
    one: (kind, when, took) => `Tidak ada jendela ${kind} yang terhubung, ${when} (${took}).`,
    unknown: (took) => `Aplikasinya sendiri tidak berjalan selama ${took} dari waktu itu, jadi bagian itu tidak diketahui.`,
    kind: (kind) => kind.replace(/^(Edge|Opera|Firefox|Chrome|Safari|Browser) on /, "$1 di ").replace("another system", "sistem lain").replace(" via ", " lewat "),
  },
);

/** The sentence of one gap, in the viewer's own time. It says when, never why. */
export function gapSentence(g: WindowGap): string {
  const t = SAY();
  const [from, to] = [new Date(g.from), new Date(g.to)];
  const clock = (d: Date) => `${two(d.getHours())}${t.colon}${two(d.getMinutes())}`;
  // The row sits under the day it ended; a start on another day carries its date.
  const day = from.toDateString() === to.toDateString() ? "" : `${from.toLocaleDateString(t.locale, { day: "numeric", month: "short" })} `;
  const when = `${day}${clock(from)}${t.dash}${clock(to)}`;
  const main = g.kind ? t.one(t.kind(g.kind), when, t.took(g.minutes)) : t.all(when, t.took(g.minutes));
  return g.unknownMinutes ? `${main} ${t.unknown(t.took(g.unknownMinutes))}` : main;
}

/** The gaps that ended inside [lower, upper): the stretch one page of another list covers. */
export const gapsBetween = (gaps: readonly WindowGap[], lower: number, upper: number): WindowGap[] =>
  gaps.filter((g) => Date.parse(g.to) >= lower && Date.parse(g.to) < upper);
