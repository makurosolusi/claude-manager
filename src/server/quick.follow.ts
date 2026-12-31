import { againPrompt, type QuickPart } from "../voice/quick.words.ts";
import { ANSWERS_MAX } from "./quick.notes.ts";
import type { OrderRun, Turn } from "./quick.order.ts";

// An order after its first answer: every list of steps is followed by a look with a picture, and the session compares it with his
// words. It says that they are carried out, tries another way, or leaves the rest to the manager. A step that went out proves nothing.

/** How the session's answer ended; "end": after its last step. */
export interface Ending { kind: QuickPart["kind"] | "end" | "failed"; text?: string }

export interface FollowDeps {
  /** The whole answer: none of its steps goes out before it is over, since a list makes the places of a picture old. */
  ask(prompt: string, picture?: string): Promise<{ end: Ending; steps: string[] }>;
  /** False: he did not hear it. */
  speak(text: string): Promise<boolean>;
  /** The program he works in is not running. */
  gone(app: string): void;
  /** His next words wait for this order. */
  wanted(): boolean;
}

export async function followOrder(d: FollowDeps, t: Turn, o: OrderRun, first: Ending): Promise<void> {
  let end = first;
  /** The last question got no answer. */
  let broken = false;
  for (let answers = 1; ; ) {
    await o.rest(true);
    if (o.closing()) return o.ended;
    if (o.failed()) return o.finish(null);
    // An order that began is his: what is left of it can't be held back any more.
    if (end.kind === "pass" || end.kind === "hold") return o.finish({ code: "manager" });
    if (end.kind === "failed") return o.finish({ code: "broke-off" });
    if (answers >= ANSWERS_MAX) return o.finish({ code: "too-long" });
    // After LOOK there is more to do, so his next words wait.
    const last = end.kind === "end";
    if (last && d.wanted() && !o.trouble()) return o.finish(null, "next-words");

    const sight = await o.look(last);
    if (sight?.gone) d.gone(sight.gone);
    if (o.closing()) return o.ended;
    if (!sight) return o.finish({ code: "no-screen" });
    const { end: got, steps } = await d.ask(againPrompt(t.text, sight.screen, o.done(), t.more, { trouble: o.trouble(), picture: !!sight.picture }), sight.picture);
    if (o.closing()) return o.ended;
    if (got.kind === "failed") {
      if (broken) end = got;
      broken = true;
      continue;
    }
    broken = false;
    answers++;
    end = got;
    if (steps.length) {
      if (!o.goOn(steps)) return o.finish({ code: "manager" });
    } else if (end.kind === "done" || end.kind === "say") {
      o.confirm();
      if (end.kind === "say") {
        if (!t.typed && !(await d.speak(end.text!))) return o.finish({ code: "unsaid", said: end.text! });
        o.say(end.text!);
      }
      // That the program is not running any more was seen.
      return o.finish(null, sight.blind && !sight.gone ? "no-window" : null);
    }
  }
}
