import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { AgentForm } from "../src/web/components/agent.form.tsx";
import { AgentFormHeader } from "../src/web/components/agent.form.header.tsx";
import { ResetMark } from "../src/web/components/agent.form.reset.tsx";
import { DivisionChoice, installLabel } from "../src/web/components/division.choice.tsx";
import { ModelChain } from "../src/web/components/model.chain.tsx";
import { RerouteBadge } from "../src/web/components/reroute.badge.tsx";
import { StatusPill } from "../src/web/components/status.pill.tsx";
import { emptyForm, validate } from "../src/web/lib/agent.form.ts";

afterEach(() => setCurrentLang("en"));

const form = () => renderToStaticMarkup(<AgentForm tiers={{ think: "t-model", work: "w-model", basic: "b-model" }} knownTools={["Read"]} etag="e" onReload={() => {}} />);

describe("agent form in the page's language", () => {
  test("the create form is English or Indonesian, decided while drawing", () => {
    const en = form();
    for (const text of ["When to use", "System prompt", "Pin a model", "All tools except Agent", "Loading skills…", "Loading teams…", "Cancel"]) expect(en).toContain(text);
    setCurrentLang("id");
    const id = form();
    for (const text of ["Kapan dipakai", "Prompt sistem", "Kunci satu model", "Semua alat kecuali Agent", "Memuat skill…", "Memuat…","Tidak jadi", "Pasang"]) expect(id).toContain(text);
    for (const text of ["When to use", "System prompt", "Pin a model", "Cancel", "Loading"]) expect(id).not.toContain(text);
  });

  test("the sentence about creating shows only on the create form", () => {
    setCurrentLang("id");
    const header = (creating: boolean) => renderToStaticMarkup(<AgentFormHeader backHref="#/agents" backLabel="Agent" title="Judul" creating={creating} />);
    expect(header(true)).toContain("Buat pembantu");
    expect(header(false)).toContain("Judul");
    expect(header(false)).not.toContain("Buat pembantu");
  });

  test("validation messages follow the language and say what to do", () => {
    const errors = () => validate(emptyForm(), { isCreate: true, kind: "custom" });
    expect(errors().description).toStartWith("description is required");
    setCurrentLang("id");
    expect(errors().description).toStartWith("Isi deskripsinya");
    expect(errors().name).toContain("pakai huruf kecil");
  });

  test("team picker, reset mark, model chain, badge and status pill", () => {
    setCurrentLang("id");
    const teams = renderToStaticMarkup(<DivisionChoice divisions={[]} picked={[]} onChange={() => {}} />);
    expect(teams).toContain("Tambahkan ke tim");
    expect(installLabel(["a"])).toBe("Pasang dan tambahkan ke tim");
    expect(renderToStaticMarkup(<ResetMark edited label="deskripsi" onReset={() => {}} />)).toContain('aria-label="Kembalikan ke bawaan: deskripsi"');
    const chain = renderToStaticMarkup(<ModelChain row={{ tier: null, pin: "fable", alias: "fable", model_id: "fable" }} />);
    expect(chain).toContain('aria-label="dikunci → fable"');
    expect(renderToStaticMarkup(<ModelChain row={{ tier: null, pin: null, alias: null, model_id: null }} />)).toContain("ikut sesi");
    expect(renderToStaticMarkup(<RerouteBadge requested="a" served="b" />)).toContain("dialihkan");
    expect(renderToStaticMarkup(<StatusPill status="idle" />)).toContain("Menganggur");
  });
});
