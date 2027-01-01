import { type Helper, HelperError, type HelperEvent } from "../desktop/desktop.client.ts";
import type { EnableResult } from "../desktop/desktop.install.ts";
import type { Grants, Reason } from "../desktop/desktop.types.ts";
import { type BrokerDeps, errorText } from "./desktop.deps.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// The one connection to the Desktop helper: made when somebody needs it, replaced when its version is old, one at a time.

export interface LinkOwner {
  /** Why nothing may be connected now; null = go. */
  blocked(): Reason | null;
  /** Nothing works, asks or waits, so the helper may be replaced. An agent may hold the Mac: it keeps it and has to look again. */
  free(): boolean;
  install(): Promise<EnableResult>;
  opened(helper: Helper, grants: Grants): void;
  event(event: Exclude<HelperEvent, { ev: "gone" }>): void;
  /** The connection ended by itself. */
  gone(): void;
  /** A connection is over, whoever ended it; called before `gone`. */
  over(): void;
}

export interface Link {
  live(): Helper | null;
  /** The live helper is the very version this program carries. */
  fits(): boolean;
  /** What the live helper understands (SPEAKS in desktop.types.ts); an older one does not say and speaks 1. */
  speaks(): number;
  opening(): boolean;
  /** The connection, made if there is none. */
  ensure(): Promise<Helper>;
  /** Ends the helper and connects to a new one: macOS may keep a permission's old answer per process. */
  restart(): Promise<Helper>;
  close(): void;
  /** Replaces an old helper that was in use until now. */
  tick(): void;
}

interface Dialled {
  helper: Helper;
  version: string;
  grants: Grants;
  speaks: number;
}

export function createLink(deps: Pick<BrokerDeps, "connect" | "version">, owner: LinkOwner): Link {
  let live: Helper | null = null;
  let fits = false;
  let speaks = 1;
  let opening: Promise<Helper> | null = null;
  /** Counts the connections: what an older one still says is not heard, except Esc. */
  let current = 0;
  /** An old helper is in use; it is replaced once nothing needs it. */
  let old = false;
  /** Tried once per process: a helper that still differs is used as it is. */
  let replaced = false;
  let failure = "";

  const givenUp = () => new HelperError("helper", "the connection was given up while it was made");

  async function dial(gen: number): Promise<Dialled> {
    let helper: Helper | null = null;
    helper = await deps.connect((event) => {
      if (gen !== current && event.ev !== "stop") return;
      if (event.ev !== "gone") return owner.event(event);
      if (!live || live !== helper) return; // still at hello, which fails by itself
      live = null;
      owner.over();
      owner.gone();
    });
    try {
      const { version, grants, speaks, stopped } = await helper.call<Pick<Dialled, "version" | "grants"> & { speaks?: unknown; stopped?: boolean }>("hello");
      if (stopped === true) owner.event({ ev: "stop" }); // Esc that no connection heard: the helper tells it only once
      if (typeof version !== "string" || !grants) throw new HelperError("helper", `the ${DESKTOP_NAME} helper answered hello without a version or permissions`);
      if (gen !== current) throw givenUp();
      return { helper, version, grants, speaks: typeof speaks === "number" ? speaks : 1 };
    } catch (err) {
      helper.close();
      throw err;
    }
  }

  async function open(gen: number): Promise<Helper> {
    let made = await dial(gen);
    const want = deps.version();
    const differs = !!want && made.version !== want && !replaced;
    old = differs && !owner.free();
    if (differs && !old) {
      replaced = true;
      made.helper.close();
      const r = await owner.install();
      if (!r.ok) throw new HelperError("helper", `the ${DESKTOP_NAME} helper could not be replaced (${r.why}): ${r.detail}`);
      if (gen !== current) throw givenUp();
      made = await dial(gen);
    }
    live = made.helper;
    fits = made.version === want;
    speaks = made.speaks;
    owner.opened(made.helper, made.grants);
    return made.helper;
  }

  function begin(first: Promise<unknown> = Promise.resolve()): Promise<Helper> {
    const gen = ++current;
    const mine = first.then(() => {
      if (gen !== current) throw givenUp();
      return open(gen);
    });
    opening = mine;
    const done = () => {
      if (opening === mine) opening = null;
    };
    mine.then(
      () => {
        done();
        failure = "";
      },
      (err) => {
        done();
        // A lasting failure is one line, not one for every try.
        if (errorText(err) !== failure) console.error(`desktop: no connection to the helper: ${(failure = errorText(err))}`);
      },
    );
    return mine;
  }

  const assertFree = () => {
    const why = owner.blocked();
    if (why) throw new HelperError(why, `${DESKTOP_NAME} does not connect now: ${why}`);
  };
  const close = () => {
    current++;
    live?.close();
    live = opening = null;
    owner.over();
  };

  return {
    live: () => live,
    fits: () => live !== null && fits,
    speaks: () => (live ? speaks : 1),
    opening: () => opening !== null,
    async ensure() {
      assertFree();
      return live ?? opening ?? begin();
    },
    async restart() {
      assertFree();
      const before = live;
      live = null;
      owner.over();
      const quit = before?.call("quit").catch((err) => console.warn(`desktop: quit: ${errorText(err)}`)).then(() => before.close());
      return begin(quit);
    },
    close,
    tick() {
      if (!old || !live || opening || !owner.free()) return;
      old = false;
      close();
      begin().catch(() => {}); // logged in begin
    },
  };
}
