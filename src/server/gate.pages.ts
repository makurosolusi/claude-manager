import { PAIR_API } from "./gate.contracts.ts";
import { VIEW_DB } from "./view.boot.ts";

// The two full pages a visitor sees instead of the app: "pair this device" and "this address isn't set up". Plain HTML with
// the app's own colours (src/web/index.css); they say nothing about projects, versions, users or this computer's addresses.

const HTML_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
const LIGHT = "--bg:oklch(.99 0 0);--card:oklch(1 0 0);--fg:oklch(.17 0 0);--muted:oklch(.45 0 0);--line:oklch(0 0 0/9%);--input:oklch(0 0 0/46%);--primary:oklch(.17 0 0);--on-primary:oklch(.99 0 0);--ring:oklch(.53 .19 255);--danger:oklch(.5 .2 27)";
const DARK = "--bg:oklch(.145 0 0);--card:oklch(.175 0 0);--fg:oklch(.97 0 0);--muted:oklch(.72 0 0);--line:oklch(1 0 0/9%);--input:oklch(1 0 0/38%);--primary:oklch(.97 0 0);--on-primary:oklch(.17 0 0);--ring:oklch(.7 .15 245);--danger:oklch(.75 .16 25)";
const STYLE = `:root{color-scheme:light;${LIGHT}}:root[data-theme=dark]{color-scheme:dark;${DARK}}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;${DARK}}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;display:grid;place-items:center;min-height:100dvh;padding:16px}
main{width:min(420px,100%);min-width:0;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:24px;display:grid;gap:16px;overflow-wrap:anywhere}
.wait main{visibility:hidden}h1{font-size:20px;line-height:1.3;font-weight:600;margin:0}p,ol{margin:0;color:var(--muted);font-size:14px}ol{padding-left:20px;display:grid;gap:8px}b{color:var(--fg);font-weight:600}
form{display:grid;gap:16px}label{display:grid;gap:6px;font-size:14px;font-weight:500}
input{font:inherit;font-weight:400;width:100%;min-width:0;min-height:44px;padding:8px 12px;border:1px solid var(--input);border-radius:6px;background:transparent;color:var(--fg)}
#code{font:600 26px/1.4 ui-monospace,"SF Mono",Menlo,monospace;letter-spacing:.16em;text-transform:uppercase;text-align:center}
button{font:inherit;font-weight:500;min-height:44px;border:0;border-radius:6px;background:var(--primary);color:var(--on-primary);cursor:pointer}button:disabled{opacity:.6;cursor:default}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px}#err{color:var(--danger)}#err:empty{display:none}`;
/** Same stored choice as the app (index.html, theme.toggle.tsx). */
const THEME = `try{var t=localStorage.getItem("cm-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){/* storage blocked: follow the system */}`;

const page = (title: string, body: string, head = ""): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>${STYLE}</style><script>${THEME}${head}</script></head><body><main>${body}</main></body></html>`;

/**
 * A name to start from, by the browser: "iPhone", "Android tablet", "Mac (Chrome)". An iPad calls itself a Mac but has a touch screen.
 * The pair page runs this function's own source, so it must not use anything outside its body.
 */
export function deviceNameOf(ua: string, touchPoints: number): string {
  if (/iPhone|iPod/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  const pick = (names: [RegExp, string][]) => names.find((n) => n[0].test(ua))?.[1];
  const computer = pick([[/Macintosh/, "Mac"], [/Windows/, "Windows PC"], [/CrOS/, "Chromebook"], [/Linux|X11/, "Linux PC"]]);
  const browser = pick([[/\bEdge?\//, "Edge"], [/\bOPR\//, "Opera"], [/\bFirefox\//, "Firefox"], [/\bChrome\//, "Chrome"], [/\bSafari\//, "Safari"]]);
  return computer ? (browser ? `${computer} (${browser})` : computer) : "My device";
}

const WHERE = "On the computer that runs claude-manager open <b>Settings › System › Other devices</b> and press <b>Add a device</b>.";

/**
 * The page script. The fragment holds either the code of a pair link (`#c=…`, never sent to a server) or the page the visitor
 * first wanted (`#/…`; browsers keep it across the redirect). Only such a hash path is ever opened, always on this origin.
 * It first asks for the session: a paired device that came from a link in another app sent no SameSite=Strict cookie with
 * that first request, so it lands here although it is paired, and goes straight on.
 * A device that gets no session (never paired, or removed) also drops the view the app stored in this browser.
 */
