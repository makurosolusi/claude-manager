import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ANIMALS } from "../src/host/manager.animals.ts";
import { ManagerAvatar, animalOf } from "../src/web/components/manager.avatar.tsx";
import { KindChip, OwnerQuote, ParentChip, PlanProgress } from "../src/web/components/tasks.card.docs.tsx";
import { shortCallAddress } from "../src/web/lib/peers.client.ts";
import { speakerName } from "../src/web/lib/bot.persona.ts";
import { SuggestionChips } from "../src/web/components/workspace.suggestions.tsx";

describe("ManagerAvatar", () => {
  test("draws the animal's emoji on its own hue, named by the call name", () => {
    const goat = ANIMALS.find((a) => a.id === "kambing")!;
    const html = renderToStaticMarkup(<ManagerAvatar animal="kambing" call="kambing-2" />);
    expect(html).toContain(goat.emoji);
    expect(html).toContain('aria-label="Kambing-2"');
    expect(html).toContain(`hsl(${goat.hue} `);
    expect(html).toContain('data-animal="kambing"');
  });
  test("with name it writes the call name beside the face and hides the face from readers", () => {
    const html = renderToStaticMarkup(<ManagerAvatar animal="kucing" call="kucing" name />);
    expect(html).toContain(">Kucing</span>");
    expect(html).toContain('aria-hidden="true"');
  });
  test("an unknown or missing animal draws no face; the name alone still shows", () => {
    expect(animalOf("naga")).toBeNull();
    expect(renderToStaticMarkup(<ManagerAvatar animal="naga" call="x" />)).toBe("");
    expect(renderToStaticMarkup(<ManagerAvatar animal={undefined} />)).toBe("");
    expect(renderToStaticMarkup(<ManagerAvatar animal={null} call="kambing" name />)).toContain("Kambing");
  });
  test("a suggested command names who offers it with a capital, from the stored lowercase name", () => {
    const item = { id: "1", by: "surya", command: "ls", at: 0, expiresAt: 1 };
    expect(renderToStaticMarkup(<SuggestionChips items={[item]} onRun={() => {}} onCopy={() => {}} onDismiss={() => {}} />)).toContain("Surya suggests:");
    expect(item.by).toBe("surya");
  });
  test("every pool animal resolves", () => {
    for (const a of ANIMALS) expect(animalOf(a.id)?.emoji).toBe(a.emoji);
  });
  test("the activity panel names a manager by call name, else by persona", () => {
    expect(speakerName({ nickname: "Max", call: "kambing" })).toBe("Kambing");
    expect(speakerName({ nickname: "Max" })).toBe("Max");
  });
  test("short address: this device drops the device part, another keeps it, no call address falls back", () => {
    const m = { address: "old:addr", callAddress: "kambing@claude-manager.nguirim" };
    expect(shortCallAddress(m, true)).toBe("kambing@claude-manager");
    expect(shortCallAddress(m, false)).toBe("kambing@claude-manager.nguirim");
    expect(shortCallAddress({ address: "old:addr", callAddress: null }, true)).toBe("old:addr");
  });
});

describe("plan card parts", () => {
  test("a plan shows 3/7 and a progress bar with the numbers for readers", () => {
    const html = renderToStaticMarkup(<PlanProgress t={{ kind: "plan", subtasks: 7, subtasksDone: 3 }} />);
    expect(html).toContain("3/7");
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="3"');
    expect(html).toContain('aria-valuemax="7"');
    expect(html).toContain("width:43%");
    expect(renderToStaticMarkup(<PlanProgress t={{ kind: null, subtasks: 7, subtasksDone: 3 }} />)).toBe("");
  });
  test("kind chip, parent link and the owner's words", () => {
    expect(renderToStaticMarkup(<KindChip t={{ kind: "research" }} />)).toContain("Research");
    expect(renderToStaticMarkup(<KindChip t={{ kind: null }} />)).toBe("");
    expect(renderToStaticMarkup(<ParentChip t={{ kind: "step", parentId: 12 }} />)).toContain("Plan T-12");
    expect(renderToStaticMarkup(<ParentChip t={{ kind: "plan", parentId: 4 }} href={(id) => `#/t/${id}`} />)).toContain('href="#/t/4"');
    const quote = renderToStaticMarkup(<OwnerQuote t={{ kind: "request", body: "do it <b>after</b> the release" }} />);
    expect(quote).toContain("do it &lt;b&gt;after&lt;/b&gt; the release");
  });
});
