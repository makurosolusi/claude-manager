import type { CSSProperties, JSX, ReactNode } from "react";
import { words } from "../../lang/lang.ts";
import { hasFace, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";
import { ManagerPortrait } from "@/managers/manager.face.tsx";
import { HOUSE_LOOK } from "@/managers/manager.looks.ts";
// As text: an imported stylesheet would join the first load's (Bun puts a lazy chunk's CSS there).
import css from "./tidy.scene.css" with { type: "text" };

/** Half of the tidyings take 89 s and the longest measured 167 s: past this the foot admits it is slow. */
const LONG_MS = 150_000;
/** No tidying lasts this long: its end was lost, so the scene gives way to the thin line. */
const STUCK_MS = 600_000;

const SAY = words(
  {
    title: "Tidying this chat's memory", named: (name: string) => `${name} is tidying this chat's memory`,
    long: "Long chat", keep: "Keeping what matters", stored: "Neatly stored",
    work: "Unfinished work comes along", rules: "Your decisions and requests are remembered", files: "The files being worked on are noted",
    usual: "Usually 1–2 minutes. You can keep writing.", slow: "A little longer than usual. You can keep writing.",
  },
  {
    title: "Merapikan ingatan chat ini", named: (name) => `${name} sedang merapikan ingatan`,
    long: "Obrolan panjang", keep: "Diambil intinya", stored: "Tersimpan rapi",
    work: "Pekerjaan yang belum selesai ikut terbawa", rules: "Keputusan dan permintaan Anda diingat", files: "File yang sedang dikerjakan dicatat",
    usual: "Biasanya 1–2 menit. Anda bisa terus menulis.", slow: "Sedikit lebih lama dari biasanya. Anda bisa terus menulis.",
  },
);

const ICONS = {
  // lucide CircleDashed: open work must not look ticked off.
  job: <path d="M10.1 2.182a10 10 0 0 1 3.8 0M13.9 21.818a10 10 0 0 1-3.8 0M17.609 3.721a10 10 0 0 1 2.69 2.7M2.182 13.9a10 10 0 0 1 0-3.8M20.279 17.609a10 10 0 0 1-2.7 2.69M21.818 10.1a10 10 0 0 1 0 3.8M3.721 6.391a10 10 0 0 1 2.7-2.69M6.391 20.279a10 10 0 0 1-2.69-2.7" />,
  rule: <path d="M6 21V4M6 4h11l-2.5 4L17 12H6" />,
  file: <path d="M7 3h7l4 4v14H7z M14 3v4h4" />,
};
/** The three things kept, in the order they fly. `at`: seconds into the loop. */
const KINDS = [
  { tone: "tidy-info", icon: "job", say: "work", at: 0 },
  { tone: "tidy-warn", icon: "rule", say: "rules", at: 4 },
  { tone: "tidy-ok", icon: "file", say: "files", at: 8 },
] as const;
/** Where each flying note starts in the heap: x, y, tilt. */
const NOTES = [[58, 66, -9], [88, 80, 8], [42, 88, 5]] as const;

const vars = (v: Record<string, string>) => v as CSSProperties;
const rowY = (row: number) => 43 + row * 30;
/** The shelf's cards from the top down, three of them above the frame. The strip moves down three rows in one
    loop, and the kinds repeat every three rows, so its last picture is its first. */
const STRIP = [-3, -2, -1, 0, 1, 2].map((row) => ({ row, kind: KINDS[2 - ((row + 3) % 3)]! }));

/** A kept thing: a small card with its sign, its middle at 0,0. */
const Card = ({ icon }: { icon: keyof typeof ICONS }) => (
  <>
    <rect className="tidy-tone" x="-17" y="-9.5" width="34" height="19" rx="4" />
    <g transform="translate(-13.5 -6) scale(.5)" className="tidy-tink" style={{ strokeWidth: 3.4 }}>{ICONS[icon]}</g>
    <path className="tidy-tink" d="M3 -2.5h9M3 2.5h6" />
  </>
);

/** A chat note: bubble with a tail and two lines of writing, its middle at 0,0. */
function Bubble({ paper, ink, long = 22, short = 14 }: { paper: string; ink: string; long?: number; short?: number }) {
  return (
    <>
      <path className={paper} d="M-20 -13h40a5 5 0 0 1 5 5v14a5 5 0 0 1 -5 5h-28l-7 7v-7h-5a5 5 0 0 1 -5 -5v-14a5 5 0 0 1 5 -5z" />
      <path className={ink} d={`M-15 -4h${long}M-15 3h${short}`} />
    </>
  );
}

const Star = ({ x, y, s }: { x: number; y: number; s: number }) => (
  <g transform={`translate(${x} ${y}) scale(${s})`}><path className="tidy-star" d="M0 -7l1.8 5.2L7 0 1.8 1.8 0 7 -1.8 1.8 -7 0l5.2 -1.8z" /></g>
);

/** The drawing: a heap of notes, the chest, the shelf. Placing groups use the `transform` attribute; only classed ones move. */
const ART = (
  <svg className="tidy-art block h-auto w-full overflow-visible" viewBox="0 12 400 120" aria-hidden="true">
    <ellipse className="tidy-floor" cx="66" cy="121" rx="54" ry="6" /><ellipse className="tidy-floor" cx="200" cy="125" rx="52" ry="6" /><ellipse className="tidy-floor" cx="334" cy="125" rx="46" ry="6" />
    <g className="tidy-heap">
      <g><g transform="translate(40 106) rotate(-6)"><Bubble paper="tidy-paper" ink="tidy-ink" /></g></g>
      <g><g transform="translate(92 105) rotate(9)"><Bubble paper="tidy-paper" ink="tidy-ink" long={14} short={24} /></g></g>
      <g><g transform="translate(66 98) rotate(-3)"><Bubble paper="tidy-paper" ink="tidy-ink" long={26} short={18} /></g></g>
    </g>
    <rect className="tidy-wood" x="298" y="24" width="72" height="99" rx="7" />
    {KINDS.map((k, i) => <rect key={k.at} className="tidy-hole" x="304" y={30 + i * 30} width="60" height="26" rx="4" />)}
    {KINDS.map((k, i) => <g key={k.at} className="tidy-ghost" transform={`translate(326 ${rowY(2 - i) - 8}) scale(.66)`}>{ICONS[k.icon]}</g>)}
    {/* A nested svg cuts at the shelf's frame without an id. */}
    <svg x="299" y="25" width="70" height="97" viewBox="299 25 70 97">
      <g className="tidy-shelf">
        {STRIP.map(({ row, kind }) => (
          <g key={row} className={kind.tone} transform={`translate(334 ${rowY(row)})`}>
            <g className={row < 0 ? "tidy-next" : "tidy-first"} style={vars({ "--at": `${kind.at}s` })}><Card icon={kind.icon} /></g>
          </g>
        ))}
      </g>
    </svg>
    <rect className="tidy-hole" x="172" y="86" width="56" height="12" rx="5" />
    {NOTES.map(([x, y, r], i) => {
      const { tone, at } = KINDS[i]!;
      const delay = { "--at": `${at}s` };
      return (
        <g key={at} className={tone} transform={`translate(${x} ${y})`}>
          <g className="tidy-nx" style={vars({ ...delay, "--nx": `${200 - x}px` })}>
            <g className="tidy-ny" style={vars({ ...delay, "--up": `${24 - y}px`, "--ny": `${98 - y}px` })}>
              <g className="tidy-n" style={vars({ ...delay, "--r": `${r}deg` })}><Bubble paper="tidy-tone" ink="tidy-tink" /></g>
            </g>
          </g>
        </g>
      );
    })}
    {KINDS.map((k, i) => {
      const delay = { "--at": `${k.at}s` };
      return (
        <g key={k.at} className={k.tone} transform="translate(206 98)">
          <g className="tidy-cx" style={vars({ ...delay, "--cx": "128px" })}>
            {/* First round: the rows fill from the bottom; later ones all land on top. */}
            <g className="tidy-cy" style={vars({ ...delay, "--cup": "-70px", "--cy": `${rowY(2 - i) - 98}px`, "--top": `${rowY(0) - 98}px` })}>
              <rect className="tidy-slot tidy-tone" style={vars(delay)} x="-30" y="-13" width="60" height="26" rx="4" />
              <g className="tidy-c" style={vars(delay)}><Card icon={k.icon} /></g>
            </g>
          </g>
        </g>
      );
    })}
    <g className="tidy-chest"><path className="tidy-box" d="M164 92h72l-5 29a4 4 0 0 1 -4 3h-54a4 4 0 0 1 -4 -3z" /><rect className="tidy-box" x="160" y="88" width="80" height="10" rx="4" /><path className="tidy-ink" d="M192 108h16" /></g>
    <Star x={172} y={84} s={1} /><Star x={228} y={82} s={0.8} /><Star x={243} y={96} s={0.6} />
  </svg>
);

const age = (at: string | null, now: number) => (at ? now - Date.parse(at) : 0);

/** `before` until `ms` have passed since `at`, then `after`. Only this ticks: the elements it hands back are not drawn again. */
function Until({ at, ms, before, after }: { at: string | null; ms: number; before: ReactNode; after: ReactNode }) {
  const now = useNow(SECOND_TICK_MS);
  return age(at, now) >= ms ? after : before;
}

function Since({ at }: { at: string }) {
  const now = useNow(SECOND_TICK_MS);
  return <span aria-hidden className="ml-auto flex-none text-xs whitespace-nowrap text-muted-foreground tabular-nums">{fmtSpan(age(at, now))}</span>;
}

export interface TidyProps {
  /** When it began. */
  at: string | null;
  /** This chat's manager; without it the house face and a title without a name. */
  self?: { name: string; animal?: string | null };
  /** Drawn instead once it has lasted too long to be believed. */
  line: JSX.Element;
}

/** The chat's memory being tidied: notes fly into the manager's chest and what is kept of them goes to the shelf. */
export function TidyScene({ at, self, line }: TidyProps) {
  const t = SAY();
  const title = self ? t.named(self.name) : t.title;
  const card = (
    <div role="status" aria-label={title} className="tidy-card mx-auto w-full max-w-[26rem] min-w-0 rounded-xl bg-card px-4 py-3">
      <style>{css as unknown as string}</style>
      <div className="flex min-w-0 items-baseline gap-2 text-sm">
        <b className="min-w-0 truncate font-medium">{title}</b>
        {at && <Since at={at} />}
      </div>
      <div className="relative isolate">
        {ART}
        <div aria-hidden className="tidy-face absolute top-[5%] left-1/2 -z-10 w-[19.5%] -translate-x-1/2">
          {self && hasFace(self.animal)
            ? <ManagerAvatar animal={self.animal} call={self.name} state="working" decorative />
            : <span><ManagerPortrait look={HOUSE_LOOK} size={64} state="working" /></span>}
        </div>
      </div>
      <div className="mt-0.5 grid grid-cols-3 text-center text-xs text-muted-foreground"><span>{t.long}</span><span>{t.keep}</span><span>{t.stored}</span></div>
      <div aria-hidden className="tidy-say relative mt-2.5 h-5 text-center text-[13px]">
        {KINDS.map((k) => (
          <p key={k.at} className={`${k.tone} absolute inset-0 m-0 flex items-center justify-center gap-1.5 opacity-0 first:opacity-100`} style={vars({ "--at": `${k.at}s` })}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-[15px] flex-none text-(--c)">{ICONS[k.icon]}</svg>
            {t[k.say]}
          </p>
        ))}
      </div>
      <p className="mt-2 text-center text-xs text-muted-foreground"><Until at={at} ms={LONG_MS} before={t.usual} after={t.slow} /></p>
    </div>
  );
  return <Until at={at} ms={STUCK_MS} before={card} after={line} />;
}
