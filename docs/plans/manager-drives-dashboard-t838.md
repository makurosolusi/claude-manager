# Manager drives the owner's dashboard (T-838)

## Options
A. Extend show offers (tab asks first): fails "hands off the mouse".
B. OS/CDP input into his browser: out of the approved scope (OS-level).
C. PICK: in-page executor. Host verb `ui.drive` -> dashboard server -> ONE owner tab acts on its own DOM by stable refs and replies with the result and a snapshot. Reuses the ui.show path, spotlight, Toast and the audit log; no new dependency.

## Design
- Flow: MCP `drive_dashboard` / CLI `claude-manager drive` -> host `ui.drive` (validate, limit, audit, emit `drive`, await at most 8 s) -> managers.hub announce sends it only to the target tab -> tab runs it, shows cursor and toast -> `dresult` frame -> server -> host `ui.drive.done` -> tool result.
- Ops: look; go{path,focus?}; point{target}; scroll{dir: up|down|top|bottom}; open{target} (details/summary, role=tab, aria-haspopup, aria-expanded=false); click{target}; set{target,value} (native checkbox/switch/radio/select only); back; undo. There is no text typing.
- Ref: a spot id (same lookup as spotlight findSpot: data-spot, then setting-<id>, then id), or `role:Label` (tab|button|link|menu|fold|switch|select + exact accessible name, first visible match). Refs come from the snapshot, never from CSS.
- Snapshot (every op returns one): {route, title, dialogs[], items[<=60]{ref, role, label<=60, state?, locked?: "owner"}, more}. Viewport items first. No input values except on/off/selected; password fields are left out. The host masks labels with maskText.
- Tab choice: each tab sends `dactive{visible}` on focus and visibilitychange; the server keeps activeAt and visible per socket. The target is the visible, hello'd, writable socket with the highest activeAt. With none, the server answers no-tab or hidden at once. Read-only dashboards never receive drive frames (voiceTo is already []).
- Consent: "Manager can drive this dashboard" in Settings > General, kept in this browser (localStorage cm-manager-drive), ON by default. Toast buttons: Undo, and Stop (= turn it off; says where to turn it back on). Esc cancels a running op. While off, go and point fall back to the existing Show me offer and other ops return `off`.
- Guard: only for click and set; the other ops are never refused. A click or set is refused when:
  - the route is one of /settings/protection, /settings/budget, /settings/claude-code, /settings/market, /settings/system, /settings/feedback, /managers/needs-you, /messages, /telegram, /remotes, /nodes, /contacts, /machine;
  - the element is inside role=alertdialog or [data-drive="owner"];
  - it has data-variant="destructive", or it is input[type=password];
  - it is in a settings row of an ownerOnly config key;
  - its name matches /delete|remove|revoke|forget|trash|reset|uninstall|push|release|publish|deploy|approve|allow|deny|reject|block|kill|quit|pair|key|token|secret|password/i.
  When refused, the tab points at the element with a "needs your click" toast and returns refused + locked.
- Undo (stack of 10 per tab): go/back -> previous hash; open -> close or Escape; switch/checkbox -> click again; set -> previous value; scroll -> previous y; tab -> previous selected tab. Any other click is undoable:false.
- Limits per manager: one op in flight, at least 400 ms apart (look exempt), at most 40/min. Timeouts: tab 6 s, host 8 s.
- Audit: every op, refusals included, goes through appendAudit (pattern of apps.quit.audit.ts) with rule `drive:<op>` and detail `<route> <ref> <outcome>` (at most 120 characters).
- Visual: a fixed overlay cursor (arrow + manager name chip, soft tone-info) glides to the target (motion-safe, 300 ms), then spotlight() rings it. Toast tone="info": "<Manager>: opened Settings > Voice" [Undo] [Stop].
- Voice: no new parser. Conversation mode already sends speech to the manager; a guide line tells it to use drive_dashboard for "buka/tunjukkan/klik".

## Data (src/host/drive.types.ts, new; Track A writes it first, B and C code against it)
DRIVE_OPS = ["look","go","point","scroll","open","click","set","back","undo"]
DriveArgs {op; path?; target?; value?: string|boolean; dir?; label?; managerId?}
DriveItem {ref; role; label; state?; locked?: "owner"}
DriveSnapshot {route; title; dialogs: string[]; items: DriveItem[]; more: number}
DriveError = "no-tab"|"hidden"|"off"|"not-found"|"refused"|"unsupported"|"busy"|"timeout"|"bad-args"
DriveResult {ok; done?: string; error?: DriveError; detail?; snapshot?; undoable?}
HostEvent += {type:"drive"; id; by; managerId?; at; args: Omit<DriveArgs,"managerId">}
Verbs: "ui.drive" {args: DriveArgs; result: DriveResult}; "ui.drive.done" {args: {id; result}; result: {ok: true}}
ClientFrame += {type:"dactive"; visible: boolean} | {type:"dresult"; id; result: DriveResult}

## Track A: host + manager API
- src/host/drive.types.ts (new).
- src/host/host.drive.ts (new): driveVerbs with a pending map, limits and the audit line.
- src/host/host.show.ts: SHOW_VERBS += DRIVE_VERBS; ShowVerbs extends DriveVerbs; showVerbs spreads driveVerbs(d). host.wiring.ts stays untouched.
- src/host/host.event.types.ts: add the drive event.
- src/mcp/mcp.drive.ts (new); register it in src/mcp/mcp.tools.ts:247 after showTool.
- src/commands/drive.command.ts (new); add it in src/commands/commands.registry.ts:73.
- src/guide/guide.topics.ts:241: one guide line.
- Tests: test/drive.host.test.ts (new); test/mcp.server.test.ts tool lists (lines 37, 236, 242).

## Track B: dashboard relay + setting
- src/server/drive.relay.ts (new): pickTab, onActive, onResult (accepted only from the socket it sent to), and an immediate no-tab reply through hostCall.
- src/server/managers.hub.ts: drive joins isAnnounced; announce routes it through the relay; WsData gets activeAt and visible.
- src/server/managers.ws.ts: handle dactive and dresult.
- src/server/managers.types.ts: the two new client frames.
- src/web/lib/drive.pref.ts (new): read/write, default on.
- src/web/lib/settings.registry.ts: entry manager-drive (general, store browser, gate none).
- src/web/components/settings.manager.drive.tsx (new); mount it in src/web/components/settings.sections.tsx:101.
- Tests: test/drive.relay.test.ts (new); extend test/managers.ws.test.ts.

## Track C: tab executor + UI
- src/web/lib/drive.target.ts (new): resolve refs, build the snapshot.
- src/web/lib/drive.guard.ts (new): a pure function over an ancestry descriptor.
- src/web/lib/drive.run.ts (new): runs the ops and keeps the undo stack (injectable deps).
- src/web/components/drive.layer.tsx (new): listens for frames, draws cursor and toast, handles Esc, sends dactive.
- src/web/lib/managers.socket.ts: add a public sendDrive(frame).
- src/web/app.tsx:103: mount <DriveLayer/>.
- Tests (FakeEl style as in test/web.spotlight.test.ts; the repo has no DOM library): test/web.drive.guard.test.ts, which also checks that OWNER_ONLY_KEYS equals the SETTINGS entries with ownerOnly; test/web.drive.target.test.ts; test/web.drive.run.test.ts.

## Order, tests, rollback
A, B and C run in parallel; no file is in two tracks; merge A first. Run: bun test <the track's files> plus bunx tsc --noEmit.
Rollback: revert the merges; the Show me offer keeps working.
Docs: the guide line, whatsnew, and `claude-manager drive --help`.
