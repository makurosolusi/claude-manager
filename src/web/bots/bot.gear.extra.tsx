import type { ReactNode } from "react";
import { ACC, Detail, INK, Ln, STICKER } from "./bot.paint.tsx";

const ink = (w: number) => ({ fill: "none", stroke: INK, strokeWidth: w, strokeLinecap: "round", strokeLinejoin: "round" }) as const;
const STAR5 = "M32 1L33.53 4.9L37.71 5.15L34.47 7.8L35.53 11.85L32 9.6L28.47 11.85L29.53 7.8L26.29 5.15L30.47 4.9Z";

/** Accessories of the 20 non-preset bots; an unknown name gets the default ball antenna. */
export function extraGear(accessory: string, mini: boolean): ReactNode {
  switch (accessory) {
    case "leaf": return <>
      <Ln d="M32 16V9" w={2} /><path d="M31 10C25 11 20 7 20 2C26 1 31 4 31 10z" {...STICKER} /><path d="M33 8C37 9 43 6 44 1C38 0.5 33 3 33 8z" {...STICKER} />
      <Detail mini={mini}><path d="M30 9.5 23 3.5M34 7.5 41 2" {...ink(1.2)} /></Detail>
    </>;
    case "flame": return <>
      <path d="M32 16C24 16 21 9 26 2C26 6 29 8 29 8C29 4 32 1 36 0.5C35 4 41 7 39 12C38 14.5 35 16 32 16z" {...STICKER} />
      <Detail mini={mini}><path d="M32 14c-2.5 0-4-2.5-2-5 .5 1.5 1.5 2 1.5 2 0-1.5 1-3 2.5-3.5-.3 1.5 1.5 2.5 1 4.5-.4 1.3-1.6 2-3 2z" fill={INK} /></Detail>
    </>;
    case "star": return <>
      <Ln d="M32 16V11" w={2} /><path d={STAR5} {...STICKER} strokeWidth={2} />
      <Detail mini={mini}><Ln d="M45 4v4M43 6h4M18 8v3M16.5 9.5h3" w={1} /></Detail>
    </>;
    case "bolt": return <>
      <path d="M36 0.5L25 11H31L27 18L39 7H33L37 0.5Z" {...STICKER} />
      <Detail mini={mini}><Ln d="M18 6l3 2M46 12l3-1M45 5l3-2" w={1} /></Detail>
    </>;
    case "waves": return <>
      <Ln d="M32 16V9" w={2} /><circle cx={32} cy={7} r={2.8} {...STICKER} /><Ln d="M26.5 3.5a5 5 0 0 0 0 7M37.5 3.5a5 5 0 0 1 0 7" w={1.8} />
      <Detail mini={mini}><Ln d="M22.5 1.5a9 9 0 0 0 0 11M41.5 1.5a9 9 0 0 1 0 11" w={1.5} /></Detail>
    </>;
    case "crown": return <>
      <path d="M13 19V6l9 7 10-11 10 11 9-7v13z" {...STICKER} />
      <Detail mini={mini}><circle cx={32} cy={13} r={2.2} fill={INK} /><circle cx={20} cy={15} r={1.5} fill={INK} /><circle cx={44} cy={15} r={1.5} fill={INK} /></Detail>
    </>;
    case "halo": return <>
      <ellipse cx={32} cy={7} rx={13} ry={4} fill="none" stroke={INK} strokeWidth={6} /><ellipse cx={32} cy={7} rx={13} ry={4} fill="none" stroke={ACC} strokeWidth={3} />
      <Detail mini={mini}><Ln d="M52 3v5M49.5 5.5h5" w={1} /></Detail>
    </>;
    case "horns": return <>
      <path d="M16 19C11 13 11 6 15 1C17 7 20 11 24 16z" {...STICKER} /><path d="M48 19C53 13 53 6 49 1C47 7 44 11 40 16z" {...STICKER} />
      <Detail mini={mini}><path d="M14.5 10l3 1M49.5 10l-3 1" {...ink(1.2)} /></Detail>
    </>;
    case "cap": return <>
      <path d="M11 21C11 8 21 4 32 4C43 4 52 8 52 21z" {...STICKER} /><path d="M44 21H62C62 17 57 15.5 48 16.5z" {...STICKER} />
      <Detail mini={mini}><circle cx={32} cy={4.5} r={2} fill={INK} /><path d="M32 6v14" {...ink(1.2)} /></Detail>
    </>;
    case "beanie": return <>
      <path d="M11 20C11 4 53 4 53 20z" {...STICKER} /><rect x={9} y={16} width={46} height={8} rx={4} {...STICKER} /><circle cx={32} cy={4} r={3.8} {...STICKER} />
      <Detail mini={mini}><path d="M17 17.5v5M23 17.5v5M29 17.5v5M35 17.5v5M41 17.5v5M47 17.5v5" {...ink(1.2)} /></Detail>
    </>;
    case "plume": return <>
      <path d="M11 23C11 7 53 7 53 23z" {...STICKER} /><path d="M32 9C33 2 42 0.5 50 3C44 3.5 39 6 35 10z" {...STICKER} />
      <Detail mini={mini}><path d="M32 10v12" {...ink(1.5)} /><circle cx={17} cy={19} r={1.2} fill={INK} /><circle cx={47} cy={19} r={1.2} fill={INK} /></Detail>
    </>;
    case "aviator": return <>
      <path d="M11 21C11 6 53 6 53 21z" {...STICKER} /><Ln d="M11 15H53" w={2} /><circle cx={24} cy={13} r={5.5} {...STICKER} /><circle cx={40} cy={13} r={5.5} {...STICKER} />
      <Detail mini={mini}><circle cx={24} cy={13} r={2.6} fill={INK} /><circle cx={40} cy={13} r={2.6} fill={INK} /></Detail>
    </>;
    case "toque": return <>
      <path d="M19 21V13C12 13 12 3 19.5 4.5C21 0.5 28 0.5 31 3C34 0.5 41 0.5 43.5 4.5C51 3 51 13 45 13V21z" {...STICKER} />
      <Detail mini={mini}><path d="M19 16.5h26" {...ink(1.5)} /><path d="M26 9v4M32 7v6M38 9v4" {...ink(1.2)} /></Detail>
    </>;
    case "wizard-hat": return <>
      <path d="M17 20L35 0.5L47 20z" {...STICKER} /><path d="M7 21C19 16 45 16 57 21C45 25 19 25 7 21z" {...STICKER} />
      <Detail mini={mini}><circle cx={34} cy={11} r={1.8} fill={INK} /><circle cx={29} cy={16} r={1.1} fill={INK} /></Detail>
    </>;
    case "cat-ears": return <>
      <path d="M12 25L14 5L29 17z" {...STICKER} /><path d="M52 25L50 5L35 17z" {...STICKER} />
      <Detail mini={mini}><path d="M16 18L17 10L23 15zM48 18L47 10L41 15z" fill={INK} /><Ln d="M1.5 43h7M1.5 48l7-2M62.5 43h-7M62.5 48l-7-2" w={1} /></Detail>
    </>;
    case "bunny-ears": return <>
      <ellipse cx={22} cy={9} rx={5} ry={9} transform="rotate(-12 22 9)" {...STICKER} /><ellipse cx={42} cy={9} rx={5} ry={9} transform="rotate(12 42 9)" {...STICKER} />
      <Detail mini={mini}><ellipse cx={22} cy={9.5} rx={2} ry={5.5} transform="rotate(-12 22 9.5)" fill={INK} /><ellipse cx={42} cy={9.5} rx={2} ry={5.5} transform="rotate(12 42 9.5)" fill={INK} /></Detail>
    </>;
    case "propeller": return <>
      <path d="M15 20C15 9 49 9 49 20z" {...STICKER} /><Ln d="M32 10V6" w={2} />
      <ellipse cx={23.5} cy={4} rx={8} ry={2.6} {...STICKER} /><ellipse cx={40.5} cy={4} rx={8} ry={2.6} {...STICKER} /><circle cx={32} cy={4.5} r={2.2} fill={INK} />
      <Detail mini={mini}><Ln d="M11 1.5q-3 2.5 0 5M53 1.5q3 2.5 0 5" w={1} /></Detail>
    </>;
    case "antennae": return <>
      <Ln d="M23 16L16 6M41 16L48 6" w={2} /><circle cx={15} cy={5} r={3.4} {...STICKER} /><circle cx={49} cy={5} r={3.4} {...STICKER} />
      <Detail mini={mini}><circle cx={15} cy={5} r={1.2} fill={INK} /><circle cx={49} cy={5} r={1.2} fill={INK} /></Detail>
    </>;
    case "mohawk": return <>
      <path d="M20 19L21 5L26 13L30 1L34 13L39 2L42 13L45 6L46 19z" {...STICKER} />
      <Detail mini={mini}><circle cx={10} cy={42} r={2.6} fill="none" stroke={INK} strokeWidth={1.6} /></Detail>
    </>;
    case "bow": return <>
      <path d="M32 10L20 3V17zM32 10L44 3V17z" {...STICKER} /><circle cx={32} cy={10} r={3.6} {...STICKER} />
      <Detail mini={mini}><path d="M24 7v6M40 7v6" {...ink(1.2)} /></Detail>
    </>;
    default: return <><Ln d="M32 16V9" w={2} /><circle cx={32} cy={7} r={3.4} {...STICKER} /></>;
  }
}
