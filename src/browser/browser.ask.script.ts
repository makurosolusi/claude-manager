import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { browserDir } from "./browser.paths.ts";

// Headless Chrome has no permission prompt: it refuses the page at once and tells nobody. This page script, loaded into
// every page of a headless session at launch, holds a request whose permission is still undecided, reports it through a
// CDP binding (Runtime.addBinding, src/server/browser.permissions.ts), and lets the real call go once the permission was
// decided. It decides nothing: the page only sees the permission change that Chrome itself reports. A page that calls the
// binding by itself can do no more than make the question show.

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

/** What the script sends: a request that waits, or how a device request ended after it was allowed. */
export type PageMessage = { ask: string[] } | { device: string[]; outcome: string };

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
    for (const wants of held) send(json({ ask: wants }));
  };
  take();
  const state = (name) => query({ name }).catch(() => null);
  const decided = async (names) => {
    const all = (await Promise.all(names.map(state))).filter(Boolean);
    const open = all.filter((s) => s.state === "prompt");
    if (all.some((s) => s.state === "denied") || !open.length) return;
    const wants = names.filter((n, i) => open.some((s) => s === all[i]));
    take();
    held.add(wants);
    if (send) send(json({ ask: wants }));
    await new Promise((done) => {
      let ended = false;
      const start = Date.now();
      const check = () => {
        if (ended || (open.some((s) => s.state === "prompt") && !open.some((s) => s.state === "denied"))) return;
        ended = true;
        done();
      };
      const tick = () => {
        if (ended) return;
        take();
        if (!send && Date.now() - start > ${ASK_GIVE_UP_MS}) { ended = true; return done(); }
        later(tick, ${RETAKE_MS});
      };
      for (const s of open) s.addEventListener("change", check);
      check();
      tick();
    });
    held.delete(wants);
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
