import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { emptySections, type BrainSections } from "../src/brain/brain.types.ts";
import { BrainSectionsList } from "../src/web/components/brain.sections.tsx";
import { Choice } from "../src/web/components/choice.tsx";
import { MemorySections } from "../src/web/components/memory.sections.tsx";
import { PresetCards } from "../src/web/components/preset.cards.tsx";
import { SELECTED } from "../src/web/lib/selected.style.ts";
import { BUILTINS, builtinDef, MODE_TEXT } from "../src/policy/preset.builtin.ts";

const noop = () => {};
const saved = async () => null;
const filled = (): BrainSections => ({ ...emptySections(), risks: [{ id: "b1", text: "Disk fills up", src: "owner", at: "2026-12-01T00:00:00Z" }] });
const d = { add: saved, save: saved, remove: async () => {}, done: async () => {}, pin: async () => {} } as never;
const memory = (sections: BrainSections, over: { readOnly?: boolean; focusSection?: string } = {}) =>
  renderToStaticMarkup(<MemorySections sections={sections} readOnly={!!over.readOnly} focusSection={over.focusSection ?? null} focusNote={null} composing={null} onCompose={noop} d={d} />);

describe("memory detail sections", () => {
  test("filled sections are boxes; the empty ones are one line whose names add there", () => {
    const out = memory(filled());
    expect(out.match(/<section/g)).toHaveLength(1);
    expect(out.match(/>\d+\/\d+</g)).toEqual([">1/15<"]);
    expect(out).toContain("Empty:");
    expect(out.match(/<button type="button" aria-label="Add to /g)).toHaveLength(7);
    expect(out.indexOf("Disk fills up")).toBeLessThan(out.indexOf("Empty:"));
  });
  test("read-only names the empty ones without buttons; a linked empty section keeps its box", () => {
    expect(memory(filled(), { readOnly: true })).not.toContain("<button type=\"button\" aria-label=\"Add to");
    expect(memory(filled(), { focusSection: "goal" })).toContain('id="section-goal"');
  });
});

test("the empty line has no padding between a name and its comma", () => {
  const out = renderToStaticMarkup(<BrainSectionsList sections={filled()} readOnly={false} onEdit={saved} onPin={noop} />);
  const button = out.match(/<button type="button" aria-label="Add to Goal"[^>]*class="([^"]*)"[^>]*>goal<\/button>,/);
  expect(button).not.toBeNull();
  expect(button![1]).not.toMatch(/\b(px-|max-sm:min-w-)/);
});

describe("protection choices", () => {
  test("a chosen radio card and a chosen preset take the shared selected style", () => {
    expect(renderToStaticMarkup(<Choice name="x" checked title="Off" text="t" onChange={noop} />)).toContain(SELECTED.split(" ")[1]!);
    const b = BUILTINS[0]!;
    const view = { id: b.id, name: b.name, ...builtinDef(b), ready: true, bestFor: b.bestFor, ...MODE_TEXT[b.mode], disabled: null } as never;
    const out = renderToStaticMarkup(<PresetCards presets={[view]} active={null} writable canApply busy={false} onPick={noop} onEdit={noop} onDuplicate={noop} onDelete={noop} />);
    // Details sits in the same filled box, after the radio and not inside it, with a chevron.
    expect(out).toMatch(/<div class="[^"]*rounded-md bg-foreground[^"]*"><button type="button" role="radio"/);
    expect(out).toMatch(/<\/button><div[^>]*><button[^>]*aria-label="Details of [^>]*>Details<svg[^>]*chevron-down/);
  });
});
