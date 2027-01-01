import { type Helper, HelperError } from "../desktop/desktop.client.ts";
import type { BrokerDeps } from "./desktop.deps.ts";
import type { Link } from "./desktop.link.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// The pictures the owner watches an agent's work by: of the window worked in behind his, else of the display. One at a time.

/** A window that need not be in front, and its program's own name. */
export interface Works { app: string; pid: number; windowId: number }
export interface Frame { data: string; w: number; h: number }

export interface LiveOwner {
  on(): boolean;
  /** Brings what the owner knows up to now. */
  sync(): void;
  /** The window worked in behind; null = none, so the live picture is the display. */
  worksIn(): Works | null;
  /** Whether what goes on now still does when the returned function is called: no Stop, no lock, the same holder. */
  watch(): () => boolean;
  /** A new picture of the window worked in, never of the display. */
  seen(image: string, app: string): void;
  /** Waits; may end early. */
  nap(ms: number): Promise<void>;
  logOnce(what: string, err: unknown | null): void;
}

export interface Live {
  /** Begins a new picture of the window worked in, if one is due. Nothing waits for it. */
  shoot(): void;
  /** The window worked in behind while there is one, and its program's name in `app`; else the display, with null. */
  frame(): Promise<Frame & { app: string | null }>;
}

/** The shortest time between the begins of two pictures of one window, whoever asks. */
const GAP_MS = 700;
/** A picture takes the program's own time, so the next one begins only after this many times what the last one took. */
const SHARE = 5;
/** No longer than this: the client gives a picture up after 3 s, and a Mac that slept meanwhile makes it look like hours. */
const GAP_MAX_MS = 15_000;
/** How often `frame` takes a picture whose window is no longer the one worked in. */
const TRIES = 2;

const sameWindow = (a: Works | null, b: Works | null) => a?.pid === b?.pid && a?.windowId === b?.windowId;

export function createLive(deps: Pick<BrokerDeps, "now">, link: Pick<Link, "live" | "fits" | "ensure">, owner: LiveOwner): Live {
  /** The picture being taken: the helper refuses two at a time. Never rejects. */
  let taking: Promise<void> | null = null;
  /** The last picture of a window: when it was begun and how long the next one waits after that. */
  let last: { works: Works; at: number; gap: number } | null = null;
  /** Calls of `frame` that wait for their turn. Their picture reaches the page too, so `shoot` leaves it to them. */
  let waiting = 0;

  function restOf(works: Works): number {
    if (!last || !sameWindow(last.works, works)) return 0;
    const gone = deps.now() - last.at;
    return gone < 0 ? 0 : Math.max(0, last.gap - gone); // a clock set back never makes it wait
  }

  const isStill = (works: Works | null) => (owner.sync(), sameWindow(owner.worksIn(), works));

  function take(helper: Helper, works: Works | null): Promise<Frame> {
    const at = deps.now(), goesOn = owner.watch();
    const picture = helper.call<Frame>("frame", works ? { behind: { pid: works.pid, windowId: works.windowId } } : {});
    const ended = () => {
      taking = null;
      if (works) last = { works, at, gap: Math.min(GAP_MAX_MS, Math.max(GAP_MS, SHARE * (deps.now() - at))) };
    };
    taking = picture.then(
      ({ data }) => {
        ended();
        if (!works) return;
        owner.logOnce("picture of the window", null);
        if (isStill(works) && goesOn()) owner.seen(data, works.app);
      },
      (err) => {
        ended();
        if (works && !(err instanceof HelperError && err.code === "busy") && isStill(works) && goesOn()) owner.logOnce("picture of the window", err);
      },
    );
    return picture;
  }

  /** Takes a picture of what is worked in, as soon as one may begin. */
  async function next(): Promise<{ works: Works | null; frame: Frame }> {
    for (;;) {
      if (!owner.on()) throw new HelperError("off", `${DESKTOP_NAME} is off`);
      const helper = await link.ensure();
      if (taking) {
        await taking;
        continue; // everything may be different now
      }
      owner.sync();
      const works = owner.worksIn();
      // An older helper does not know the field: its display would pass for that window.
      if (works && !link.fits()) throw new HelperError("helper", `the ${DESKTOP_NAME} helper has another version and cannot take a picture of one window`);
      const rest = works ? restOf(works) : 0;
      if (rest === 0) return { works, frame: await take(helper, works) };
      waiting++;
      // In parts: the rest is over as soon as another window is worked in, or none.
      await owner.nap(Math.min(rest, GAP_MS)).finally(() => waiting--);
    }
  }

  return {
    shoot() {
      const works = owner.worksIn(), helper = link.live();
      if (!works || !helper || taking || waiting > 0 || !owner.watch()() || !link.fits() || restOf(works) > 0) return;
      take(helper, works).catch(() => {}); // logged in take
    },
    async frame() {
      for (let i = 0; i < TRIES; i++) {
        const { works, frame } = await next();
        if (!owner.on()) throw new HelperError("off", `${DESKTOP_NAME} is off`);
        if (isStill(works)) return { ...frame, app: works?.app ?? null };
      }
      throw new HelperError("changed", "the window agents work in changed while its picture was taken");
    },
  };
}
