// Pages for the `browser qc` tests: each path is one case, served on a free port.
const head = (style = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Settings</title><link rel="icon" href="data:,"><style>
:root{--bg:#fff;--fg:#1a1a1a}@media (prefers-color-scheme: dark){:root{--bg:#121417;--fg:#eee}a{color:#8ab4ff}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 sans-serif}main{padding:16px}
button{min-height:36px;padding:0 14px;font:inherit;color:var(--fg);background:var(--bg);border:1px solid #888}
.icon{width:18px;height:18px;min-height:0;padding:0}
${style}</style></head><body>`;
const repeat = (n: number, one: (i: number) => string) => Array.from({ length: n }, (_, i) => one(i)).join("");
const toolbar = `<div class="toolbar" style="display:flex;width:440px">${repeat(4, (i) => `<button style="flex:0 0 110px">Tool ${i}</button>`)}</div>`;
const wideTable = `<div style="overflow-x:auto"><table><tr>${repeat(14, (i) => `<td style="min-width:120px">Column ${i}</td>`)}</tr></table></div>`;
const bar = (height: number) => `<div class="bar" style="position:fixed;left:0;right:0;bottom:0;height:${height}px;background:#246;color:#fff">Fixed bar</div>`;
const rows = `<main>${repeat(40, (i) => `<p><button>Row ${i}</button></p>`)}</main>`;
const themed = (script: string) => `${head("@media (prefers-color-scheme: dark){:root{--bg:#fff;--fg:#1a1a1a}}html[data-theme=dark],html[data-mantine-color-scheme=dark],html.dark{--bg:#111;--fg:#eee}.grey{color:#666}")}<main><p class="grey">Grey words here</p>
<div id="box" style="height:80px;overflow:auto"><p style="height:900px">Tall</p></div><input id="field" aria-label="Field"><div style="height:3000px"></div></main><script>
window.added=0;new MutationObserver(l=>{for(const m of l)added+=m.addedNodes.length}).observe(document,{childList:true,subtree:true});window.moved=0;addEventListener("scroll",()=>moved++,true);${script}</script>`;

const FAULTS = `${head(".hint{color:#555}@media (prefers-color-scheme: dark){.hint{color:#5e5e5e}}")}${toolbar}<main>
<p class="cut" style="width:160px;height:24px;overflow:hidden;white-space:nowrap">This sentence is cut in the middle of a word</p>
<p><span class="hint">Last saved 3 minutes ago</span></p>
<p><button class="icon" aria-label="Up">+</button><button class="icon" aria-label="Down">-</button></p>
<p><button class="noname"><svg width="16" height="16"><rect width="16" height="16"/></svg></button></p>
<img src="/nope.png" alt="A chart" width="60" height="40">
<div style="position:relative;height:40px"><button class="under" style="position:absolute;left:0;top:0">Delete all</button><div class="veil" style="position:absolute;inset:0"></div></div></main>
<script>console.error("Boom from the page")</script>`;

const CLEAN = `${head()}<main><p>Some text with <a href="#x">a small link</a> inside a sentence that goes on.</p>
<p style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${"A very long line that is cut on purpose. ".repeat(8)}</p>
${wideTable}<p style="padding:30px"><button class="icon" aria-label="Close">x</button></p><p><label>Name <input></label></p></main>`;

/** Faults on a phone only: a colour, a button, and a text placed freely over a panel that is pale there. */
const ONLY_PHONE = `${head(".menu{display:none}.panel{position:absolute;inset:0;background:#123}.free{position:absolute;left:10px;top:10px;margin:0;color:#fff}@media(max-width:600px){.menu{display:inline-block}.hint{color:#ccc;background:#fff}.panel{background:#eee}}")}<main>
<p class="hint">Saved for later</p><button class="menu"><svg width="16" height="16"><rect width="16" height="16"/></svg></button>
<div style="position:relative;height:60px"><div class="panel"></div><p class="free">Free words</p></div></main>`;

/** A tile of two colours, as uneven as a photo. */
const tile = (a: string, b: string) => `url(data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="${a}"/><circle cx="8" cy="8" r="5" fill="${b}"/></svg>`)})`;
const hero = (background: string, style = "") => `${head()}<div style="padding:60px 16px;background-image:${background}"><h1 style="margin:0;color:#fff;${style}">Cheap holidays together</h1></div><main><p>Words</p></main>`;
const LIGHT_PHOTO = tile("#dfe8e8", "#e8f0f0");
const DARK_PHOTO = tile("#203040", "#304050");
const behind = `<main><p style="color:#ccc;background:#fff">Pale words behind</p>${repeat(8, (i) => `<p><button>Buy ${i}</button></p>`)}</main>`;
const dialogBox = "position:fixed;left:20px;right:20px;top:30%;background:#fff;color:#111;padding:20px";
const dialogText = `<p style="color:#ccc">Pale words in front</p><button>Accept all</button>`;
/** Sends itself on by script once it is there. */
const leaves = (to: string) => `${head()}<p>Going</p><script>addEventListener("load",()=>setTimeout(()=>{location.href=${to}},150))</script>`;

/** What a site with a page of its own for phones sends each of them; only the computer's is wider than its screen. */
const FOR_COMPUTERS = `${head()}<div class="head" style="width:1100px">Computer page</div><main><p>Words</p></main>`;
const FOR_PHONES = `${head()}<main><p style="color:#ccc;background:#fff">Phone page</p><p><button class="icon" aria-label="Up">+</button><button class="icon" aria-label="Down">-</button></p></main>`;

const BLOCK ="const block=(ms)=>{for(const end=performance.now()+ms;performance.now()<end;);};";

const PAGES: Record<string, string> = {
  "/photo-light": hero(LIGHT_PHOTO),
  "/photo-dark": hero(DARK_PHOTO),
  "/photo-half": hero("linear-gradient(90deg,#111 0 150px,#fff 150px)"),
  "/photo-shadow": hero(LIGHT_PHOTO, "text-shadow:0 0 3px #000"),
  "/photo-under": `${head()}<div style="position:relative;height:200px"><img alt="" src="data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9" fill="#e4ecec"/></svg>`)}" style="position:absolute;width:100%;height:100%"><h1 style="position:absolute;top:40px;left:16px;margin:0;color:#fff">Cheap holidays together</h1></div>`,
  "/photo-below": `${head()}<div style="height:1500px"></div><div style="padding:60px 16px;background-image:${LIGHT_PHOTO}"><h1 class="low" style="margin:0;color:#fff">Cheap holidays together</h1></div>`,
  "/cookie": `${head()}${behind}<div style="position:fixed;inset:0;background:rgba(0,0,0,.6)"></div><div role="dialog" aria-label="Cookies" style="${dialogBox}">${dialogText}</div>`,
  "/modal": `${head()}${behind}<dialog><h2>Sign in first</h2><button>Go on</button></dialog><script>document.querySelector("dialog").showModal()</script>`,
  "/layer": `${head()}${behind}<div class="wall" style="position:fixed;inset:0;background:rgba(0,0,0,.6)"><div style="${dialogBox}">${dialogText}</div></div>`,
  "/cookiebar": `${head()}<main>${repeat(8, (i) => `<p><button>Buy ${i}</button></p>`)}</main><div role="dialog" aria-label="Cookies" style="position:fixed;left:0;right:0;bottom:0;background:#fff;color:#111;padding:8px"><button>Accept all</button></div>`,
  "/shell": `${head()}<div style="position:fixed;inset:0;overflow:auto;background:var(--bg)">${behind.replace("#ccc", "#111")}</div>`,
  "/away": leaves(`"/clean"`),
  "/restless": leaves(`"/restless?"+Date.now()`),
  "/faults": FAULTS,
  "/clean": CLEAN,
  "/only-phone": ONLY_PHONE,
  "/sideways": `${head()}${toolbar}<main><p>Words</p></main>`,
  "/faraway": `${head()}<div style="height:2500px"></div>${toolbar}`,
  "/noviewport": `<!doctype html><html lang="en"><head><title>Old page</title><link rel="icon" href="data:,"></head><body style="background:#fff;color:#111"><div style="width:600px">Wide words</div><p><button style="width:18px;height:18px;padding:0">a</button><button style="width:18px;height:18px;padding:0">b</button></p></body></html>`,
  // its script opens a dialog of the browser, as some sites do on arrival
  "/alert": `${head()}${toolbar}<main><p>Words</p></main><script>alert("Hello")</script>`,
  "/light": `<!doctype html><html lang="en"><head><title>Only light</title></head><body style="background:#fff;color:#111"><p>Words</p></body></html>`,
  "/attr": themed(`document.documentElement.setAttribute("data-theme","light")`),
  "/mantine": themed(`document.documentElement.setAttribute("data-mantine-color-scheme","light")`),
  "/class": themed(`document.documentElement.className="app dark wide"`),
  "/free": `${head()}${rows}<div style="height:90px"></div>${bar(60)}`,
  "/stuck": `${head()}${rows}${bar(90)}`,
  "/long": `${head()}${repeat(6000, (i) => `<p>Row ${i} <a href="#r${i}">link ${i}</a> <button>Do ${i}</button></p>`)}`,
  "/empty": "",
  "/busy": `${head()}<main><p id="n">0</p></main><script>let n=0;setInterval(()=>{document.getElementById("n").textContent=++n},20)</script>`,
  // blocks its thread longer than a page must be still, and changes only in the turn after
  "/blocks": `${head()}<main><p id="n">0</p></main><script>${BLOCK}let n=0;const go=()=>{block(200);setTimeout(()=>{document.getElementById("n").textContent=++n;setTimeout(go,0)},0)};go()</script>`,
  "/latelist": `${head()}<main><p>Words</p></main><script>${BLOCK}addEventListener("load",()=>setTimeout(()=>{block(300);setTimeout(()=>document.querySelector("main").insertAdjacentHTML("beforeend",'<p style="color:#ccc;background:#fff">Late list</p>'),0)},100))</script>`,
};

/** `agents` holds the user agent of every request for `/two`. */
export function startQcPages(): { url: string; agents: string[]; stop(): Promise<void> } {
  const agents: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/slow") { // answers after `open` has given up waiting
        await Bun.sleep(6000);
        return new Response(`${head()}<main><p>Late words</p></main>`, { headers: { "content-type": "text/html" } });
      }
      if (pathname === "/file.pdf") return new Response("%PDF-1.4\n%%EOF", { headers: { "content-type": "application/pdf" } });
      if (pathname === "/two") {
        const agent = req.headers.get("user-agent") ?? "";
        agents.push(agent);
        return new Response(agent.includes("Mobile") ? FOR_PHONES : FOR_COMPUTERS, { headers: { "content-type": "text/html" } });
      }
      const page = PAGES[pathname];
      return page === undefined ? new Response("none", { status: 404 }) : new Response(page, { headers: { "content-type": "text/html" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, agents, stop: () => server.stop(true) };
}
