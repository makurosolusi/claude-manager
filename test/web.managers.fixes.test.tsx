import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { HostDownPanel } from "../src/web/components/managers.states.tsx";

afterEach(() => setCurrentLang("en"));
const noop = () => {};

describe("stopped by the owner", () => {
  test("the title says who stopped it, the text only what follows", () => {
    const html = () => renderToStaticMarkup(<HostDownPanel cause="x" canWrite busy={false} onStart={noop} stoppedByOwner />);
    expect(html()).toContain("Host stopped by you");
    expect(html()).toContain("No manager works or answers until you start it.");
    expect(html()).not.toContain("You stopped");
    setCurrentLang("id");
    expect(html()).toContain("Anda menghentikan layanan latar aplikasi");
    expect(html()).toContain("Tidak ada manager yang bekerja atau menjawab sampai Anda menjalankannya.");
    expect(html()).not.toContain("Anda menghentikannya");
  });
});
