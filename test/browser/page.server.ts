// Local test site for browser tests: login form, cookie echo, buttons, a long scroll page, and an input reporter.
// Port 0 only; fake accounts below are test-only.
const ACCOUNTS: Record<string, string> = { alice: "wonderland", bob: "builder" }; // test-only
const COOKIE = "sid";

export type PageServer = { url: string; port: number; stop(): Promise<void>; clicks: Record<string, number>; sessions: Map<string, string> };

const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(`<!doctype html><html><head><title>test page</title></head><body>${body}</body></html>`, { status, headers: { "content-type": "text/html", ...headers } });

const cookiesOf = (req: Request) =>
  Object.fromEntries((req.headers.get("cookie") ?? "").split(";").map((c) => c.trim()).filter(Boolean).map((c) => { const i = c.indexOf("="); return [c.slice(0, i), c.slice(i + 1)]; }));

/** Starts the test site on a free port; stop() closes it. */
export async function start(): Promise<PageServer> {
  const sessions = new Map<string, string>();
  const clicks: Record<string, number> = {};
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url);
      const who = sessions.get(cookiesOf(req)[COOKIE] ?? "");
      if (u.pathname === "/login") {
        let user = u.searchParams.get("user");
        let pass = u.searchParams.get("pass");
        if (req.method === "POST") {
          const form = new URLSearchParams(await req.text());
          user = form.get("user");
          pass = form.get("pass");
        }
        if (!user && !pass) {
          return html(`<form method="post" action="/login"><input name="user"><input name="pass" type="password"><button type="submit">Sign in</button></form>`);
        }
        if (!user || ACCOUNTS[user] !== pass) return html("<p>Login failed</p>", 401);
        const sid = crypto.randomUUID();
        sessions.set(sid, user);
        return new Response(null, { status: 303, headers: { location: "/account", "set-cookie": `${COOKIE}=${sid}; Path=/; HttpOnly; Max-Age=3600` } });
      }
      if (u.pathname === "/logout") {
        return new Response(null, { status: 303, headers: { location: "/login", "set-cookie": `${COOKIE}=; Path=/; Max-Age=0` } });
      }
      if (u.pathname === "/account") return who ? html(`<h1>Signed in as ${who}</h1>`) : html("<h1>Not signed in</h1>", 401);
      if (u.pathname === "/cookies") return Response.json(cookiesOf(req));
      if (u.pathname === "/buttons") {
        const row = (id: string) => `<button id="${id}" onclick="fetch('/click/${id}',{method:'POST'})">Button ${id}</button> <span id="n-${id}">${clicks[id] ?? 0}</span>`;
        return html(`<h1>Buttons</h1>${row("a")}${row("b")}`);
      }
      if (u.pathname.startsWith("/click/") && req.method === "POST") {
        const id = u.pathname.slice("/click/".length);
        clicks[id] = (clicks[id] ?? 0) + 1;
        return Response.json({ id, count: clicks[id] });
      }
      if (u.pathname === "/scroll") {
        const rows = Array.from({ length: 200 }, (_, i) => `<p id="row-${i}" style="height:40px">Row ${i}</p>`).join("");
        return html(`<h1>Scroll</h1>${rows}<p id="bottom">Bottom</p>`);
      }
      if (u.pathname === "/echo") {
        const body = req.method === "GET" ? "" : await req.text();
        return Response.json({ method: req.method, query: Object.fromEntries(u.searchParams), body, userAgent: req.headers.get("user-agent") });
      }
      if (u.pathname === "/") return html(`<h1>Home</h1><a href="/login">Login</a> <a href="/buttons">Buttons</a> <a href="/scroll">Scroll</a>`);
      return html("<h1>Not found</h1>", 404);
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, port: server.port ?? 0, clicks, sessions, stop: async () => void (await server.stop(true)) };
}
