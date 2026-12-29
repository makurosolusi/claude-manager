import { said, type Plan } from "./browser.qc.batch.ts";
import { readAxe, type AxeAnswer, type Fault, type FaultKind, type Named } from "./browser.qc.faults.ts";
import { stillThereScript, type Theme } from "./browser.qc.page.ts";
import type { PictureVerdicts } from "./browser.qc.pixels.ts";
import type { Suspect, Suspects } from "./browser.qc.suspects.ts";
import type { QcRun, SizeName } from "./browser.qc.types.ts";

// Contrast and names in one theme, over all its sizes. A page may colour, show or name things otherwise at another size, so each
// size names its suspects; axe-core is slow, so one that looks the same at several sizes is asked about once, at the last of
// them, which for most is the size on the screen anyway.

/** The success criteria whose rules are asked for. */
const TAGS = { contrast: "wcag143", name: "wcag111,wcag412" } as const;
type Judged = keyof typeof TAGS;
type Missed = (kinds: FaultKind[], what: string, size?: SizeName) => (why: string) => void;

interface Asked extends Suspect { sizes: SizeName[] }
interface AtSize { suspects: Suspects; pictures: Promise<PictureVerdicts> }

const NOTHING: PictureVerdicts = { weak: [], unsure: [] };
const ratioOf = (r: number) => String(Math.floor(r * 100) / 100);
const plain = (text: string) => text.replace(/\s+/g, "");

export class ThemeContrast {
  readonly at = new Map<SizeName, AtSize>();
  private axe = { faults: [] as Fault[], unsure: 0, first: null as Named | null };

  constructor(private theme: Theme, private on: string, private missed: Missed) {}

  add(size: SizeName, suspects: Suspects): void {
    this.at.set(size, { suspects, pictures: Promise.resolve({ ...NOTHING, unsure: suspects.onPicture }) });
  }

  /** What to ask axe, for each size: the suspects no later size has in the same look. */
  private askedAt(kind: "texts" | "names"): Map<SizeName, Asked[]> {
    const all = new Map<string, { size: SizeName; one: Asked }>();
    for (const [size, { suspects }] of this.at) {
      for (const s of suspects[kind]) {
        const before = all.get(s.key)?.one;
        const top = before && s.top !== null && before.top !== null ? s.top || before.top : before ? null : s.top;
        all.set(s.key, { size, one: { ...s, top, sizes: [...(before?.sizes ?? []), size] } });
      }
    }
    return new Map([...Map.groupBy(all.values(), (v) => v.size)].map(([size, those]) => [size, those.map((v) => v.one)]));
  }

  /** The steps of axe in this theme, which is on the screen at the last of `sizes`; `show` puts another one there. */
  ask(sizes: SizeName[], show: (size: SizeName) => string[]): Plan[] {
    const [texts, names] = [this.askedAt("texts"), this.askedAt("names")];
    const unnamed = Math.max(0, ...[...this.at.values()].map((v) => v.suspects.unnamed));
    if (unnamed) this.missed(["name"], `the names of ${unnamed} more controls or pictures${this.on}`)("");
    return sizes.toReversed().flatMap((size, n) => {
      const asked = { contrast: texts.get(size) ?? [], name: names.get(size) ?? [] };
      const kinds = (["contrast", "name"] as const).filter((k) => asked[k].length);
      if (!kinds.length) return [];
      const where = n ? ` (${size})` : "";
      const what = { contrast: `contrast in ${this.theme}${this.on}${where}`, name: `names${this.on}${where}` };
      let off = ""; // this size could not be shown again
      const lost = (kind: Judged) => this.missed([kind], what[kind], n ? size : undefined);
      const shown: Plan[] = n ? [{ command: show(size), failed: (why) => void (off = why) }] : [];
      const paths = kinds.map((k) => asked[k].map((s) => s.path));
      if (n) shown.push({ command: ["eval", stillThereScript(paths)], take: (r) => kinds.forEach((k, i) => said<number[]>(r)[i] && lost(k)(`${said<number[]>(r)[i]} of them were not there again`)), failed: (why) => void (off ||= why) });
      return [...shown, ...kinds.map((kind): Plan => ({
        command: ["a11y", "--tags", TAGS[kind], "--selector", asked[kind].map((s) => s.path).join(",")],
        take: (r) => (off ? lost(kind)(off) : this.take(kind, r as unknown as AxeAnswer, asked[kind], n ? size : null)),
        failed: (why) => lost(kind)(off || why),
      }))];
    });
  }

  private take(kind: Judged, answer: AxeAnswer, asked: Asked[], size: SizeName | null): void {
    const { faults, unsure, first } = readAxe(answer, this.theme);
    if (kind === "contrast") Object.assign(this.axe, { unsure: this.axe.unsure + unsure, first: this.axe.first ?? first });
    // axe calls an element by a selector of its own, so it is known again by its tag and the start of its words.
    const like = (f: Fault) => asked.filter((s) => s.name === f.name && (s.start.startsWith(plain(f.text)) || plain(f.text).startsWith(s.start)));
    const lookOf = (f: Fault) => `${f.name} ${plain(f.text)}`;
    const alike = Map.groupBy(faults, lookOf);
    for (const f of faults) {
      const all = like(f);
      const twins = alike.get(lookOf(f))!;
      const own = all.length === twins.length ? [all[twins.indexOf(f)]!] : all;
      const text = f.text && own.length === 1 ? own[0]!.text || f.text : f.text;
      const known = !!own.length && own.every((s) => s.top !== null);
      const sizes = own.length ? [...new Set(own.flatMap((s) => s.sizes))] : [size];
      this.axe.faults.push(...sizes.map((one) => ({ ...f, text, size: one, below: known ? own.every((s) => !s.top) : all.length === 0 && asked.every((s) => s.top !== null) })));
    }
  }

  /** All faults of this theme and the texts nobody could tell, once the batches are through. */
  async result(viewed: SizeName[]): Promise<{ faults: Fault[]; unsure: Pick<QcRun["counted"], "unsure" | "onPictures" | "first"> }> {
    const faults = [...this.axe.faults];
    let most = { unsure: this.axe.unsure, onPictures: 0, first: this.axe.first };
    for (const [size, { suspects, pictures }] of this.at) {
      const { weak, unsure } = await pictures;
      for (const { text: t, ratio } of weak) faults.push({ kind: "contrast", id: t.id, name: t.name, text: t.text, detail: `${ratioOf(ratio)} where ${t.need} is needed, over a picture`, theme: this.theme, size });
      const onPictures = unsure.length + suspects.offPicture;
      const all = onPictures + suspects.unasked + this.axe.unsure;
      if (all > most.unsure) most = { unsure: all, onPictures, first: unsure[0] ? { name: unsure[0].name, text: unsure[0].text } : (suspects.first ?? this.axe.first) };
    }
    // What every size has is a fault of the page, as today: no size is told.
    const groups = Map.groupBy(faults, (f) => `${f.kind} ${f.id}`);
    return { faults: [...groups.values()].flatMap((all) => (viewed.every((v) => all.some((f) => f.size === v)) ? all.map((f) => ({ ...f, size: null })) : all)), unsure: most };
  }
}