const PAIR_SCRIPT = `(()=>{const $=(id)=>document.getElementById(id),root=document.documentElement;
const hash=location.hash,code=new URLSearchParams(hash.slice(1)).get("c")||"",want=hash.startsWith("#/")?hash:"";
if(code)history.replaceState(null,"",location.pathname);
const open=()=>location.replace("/"+want),show=()=>root.classList.remove("wait");
const forget=()=>{try{indexedDB.deleteDatabase("${VIEW_DB}")}catch(e){/* storage blocked: nothing was stored */}
try{sessionStorage.removeItem("${VIEW_DB}")}catch(e){/* same */}
try{localStorage.setItem("${VIEW_DB}.cleared",Date.now())}catch(e){/* same */}
try{const c=new BroadcastChannel("${VIEW_DB}");c.postMessage("clear");c.close()}catch(e){/* no other tab can be told; the mark above ends its copy at its next load */}};
setTimeout(show,3000);fetch("/api/session",{cache:"no-store"}).then((r)=>{if(r.ok)return open();forget();show()},show);
const c=$("code"),n=$("name"),b=$("go"),err=$("err");c.value=code;n.value=(${deviceNameOf.toString()})(navigator.userAgent,navigator.maxTouchPoints||0);
if(code)$("how").textContent="The code is already filled in. Check the name and press Connect.";
const text=async(r)=>{const e=await r.json().catch(()=>({}));
if(e.code==="too-many"){const m=Math.max(1,Math.ceil(Number(r.headers.get("retry-after")||60)/60));return "Too many tries. Wait "+m+(m===1?" minute":" minutes")+", then use a new code."}
if(e.code==="bad-code")return "That code doesn't work. It may be mistyped, already used, or older than 10 minutes. Press Add a device on the computer for a new one.";
return "Couldn't connect this device: "+(e.error||"the dashboard answered "+r.status)+"."};
$("f").onsubmit=async(ev)=>{ev.preventDefault();err.textContent="";b.disabled=true;b.textContent="Connecting…";
try{const r=await fetch("${PAIR_API}",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:c.value,name:n.value})});
if(r.ok){b.textContent="Connected";open();return}err.textContent=await text(r)}catch(e){err.textContent="The dashboard didn't answer. Check that this device is still on the same network, then try again."}
b.disabled=false;b.textContent="Connect";c.focus()}})()`;

/** GET /pair: asks for the one-time code. `removed` = this device was paired before. */
export function pairPage(removed: boolean): Response {
  const intro = removed
    ? `<h1>This device was removed</h1><p>It can't open this dashboard any more. To use it again, pair it with a new code.</p>`
    : `<h1>Pair this device</h1>`;
  const body = `${intro}<p id="how">${WHERE} Type the code here.</p>
<form id="f"><label>Code<input id="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="12" required></label>
<label>Name of this device<input id="name" maxlength="40" autocomplete="off" required></label>
<p id="err" role="alert"></p><button id="go">Connect</button></form><script>${PAIR_SCRIPT}</script>`;
  return new Response(page(removed ? "This device was removed" : "Pair this device", body, `document.documentElement.classList.add("wait")`), { headers: HTML_HEADERS });
}

/** Host names safe to print back; anything else is shown as "This name". */
const PRINTABLE_HOST = /^[\w.:[\]-]{1,120}$/;
const IP_HOST = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\])(?::\d+)?$/i;

/** 403 as a full page: the dashboard was opened by a name or address it does not know. Never lists the addresses that do work (a rebinding page could read them). */
export function hostPage(host: string): Response {
  const name = PRINTABLE_HOST.test(host) ? `<b>${host.replace(/:\d+$/, "")}</b>` : "This name";
  const [why, steps] = IP_HOST.test(host)
    ? ["The computer may have got this address after claude-manager started.", `<li>Restart claude-manager on that computer, then open this page again.</li><li>Or use another address: ${WHERE} It shows the ones that work.</li>`]
    : ["The dashboard only answers to addresses it knows.", `<li>Use the address with numbers instead, such as http://100.x.y.z:5757. ${WHERE} It shows the address to open.</li><li>To keep this name, add it on that computer under <b>Settings › System › Advanced › Allowed host names</b>, then restart the dashboard.</li>`];
  return new Response(page("This address isn't set up", `<h1>This address isn't set up</h1><p>${name} is not an address this dashboard answers to. ${why}</p><ol>${steps}</ol>`), { status: 403, headers: HTML_HEADERS });
}
