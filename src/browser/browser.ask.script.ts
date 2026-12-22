import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { browserDir } from "./browser.paths.ts";

// Headless Chrome has no permission prompt: it refuses the page at once and tells nobody. This page script, loaded into
// every page of a headless session at launch, holds each request, reports it through a CDP binding (Runtime.addBinding,
// src/server/browser.permissions.ts), and lets the real call go once the dashboard says this document's answer is set in
// Chrome. It decides nothing: Chrome still refuses what was not allowed. A page that calls the binding by itself can do no
// more than make the question show.

/** With no dashboard there to ask, the call goes on after this and Chrome refuses it as before. */
export const ASK_GIVE_UP_MS = 10_000;
/** A device that has not answered after this is reported as waiting. */
export const DEVICE_WAIT_MS = 6_000;
/** While a request is held, how often the page looks for a (new) dashboard connection. */
const RETAKE_MS = 500;
/** Longest message the watcher takes from a page. */
export const ASK_MESSAGE_MAX = 500;
/** agent-browser's launch flag for a script that runs before the page's own. */
const INIT_SCRIPT_FLAG = "--init-script";
const BINDING_RE = /^_[a-z0-9]{12,}$/;

/** What the script sends: a request that waits (it goes on when `window[go](key)` is called), or how a device request ended after it was allowed. */
export type PageMessage = { ask: string[]; go: string; key: string } | { device: string[]; outcome: string };
/** The form of `go` and `key`; anything else from a page is never put into an expression. */
export const RELEASE_RE = /^_[0-9a-f]{24}$/;

/** The script's source. `binding` is a random name per install, removed from the page as soon as the script holds it. */
export const askScript = (binding: string): string => `(() => {
  const B = ${JSON.stringify(binding)};
  const perms = navigator.permissions;
  if (!perms || !isSecureContext) return;
  const query = perms.query.bind(perms), json = JSON.stringify, later = setTimeout, held = new Set();
  let send = null;
  const take = () => {
    const f = window[B];
    if (typeof f !== "function") return;
    delete window[B];
    send = f;
    for (const h of held) send(json(h));
  };
  take();
  const state = (name) => query({ name }).catch(() => null);
  const random = () => "_" + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
  // Held even when Chrome says "granted": that may be an "Allow once" of the document before this one, still being taken back.
  const decided = async (names) => {
    if ((await Promise.all(names.map(state))).some((s) => s && s.state === "denied")) return;
    take();
    await new Promise((done) => {
      const h = { ask: names, go: random(), key: random() }, start = Date.now();
      let ended = false;
      const end = () => { if (ended) return; ended = true; delete window[h.go]; held.delete(h); done(); };
      Object.defineProperty(window, h.go, { configurable: true, value: (key) => { if (key === h.key) end(); } });
      held.add(h);
      if (send) send(json(h));
      const tick = () => {
        if (ended) return;
        take();
        if (!send && Date.now() - start > ${ASK_GIVE_UP_MS}) return end();
        later(tick, ${RETAKE_MS});
      };
      tick();
    });
  };
  const watch = (names) => {
    let told = false, ended = false;
    const tell = (outcome) => { told = outcome !== "ok"; take(); if (send) send(json({ device: names, outcome })); };
    later(() => { if (!ended) tell("waiting"); }, ${DEVICE_WAIT_MS});
    return (outcome) => { if (ended) return; ended = true; if (outcome !== "ok" || told) tell(outcome); };
  };
  const granted = async (names) => (await Promise.all(names.map(state))).every((s) => s && s.state === "granted");
  const wrap = (owner, key, apply) => {
    const d = owner && Object.getOwnPropertyDescriptor(owner, key);
    if (d && typeof d.value === "function") Object.defineProperty(owner, key, { ...d, value: new Proxy(d.value, { apply }) });
  };
  wrap(window.MediaDevices && MediaDevices.prototype, "getUserMedia", (f, self, args) => {
    const c = args[0] || {};
    const names = [c.video && "camera", c.audio && "microphone"].filter(Boolean);
    if (!names.length) return Reflect.apply(f, self, args);
    return decided(names).then(() => granted(names)).then((ok) => {
      const r = Reflect.apply(f, self, args);
      if (ok) { const end = watch(names); r.then(() => end("ok"), (e) => end(String(e && e.name))); }
      return r;
    });
  });
  const locate = (f, self, args, started) => {
    const [ok, bad, ...rest] = args;
    const names = ["geolocation"];
    decided(names).then(() => granted(names)).then((given) => {
      const end = given ? watch(names) : () => {};
      started(Reflect.apply(f, self, [
        (p) => { end("ok"); ok(p); },
        (e) => { end(e.code === 1 ? "NotAllowedError" : "waiting"); if (typeof bad === "function") bad(e); },
        ...rest,
      ]));
    });
  };
  const geo = window.Geolocation && Geolocation.prototype;
  wrap(geo, "getCurrentPosition", (f, self, args) => (typeof args[0] === "function" ? locate(f, self, args, () => {}) : Reflect.apply(f, self, args)));
  const watches = new Map();
  let lastWatch = 0;
  wrap(geo, "watchPosition", (f, self, args) => {
    if (typeof args[0] !== "function") return Reflect.apply(f, self, args);
    const id = ++lastWatch;
    watches.set(id, null);
    locate(f, self, args, (real) => { if (watches.has(id)) watches.set(id, real); else unwatch.call(self, real); });
    return id;
  });
  const unwatch = geo && geo.clearWatch;
  wrap(geo, "clearWatch", (f, self, args) => {
    const real = watches.get(args[0]);
    watches.delete(args[0]);
    if (real) Reflect.apply(f, self, [real]);
  });
  const after = (names) => (f, self, args) => decided(names).then(() => Reflect.apply(f, self, args));
  wrap(window.Notification, "requestPermission", after(["notifications"]));
  wrap(window.Clipboard && Clipboard.prototype, "readText", after(["clipboard-read"]));
  wrap(window.Clipboard && Clipboard.prototype, "read", after(["clipboard-read"]));
})();
`;

const nameFile = () => join(browserDir(), "ask.name");
const scriptFile = () => join(browserDir(), "ask.script.js");

/** This install's binding name: random, made once, so no site can look for it. */
export function askBinding(): string {
  try {
    const name = readFileSync(nameFile(), "utf8").trim();
    if (BINDING_RE.test(name)) return name;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`read ${nameFile()}: ${(e as Error).message}`);
  }
  const name = `_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  mkdirSync(dirname(nameFile()), { recursive: true });
  try {
    writeFileSync(nameFile(), name, { flag: "wx", mode: 0o600 });
    return name;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new Error(`write ${nameFile()}: ${(e as Error).message}`);
    const other = readFileSync(nameFile(), "utf8").trim(); // another process made it first
    if (BINDING_RE.test(other)) return other;
    writeFileSync(nameFile(), name, { mode: 0o600 });
    return name;
  }
}

/** Launch flags that load the script into every page; a headed window has Chrome's own prompt and needs none. */
export function askScriptArgs(): string[] {
  const source = askScript(askBinding());
  writeFileSync(scriptFile(), source, { mode: 0o600 });
  return [INIT_SCRIPT_FLAG, scriptFile()];
}
