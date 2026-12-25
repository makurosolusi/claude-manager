import type { WindowGap } from "../../server/windows.api.ts";
import { words } from "../../lang/lang.ts";

export const WINDOWS_API = "/api/windows";

const span = (min: number, hour: string, minute: string) => [min >= 60 ? `${Math.floor(min / 60)} ${hour}` : "", min % 60 || min < 60 ? `${min % 60} ${minute}` : ""].filter(Boolean).join(" ");
const two = (n: number) => String(n).padStart(2, "0");

const SAY = words(
  {
    locale: "en-GB", colon: ":", dash: "-", took: (min: number) => span(min, "h", "min"),
    none: (when: string, took: string) => `No dashboard window was connected, ${when} (${took}).`,
    running: "The app on this computer kept running; voice, video and recording in a browser cannot run meanwhile.",
    unknown: (took: string) => `The app itself was not running for ${took} of that, so that part is unknown.`,
  },
  {
    locale: "id-ID", colon: ".", dash: "–", took: (min) => span(min, "jam", "menit"),
    none: (when, took) => `Tidak ada jendela dashboard yang terhubung, ${when} (${took}).`,
    running: "Aplikasi di komputer ini tetap berjalan; suara, video, dan rekaman di browser tidak bisa jalan selama itu.",
    unknown: (took) => `Aplikasinya sendiri tidak berjalan selama ${took} dari waktu itu, jadi bagian itu tidak diketahui.`,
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
  return `${t.none(when, t.took(g.minutes))} ${g.unknownMinutes ? t.unknown(t.took(g.unknownMinutes)) : t.running}`;
}

/** The history lists only times with no window at all; one window kind's silence would add a row at every glance away. */
export const noWindowGaps = (gaps: readonly WindowGap[]): WindowGap[] => gaps.filter((g) => !g.kind);

/** The listed gaps that ended inside [lower, upper): the stretch one page of another list covers. */
export const gapsBetween = (gaps: readonly WindowGap[], lower: number, upper: number): WindowGap[] =>
  noWindowGaps(gaps).filter((g) => Date.parse(g.to) >= lower && Date.parse(g.to) < upper);
