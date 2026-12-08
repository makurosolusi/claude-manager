# Spec: Workspace UI/UX to production standard

Status: owner order 2026-12-03 ("UI, UX, detail and flow are not yet industry/production standard"), with three screenshots of 3.7.0. Reference products: claude.ai (chat), Cursor / VS Code / Zed (files, editor), Linear / Vercel (density, polish).

## What is wrong today (from the owner's screenshots)
1. Workspace sits as a bordered card inside the dashboard page, with page padding, a page title bar and the "Costs …" footer. It should own the whole canvas like an app.
2. Two stacked navigations (dashboard sidebar + Workspace rail); the rail is wide and sparse; giant "New chat" button.
3. Recents: untitled "New chat" items, no date groups, no hover actions, no search.
4. Header: a plain "New chat" label and a "Files" button that keeps a focus ring.
5. Composer chips are long and technical ("Your Claude Code setting", "Default model").
6. Files panel: six large text buttons above the tree; no file-type icons; no filter; node_modules/dist listed like source; actions not where users expect (row hover/kebab, right-click).
7. Editor: one file at a time, no tabs, no breadcrumb, Save always looks the same, word-wrap makes line numbers jump, no Markdown preview.
8. Chat and panel split is fixed; no resize.
9. Overall density and type scale are too large; spacing inconsistent; weak visual hierarchy.

## Target
- **Layout:** full-height app layout. When on `#/workspace`, the dashboard chrome collapses to an icon-only sidebar (or hides behind a toggle) and the footer and page title bar are hidden. Three columns: rail (collapsible, ~260 px), chat (centred, max ~760 px), panel (resizable with a drag handle, remembers width, min 320 px). Below 1024 px: rail and panel become sheets.
- **Rail:** compact top row (project switcher as a combobox with search + "New chat" icon button with ⌘⇧O shortcut hint); search box for chats; Recents grouped Today / Yesterday / Previous 7 days / Older; each row: title (first user message, ellipsis), relative time on hover, state dot (running/paused), hover actions (Rename, Delete with confirm); active row highlighted; bottom: Claude connection/sign-in status.
- **Chat header:** editable chat title (click to rename), project name crumb, right side icon buttons with tooltips: Files panel toggle (⌘B), more menu. No permanent focus ring (focus-visible only).
- **Empty state:** keep the serif greeting, smaller; composer centred; starter chips as compact suggestions tied to the project (e.g. "Explain this project", "Find and fix a bug", "Write tests"), not oversized pills.
- **Composer:** claude.ai-like: auto-grow textarea; bottom row left: attach (+) menu, then compact chips with icons and short labels: agent ("Claude"), model ("Sonnet 4.6" short name; full name in menu), mode ("Ask", "Auto-edit", "Plan", "Ask nothing" with a warning colour); right: send (disabled state clearly muted, active state brand colour), Stop while running. Keyboard hint on focus only.
- **Messages:** user bubble right, Claude full width; hover actions (Copy, Retry on last); tool steps as a compact collapsible timeline; changes pill per reply linking to the Changes tab.
- **Files panel:** tab bar Files / Editor / Changes as segmented control with counts (Changes badge). Files: a thin toolbar of icon buttons with tooltips (New file, New folder, Upload, Refresh, Collapse all) + a filter box; tree rows 28 px, file-type icons, muted ignored folders (node_modules, dist, .next, build — from .gitignore when present) collapsed at the bottom; row hover kebab + right-click context menu (Open, Mention in chat, Rename, Delete, Copy path, Download); drag-drop upload highlight on folders.
- **Editor:** open-file tabs with dirty dot and close; breadcrumb path; Save button only emphasised when dirty (⌘S); word-wrap off by default for code, on for Markdown; Markdown files get Edit / Preview toggle (reuse the existing safe Markdown renderer); image and binary viewers styled.
- **Changes:** list per reply with time and file counts; side-by-side/inline diff toggle; Undo buttons as secondary actions, destructive confirm in plain words.
- **Visual system:** one type scale (13/14/16/20/28), 4-px spacing grid, consistent radii (6/10), subtle borders, hover and active states on every interactive element, focus-visible rings only, tooltips on every icon button, skeletons for loading, toasts for completed actions (saved, uploaded, undone). Dark and light both polished.
- **Accessibility:** keyboard for everything (rail, tree, tabs, menus), ARIA roles for tree/tabs/menus, 44 px touch targets on mobile, reduced-motion respected.

## Acceptance
Screenshots at 1440×900 and 1280×800 (dark and light) and 390 px mobile, side by side with the owner's three screenshots; a reviewer pass against this list; no regression in Workspace tests; tester walks the main flows (new chat, send, approval, files, edit-save, changes-undo, recents) after the change.
